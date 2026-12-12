import { createHash } from 'node:crypto';
import { z } from 'zod';
import { taskAutomationDraftRuleSchema } from '../shared/automationSimulation';
import { sameTaskRuleDraftScope, type TaskRuleDraftScope } from '../shared/taskRuleDraftScope';
import type { User } from '../types';
import { buildAuthContext, type AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';

const MAX_DRAFTS = 20;
const MAX_VERSIONS = 30;
export const taskRuleDraftRevision = z.number().int().min(1).max(MAX_VERSIONS);
const request = { requestId: z.uuid(), expectedRevision: z.number().int().min(0).max(MAX_VERSIONS) };
export const saveTaskRuleDraft = z.strictObject({ ...request, rule: taskAutomationDraftRuleSchema });
export const restoreTaskRuleDraft = z.strictObject({ ...request, fromRevision: taskRuleDraftRevision });
const storedVersion = z.strictObject({
  actorId: z.string(), createdAt: z.iso.datetime(), revision: taskRuleDraftRevision,
  requestId: z.uuid(), fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  operation: z.enum(['save', 'restore']), fromRevision: taskRuleDraftRevision.optional(),
  rule: taskAutomationDraftRuleSchema,
});
const storeSchema = z.array(z.strictObject({ id: z.uuid(), versions: z.array(storedVersion).min(1).max(MAX_VERSIONS) })).max(MAX_DRAFTS);
type StoredVersion = z.infer<typeof storedVersion>;
type Command = ({ operation: 'save' } & z.infer<typeof saveTaskRuleDraft>)
  | ({ operation: 'restore' } & z.infer<typeof restoreTaskRuleDraft>);

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const keyFor = (auth: AuthContext) => 'task_rule_drafts:v1:' + hash([auth.user.id, auth.user.stationId || null]);
const parse = (raw: string | null) => storeSchema.parse(JSON.parse(raw ?? '[]'));
export const readTaskRuleDrafts = (db: NewsroomDatabase, auth: AuthContext, hold = false) =>
  parse(hold ? db.lockMeta(keyFor(auth), '[]') : db.getMeta(keyFor(auth)));

export function publicTaskRuleVersion({ requestId: _requestId, fingerprint: _fingerprint, ...visible }: StoredVersion) {
  return visible;
}

/** User/station-private history. Recovery appends rule content only; no stored grant or enabled state exists. */
export function appendTaskRuleVersion(db: NewsroomDatabase, auth: AuthContext, draftId: string, command: Command,
  scope?: { expected: TaskRuleDraftScope; current: (actor: AuthContext) => TaskRuleDraftScope }) {
  return db.transaction(() => {
    // Recheck under the canonical write transaction; a replay is not an authorization bypass.
    const session = db.getSession(auth.sessionId);
    const current = db.getRow('users', auth.user.id)?.d as User | undefined;
    if (!session || session.userId !== auth.user.id || !(Date.parse(session.expiresAt) > Date.now()) ||
        !current || current.isActive === false || current.deletedAt || current.stationId !== auth.user.stationId ||
        db.getCredentials(current.id)?.mustChangePassword) return { code: 'FORBIDDEN' } as const;
    const actor = buildAuthContext(db, current, auth.sessionId);
    if (!actor.can('tasks.create_assign') || !moduleAllowed(actor, 'tasks')) return { code: 'FORBIDDEN' } as const;
    // Reject stale scope before checking revision, resource existence, or idempotency receipts.
    if (scope && !sameTaskRuleDraftScope(scope.expected, scope.current(actor))) return { code: 'DRAFT_SCOPE_CHANGED' } as const;

    const key = keyFor(actor);
    const drafts = parse(db.lockMeta(key, '[]'));
    const draft = drafts.find(item => item.id === draftId);
    const versions = draft?.versions ?? [];
    const fingerprint = hash(command);
    const duplicate = versions.find(version => version.requestId === command.requestId);
    if (duplicate) return duplicate.fingerprint === fingerprint
      ? { version: publicTaskRuleVersion(duplicate) }
      : { code: 'REQUEST_REUSED' } as const;

    const head = versions.at(-1)?.revision ?? 0;
    if (head !== command.expectedRevision) return { code: 'DRAFT_CHANGED' } as const;
    if ((!draft && drafts.length >= MAX_DRAFTS) || versions.length >= MAX_VERSIONS) {
      return { code: 'DRAFT_LIMIT' } as const;
    }
    const source = command.operation === 'restore' && versions.find(version => version.revision === command.fromRevision);
    const rule = command.operation === 'save' ? command.rule : source ? source.rule : undefined;
    if (!rule) return { code: 'DRAFT_UNAVAILABLE' } as const;
    const version: StoredVersion = {
      revision: head + 1, requestId: command.requestId, fingerprint, operation: command.operation,
      actorId: actor.user.id, createdAt: new Date().toISOString(),
      rule,
      ...(source ? { fromRevision: source.revision } : {}),
    };
    if (draft) draft.versions.push(version);
    else drafts.push({ id: draftId, versions: [version] });
    db.setMeta(key, JSON.stringify(drafts));
    return { version: publicTaskRuleVersion(version) };
  });
}

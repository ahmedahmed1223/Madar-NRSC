import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { RehearsalProgress, TaskAutomationPreview } from '../shared/automationSimulation';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';

const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const rehearsalStep = z.strictObject({ cursor: hash, decision: z.enum(['advance', 'approve', 'reject', 'restart']) });
const receipt = rehearsalStep.extend({ at: z.iso.datetime() });
const limit = 12;
const ledger = z.strictObject({ serial: z.int().nonnegative(), entries: z.array(z.strictObject({
  plan: hash, serial: z.int().positive(), restartFrom: hash.optional(), receipts: z.array(receipt).max(3),
})).max(limit) });
const empty = JSON.stringify({ serial: 0, entries: [] });

/** Called only inside the draft transaction after rechecking actor, task and selected branch.
 * Receipts contain no target text. A completed cursor alone cannot enqueue or authorize delivery. */
export function rehearseRule(db: NewsroomDatabase, actor: AuthContext, draftId: string, revision: number,
  taskId: string, taskVersion: number, result: Extract<TaskAutomationPreview, { status: 'matched' }>,
  command?: z.infer<typeof rehearsalStep>): RehearsalProgress | undefined {
  const key = 'task_rule_rehearsal:v1:' + digest([db.dbId, actor.user.id, actor.user.stationId, actor.user.departmentId, draftId]);
  const state = ledger.parse(JSON.parse(command ? db.lockMeta(key, empty) : db.getMeta(key) ?? empty));
  const plan = digest([key, revision, taskId, taskVersion, result]);
  const active = state.entries.find(entry => entry.plan === plan);
  let serial = active?.serial ?? state.serial + 1;
  const receipts = active?.receipts ?? [];
  const progress = (): RehearsalProgress => {
    const step = receipts.length;
    const status = receipts.at(-1)?.decision === 'reject' ? 'rejected'
      : step >= result.effects.length ? 'completed'
      : result.effects[step]?.kind === 'request_approval' ? 'awaiting_approval' : 'ready';
    return { step, status, cursor: digest([plan, serial, step]) };
  };
  const current = progress();
  if (!command) return current;
  if (command.decision === 'restart') {
    if (active?.restartFrom === command.cursor) return current;
    if (!active || command.cursor !== current.cursor || !['completed', 'rejected'].includes(current.status)) return;
    // Rotate the generation so delayed decisions from the previous run cannot release this one.
    serial = ++state.serial;
    active.serial = serial;
    active.restartFrom = command.cursor;
    receipts.length = 0;
    db.setMeta(key, JSON.stringify(ledger.parse(state)));
    return progress();
  }
  const prior = receipts.find(item => item.cursor === command.cursor);
  if (prior) return prior.decision === command.decision ? current : undefined;
  const allowed = current.status === 'awaiting_approval' ? command.decision !== 'advance'
    : current.status === 'ready' && command.decision === 'advance';
  if (!allowed || command.cursor !== current.cursor) return;
  receipts.push({ cursor: command.cursor, decision: command.decision, at: new Date().toISOString() });
  const updated = progress();
  if (!active) state.serial = serial;
  const next = active ?? { plan, serial, receipts };
  state.entries = [next, ...state.entries.filter(entry => entry.plan !== plan)].slice(0, limit);
  db.setMeta(key, JSON.stringify(ledger.parse(state)));
  return updated;
}

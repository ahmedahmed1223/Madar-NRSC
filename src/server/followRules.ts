import { createHash, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { FollowDesk, FollowInput, FollowRule, FollowScope } from '../shared/followRules';
import type { NewsroomDatabase } from './db';
import { currentBusinessActor, requirePermission, type AuthContext } from './auth';
import { recordAuditEntry } from './businessAudit';
import { requireModule } from './moduleAccess';
import { BusinessWriteError } from './postgres/businessCommands';
import { canRead } from './policy';
import { followSource, followSources } from './followCandidates';
import { applyFollowEffect } from './followEffects';
import { approvalAllowed, assertRule, canChoose, inputSchema, matchedEvents, ruleActor, scopesFor, stationsFor, type StoredFollowRule } from './followPolicy';
import { writeNotification } from './notifications';
import { changeBus } from './changeBus';

const prefix = 'task_follow:v1:';
const hash = (raw: string) => createHash('sha256').update(raw).digest('hex');
const rules = (db: NewsroomDatabase) => db.listMetadataWithPrefix(prefix)
  .map(({ value }) => JSON.parse(value) as StoredFollowRule);
const save = (db: NewsroomDatabase, rule: StoredFollowRule) => db.setMeta(prefix + rule.id, JSON.stringify(rule));
const denied = () => new BusinessWriteError(403, 'لا يمكنك إدارة هذه القاعدة في النطاق المحدد.');
const stale = () => new BusinessWriteError(409, 'تغيّرت القاعدة. حدّث القائمة وراجع حالتها قبل المتابعة.');
const ownerOf = (rule: StoredFollowRule, actor: AuthContext) => actor.user.id === rule.ownerId &&
  (actor.user.stationId || '') === rule.ownerStation && (actor.user.departmentId || '') === rule.ownerDepartment;

function desk(db: NewsroomDatabase, actor: AuthContext, scope: FollowScope): FollowDesk {
  const scopes = scopesFor(actor);
  if (!scopes.includes(scope)) throw denied();
  const sources = followSources(db, actor, scope);
  const stations = stationsFor(db, actor, scope);
  const responders = new Set(sources.reply.flatMap(choice => choice.userIds ?? []));
  const users = db.listCollection('users').flatMap(({ d: user }) => {
    if (!user || user.isActive === false || user.deletedAt || !canRead(actor, 'users', user)) return [];
    const assignable = canChoose(actor, user, scope) && stations.some(item => item.id === user.stationId);
    if (!assignable && !responders.has(user.id) && user.id !== actor.user.id) return [];
    return [{ id: user.id, label: user.fullName, stationId: user.stationId, assignable }];
  });
  const visible: FollowRule[] = [];
  for (const row of rules(db)) {
    if (row.scope !== scope) continue;
    const own = row.ownerId === actor.user.id;
    const review = approvalAllowed(actor, row);
    const team = scope === 'team' && row.ownerStation === actor.user.stationId && row.ownerDepartment === actor.user.departmentId;
    const source = sources[row.trigger].find(item => item.id === row.sourceId) ?? followSource(db, actor, row);
    if (!own && (!(review || team) || !source)) continue;
    const { ownerId, ownerDepartment: _department, ownerStation: _station, approvedBy: _by, since: _since, ...item } = row;
    visible.push({ ...item, sourceLabel: source?.label || 'المصدر غير متاح',
      ownerName: db.getRow('users', ownerId)?.d.fullName || 'حساب سابق',
      canManage: own, canApprove: review && row.state === 'pending' });
  }
  return { stations, scopes, users, sources, rules: visible };
}

function validatedInput(actor: AuthContext, raw: unknown): FollowInput {
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) throw new BusinessWriteError(400, 'راجع الاسم والمصدر والشرط والمستلم.');
  const input = parsed.data;
  if (input.scope === 'personal') {
    if (input.recipientId && input.recipientId !== actor.user.id) throw denied();
    input.stationId = actor.user.stationId || '';
    input.recipientId = actor.user.id;
  }
  if (input.trigger !== 'reply') { delete input.replyUserId; delete input.minutes; }
  return input;
}

function createRule(db: NewsroomDatabase, actor: AuthContext, input: FollowInput) {
  const ownerId = actor.user.id;
  db.lockMeta('task_follow_owner:v1:' + hash(ownerId), '1');
  const mine = rules(db).filter(rule => rule.ownerId === ownerId);
  const existing = mine.find(rule => Object.entries(input).every(([key, value]) => rule[key as keyof FollowInput] === value));
  if (existing) {
    if (existing.state === 'rejected' || existing.state === 'paused') throw stale();
    return { id: existing.id };
  }
  if (mine.length >= 50) throw new BusinessWriteError(409, 'بلغت حد 50 قاعدة. أرشف قاعدة قديمة أولًا.');
  const row: StoredFollowRule = {
    ...input, id: randomUUID(), ownerId, version: 1, hits: 0, since: Date.now(),
    ownerDepartment: actor.user.departmentId || '', ownerStation: actor.user.stationId || '',
    state: input.scope === 'system' ? 'pending' : 'active',
  };
  save(db, row);
  recordAuditEntry(db, actor.user, 'FOLLOW_CREATED', 'TASK_RULE', row.id, 'INFO', [row.scope, row.trigger, row.state].join(' · '));
  if (row.state === 'pending') requestReview(db, row);
  return { id: row.id };
}

function requestReview(db: NewsroomDatabase, row: StoredFollowRule) {
  for (const { d: user } of db.listCollection('users')) {
    if (user.stationId !== row.stationId || user.id === row.ownerId) continue;
    const approver = ruleActor(db, user.id);
    if (!approver || !approvalAllowed(approver, row) || !followSource(db, approver, row)) continue;
    writeNotification(db, { userId: user.id, senderId: row.ownerId, category: 'system', inAppOnly: true,
      title: 'طلب اعتماد أتمتة', message: 'راجع القاعدة في المهام ← أتمتة النظام', linkUrl: '/tasks' });
  }
}

const command = z.object({ version: z.number().int().positive(), action: z.enum(['archive', 'pause', 'approve', 'reject', 'resume']) }).strict();

function decide(db: NewsroomDatabase, actor: AuthContext, id: string, raw: unknown) {
  const parsed = command.safeParse(raw);
  if (!parsed.success || !z.string().uuid().safeParse(id).success) throw new BusinessWriteError(400, 'الإجراء غير صالح.');
  const saved = db.lockMeta(prefix + id);
  if (!saved) throw stale();
  const rule: StoredFollowRule = JSON.parse(saved);
  const { action, version } = parsed.data;
  const review = action === 'approve' || action === 'reject';
  if (review ? !approvalAllowed(actor, rule) : actor.user.id !== rule.ownerId) throw denied();
  if (version !== rule.version) throw stale();
  if (review) {
    if (rule.state !== 'pending') throw stale();
    if (!followSource(db, actor, rule)) throw denied();
    if (action === 'approve') {
      const owner = ruleActor(db, rule.ownerId);
      if (!owner || !ownerOf(rule, owner)) throw denied();
      assertRule(db, owner, rule);
      rule.approvedBy = actor.user.id;
      rule.since = Date.now();
    }
    rule.state = action === 'approve' ? 'active' : 'rejected';
    writeNotification(db, { userId: rule.ownerId, senderId: actor.user.id, category: 'system', inAppOnly: true,
      title: action === 'approve' ? 'اعتُمدت قاعدة المتابعة' : 'رُفضت قاعدة المتابعة', message: rule.name, linkUrl: '/tasks' });
  } else if (action === 'pause' && rule.state === 'active') {
    rule.state = 'paused';
  } else if (action === 'resume' && rule.state === 'paused') {
    if (!ownerOf(rule, actor)) throw denied();
    assertRule(db, actor, rule);
    rule.state = rule.scope === 'system' ? 'pending' : 'active';
    delete rule.approvedBy;
    rule.since = Date.now();
    if (rule.state === 'pending') requestReview(db, rule);
  } else if (action !== 'archive') throw stale();
  rule.version++;
  if (action === 'archive') db.deleteMeta(prefix + id);
  else save(db, rule);
  recordAuditEntry(db, actor.user, 'FOLLOW_' + action.toUpperCase(), 'TASK_RULE', id, 'INFO', rule.scope + ' · ' + rule.version);
  return { id, version: rule.version };
}

export function followRouter(db: NewsroomDatabase) {
  const router = Router();
  router.use(requirePermission('tasks.view'), requireModule('tasks'), (_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  router.get('/', (req, res) => {
    const scope = req.query.scope ?? 'personal';
    if (scope !== 'personal' && scope !== 'team' && scope !== 'system') throw denied();
    res.json({ data: desk(db, req.auth!, scope) });
  });
  router.post(['/', '/preview', '/:id'], (req, res) => {
    const preview = req.path === '/preview';
    const data = db.transaction(() => {
      const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId }, !preview);
      if (!actor || !actor.can('tasks.view')) throw denied();
      if (req.params.id && !preview) return decide(db, actor, String(req.params.id), req.body);
      const input = validatedInput(actor, req.body);
      const recipient = assertRule(db, actor, input);
      if (!preview) return createRule(db, actor, input);
      const events = matchedEvents(db, actor, recipient, input);
      return { matches: events.length, examples: events.slice(0, 3).map(event => event.title) };
    });
    if (!preview) changeBus.emit('rev', db.currentRev());
    res.json({ data });
  });
  return router;
}

/** Each receipt and its one effect commit together. A failed step never consumes an event. */
export function drainFollowRules(db: NewsroomDatabase, now = Date.now()) {
  let count = 0;
  for (const snapshot of rules(db)) {
    if (snapshot.state !== 'active') continue;
    try {
      count += db.transaction(() => {
        const raw = db.lockMeta(prefix + snapshot.id);
        if (!raw) return 0;
        const row: StoredFollowRule = JSON.parse(raw);
        if (row.state !== 'active' || row.version !== snapshot.version) return 0;
        const owner = ruleActor(db, row.ownerId);
        if (!owner || !ownerOf(row, owner)) throw denied();
        if (row.scope === 'system') {
          const approver = row.approvedBy && ruleActor(db, row.approvedBy);
          if (!approver || !approvalAllowed(approver, row) || !followSource(db, approver, row)) throw denied();
        }
        const recipient = assertRule(db, owner, row);
        const events = matchedEvents(db, owner, recipient, row).filter(event => event.at >= row.since && event.at <= now);
        let written = 0;
        for (const event of events.sort((a, b) => a.at - b.at)) {
          const effectId = 'follow-' + hash(JSON.stringify([row.id, event.key])).slice(0, 40);
          const receipt = 'task_follow_effect:v1:' + effectId;
          if (db.getMeta(receipt)) continue;
          applyFollowEffect(db, owner, recipient, row, event, effectId, now);
          db.setMeta(receipt, new Date(now).toISOString());
          if (++written >= 10) break;
        }
        if (written) {
          row.hits += written;
          row.lastAt = new Date(now).toISOString();
          save(db, row);
          recordAuditEntry(db, owner.user, 'FOLLOW_EXECUTED', 'TASK_RULE', row.id, 'INFO', [row.version, row.stationId, row.action, written].join(' · '));
        }
        return written;
      });
    } catch (error) {
      if (!(error instanceof BusinessWriteError)) {
        console.warn('Follow rule retry pending', snapshot.id);
        continue;
      }
      db.transaction(() => {
        const raw = db.lockMeta(prefix + snapshot.id);
        if (!raw) return;
        const row: StoredFollowRule = JSON.parse(raw);
        if (row.version !== snapshot.version || row.state !== 'active') return;
        save(db, { ...row, state: 'paused', version: row.version + 1 });
        recordAuditEntry(db, null, 'FOLLOW_PAUSED', 'TASK_RULE', row.id, 'INFO', 'توقف التشغيل لتغيّر النطاق أو صلاحية الوصول');
      });
    }
  }
  return count;
}

import { z } from 'zod';
import { followTriggers, type FollowInput, type FollowRule, type FollowScope } from '../shared/followRules';
import { TASK_AUTOMATION_PERMISSION } from '../shared/taskAutomationRuntime';
import { stationsOf } from '../shared/stations';
import type { NewsroomDatabase } from './db';
import { buildAuthContext, type AuthContext } from './auth';
import { canRead, stationBindingVisible } from './policy';
import { BusinessWriteError } from './postgres/businessCommands';
import { followSource, followCandidates } from './followCandidates';

const label = z.string().trim().min(2).max(80);
const id = z.string().trim().max(200);
export const inputSchema = z.object({
  name: label, scope: z.enum(['personal', 'team', 'system']), trigger: z.enum(followTriggers),
  sourceId: id.min(1), condition: label, action: z.enum(['notify', 'personalTask', 'task', 'suggest']),
  recipientId: id, stationId: id, replyUserId: id.optional(), minutes: z.number().int().min(1).max(1440).optional(),
}).strict().refine(input => {
  switch (input.trigger) {
    case 'news': return ['APPROVED', 'NEEDS_REVISION', 'PUBLISHED'].includes(input.condition);
    case 'folder': return ['any', 'video', 'image', 'audio'].includes(input.condition);
    case 'reply': return !!input.replyUserId && !!input.minutes && ['missing', 'received'].includes(input.condition);
    default: return true;
  }
});

export type StoredFollowRule = FollowInput & Pick<FollowRule, 'id' | 'version' | 'state' | 'lastAt' | 'hits'> & {
  ownerId: string; ownerDepartment: string; ownerStation: string; approvedBy?: string; since: number;
};

export function ruleActor(db: NewsroomDatabase, userId: string) {
  const user = db.getRow('users', userId)?.d;
  if (!user || user.deletedAt || user.isActive === false || db.getCredentials(userId)?.mustChangePassword) return;
  const auth = buildAuthContext(db, user, 'follow-worker');
  if (auth.can('tasks.view') && auth.moduleAllowed?.('tasks')) return auth;
}

function mayAssign(actor: AuthContext) {
  return actor.can(TASK_AUTOMATION_PERMISSION) && actor.can('tasks.create_assign');
}

export function scopesFor(actor: AuthContext): FollowScope[] {
  const scopes: FollowScope[] = ['personal'];
  if (mayAssign(actor)) {
    if (actor.user.departmentId && actor.user.stationId) scopes.push('team');
    if (actor.can('system.settings') || actor.user.stationId) scopes.push('system');
  }
  return scopes;
}

export function approvalAllowed(actor: AuthContext, rule: StoredFollowRule) {
  return rule.scope === 'system' && rule.ownerId !== actor.user.id && mayAssign(actor) &&
    actor.user.stationId === rule.stationId && !!actor.moduleAllowsNewWork?.('tasks', rule.stationId);
}

export function stationsFor(db: NewsroomDatabase, actor: AuthContext, scope: FollowScope) {
  const settings = db.getRow('settings', 'singleton')?.d;
  return stationsOf(settings).filter(station => (station.id === actor.user.stationId ||
    (scope === 'system' && actor.can('system.settings') && stationBindingVisible(actor, station.id, settings))) &&
    actor.moduleAllowsNewWork?.('tasks', station.id)).map(station => ({ id: station.id, label: station.name }));
}

export function canChoose(actor: AuthContext, user: AuthContext['user'], scope: FollowScope) {
  if (scope === 'personal') return actor.user.id === user.id;
  if (!user.stationId || user.deletedAt || user.isActive === false || !canRead(actor, 'users', user)) return false;
  if (scope === 'system') return true;
  return actor.user.stationId === user.stationId && !!actor.user.departmentId && actor.user.departmentId === user.departmentId;
}

export function assertRule(db: NewsroomDatabase, actor: AuthContext, input: FollowInput) {
  const personal = input.scope === 'personal';
  if (!scopesFor(actor).includes(input.scope) || !actor.moduleAllowsNewWork?.('tasks', input.stationId || undefined) ||
    (personal ? !['notify', 'personalTask'].includes(input.action) : input.action === 'personalTask') ||
    (input.scope === 'system' && !actor.can('system.settings')) ||
    (!personal && !stationsFor(db, actor, input.scope).some(s => s.id === input.stationId))) {
    throw new BusinessWriteError(403, 'نطاق القاعدة أو الإجراء خارج صلاحياتك.');
  }
  const recipient = personal ? actor : ruleActor(db, input.recipientId);
  if (!recipient || !canChoose(actor, recipient.user, input.scope) || recipient.user.id !== input.recipientId ||
    (recipient.user.stationId || '') !== input.stationId) {
    throw new BusinessWriteError(403, 'اختر مستلمًا نشطًا ضمن النطاق المحدد.');
  }
  const source = followSource(db, actor, input);
  if (!source || (source.stationId && source.stationId !== input.stationId) ||
    (input.trigger === 'reply' && source.userIds && !source.userIds.includes(input.replyUserId!)) ||
    (!personal && !followSource(db, recipient, input))) {
    throw new BusinessWriteError(403, 'المصدر غير متاح لصاحب القاعدة أو المستلم في هذه المحطة.');
  }
  return recipient;
}

export function matchedEvents(db: NewsroomDatabase, actor: AuthContext, recipient: AuthContext, input: FollowInput) {
  const visible = recipient.user.id === actor.user.id ? null :
    new Set(followCandidates(db, recipient, input).map(event => event.key));
  return followCandidates(db, actor, input).filter(event => (!visible || visible.has(event.key)) &&
    (!event.stationId || event.stationId === input.stationId));
}

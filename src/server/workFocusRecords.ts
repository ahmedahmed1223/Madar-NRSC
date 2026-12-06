import { taskAssignedTo, taskAssigneeId, cardAssignedTo } from '../shared/assignedWork';
import { canEditNewsContent } from '../shared/newsWorkflow';
import { cardWorkflowAccess } from '../shared/workflowAccess';
import { findDepartmentId } from '../shared/departments';
import { workLogEntryTitle } from '../shared/workLogEntryTitle';
import { canManageWorkLogScope } from '../shared/workLogScope';
import type { CollectionName } from '../shared/collections';
import { WORK_FOCUS_RECORD_LABELS, type WorkFocus, type WorkFocusLink, type WorkFocusRecordKind } from '../shared/workFocus';
import { canRead, stationBindingVisible } from './policy';
import { moduleAllowed } from './moduleAccess';
import type { NewsroomDatabase } from './db';
import type { AuthContext } from './auth';
import type { FocusScope } from './workFocusScope';

export type FocusTarget = { kind: WorkFocusRecordKind; recordId: string };
type Binding = { stationId?: string; departmentId?: string };
export const targetKey = ({ kind, recordId }: FocusTarget) => kind + ':' + recordId;
const sourceKinds: Record<string, WorkFocusRecordKind> = {
  task: 'tasks', productionCard: 'productionCards', news: 'news', episode: 'episodes', bulletin: 'bulletins',
};
export const sourceTarget = (source?: { kind: string; id: string }): FocusTarget | undefined =>
  source && Object.hasOwn(sourceKinds, source.kind) && source.id ? { kind: sourceKinds[source.kind], recordId: source.id } : undefined;

export function recordReader(db: NewsroomDatabase, auth: AuthContext, scope: FocusScope) {
  const cache = new Map<string, ReturnType<NewsroomDatabase['getRow']>>();
  const lookup = (kind: CollectionName, id?: string) => {
    if (!id) return undefined;
    const key = kind + ':' + id;
    if (!cache.has(key)) cache.set(key, db.getRow(kind, id));
    const row = cache.get(key);
    return row && !row.d.deletedAt ? { ...row.d, id: row.id } : undefined;
  };
  const binding = (personId?: string, stationId?: string, departmentId?: string): Binding => {
    const user = lookup('users', personId);
    return { stationId: stationId || user?.stationId || undefined, departmentId: departmentId || findDepartmentId(user, scope.departments) };
  };
  return ({ kind, recordId }: FocusTarget, supplied?: ReturnType<typeof lookup>) => {
    const data = supplied || lookup(kind, recordId);
    if (!data || data.deletedAt) return null;
    const me = auth.user.id;
    const parent = kind === 'bulletinStories' ? lookup('bulletins', data.bulletinId) : kind === 'episodes' ? lookup('programs', data.programId) : undefined;
    const work = kind === 'workLogEntries';
    const ownWork = work && data.employeeId === me;
    const managesWork = work && canManageWorkLogScope(auth, data, scope.departments, scope.settings);
    if (work ? !auth.can('tasks.view') || !moduleAllowed(auth, 'tasks') || !moduleAllowed(auth, 'tasks', data.stationId) || !(ownWork || managesWork)
      : !canRead(auth, kind, data, lookup)) return null;
    if (kind === 'bulletinStories' && !parent) return null;

    let bindings: Binding[];
    let canChange: boolean;
    switch (kind) {
      case 'tasks':
        bindings = [binding(taskAssigneeId(data), data.stationId, data.departmentId)];
        canChange = auth.can('tasks.create_assign') || taskAssignedTo(data, me) || !!auth.departmentTaskMembers?.()?.has(taskAssigneeId(data) || '');
        break;
      case 'productionCards': {
        const rights = cardWorkflowAccess(auth.user, data, { view: auth.can('cards.view'), manage: auth.can('cards.manage'), work: auth.can('cards.work') });
        bindings = [binding(data.ownerId, data.ownerStationId), ...(data.steps || []).filter((step: { status: string }) => step.status !== 'SKIPPED')
          .map((step: { assigneeId?: string; stationId?: string; departmentId?: string }) => binding(step.assigneeId, step.stationId, step.departmentId))];
        canChange = rights.canManage || rights.canWork && cardAssignedTo(data, me);
        break;
      }
      case 'workLogEntries':
        bindings = [{ stationId: data.stationId, departmentId: data.departmentId }];
        canChange = ownWork || managesWork;
        break;
      case 'news':
        bindings = [binding(data.authorId, data.stationId, data.departmentId)];
        canChange = canEditNewsContent(auth.can, me, data);
        break;
      case 'bulletinStories':
        bindings = [binding(data.writerId || parent.editorId, parent.stationId, parent.departmentId)];
        canChange = auth.can('bulletins.edit') || parent.editorId === me || auth.can('bulletins.manage');
        break;
      case 'bulletins':
        bindings = [binding(data.editorId, data.stationId, data.departmentId)];
        canChange = auth.can('bulletins.manage') || data.editorId === me;
        break;
      case 'programs':
        bindings = [binding(data.producerId, data.stationId, data.departmentId)];
        canChange = auth.can('programs.manage');
        break;
      case 'episodes':
        bindings = [binding(data.producerId || parent?.producerId, data.stationId || parent?.stationId, data.departmentId || parent?.departmentId)];
        canChange = auth.can('episodes.edit') || auth.can('rundown.edit');
        break;
    }
    bindings = bindings.filter(item => stationBindingVisible(auth, item.stationId, scope.settings));
    if (!bindings.length) return null;
    const root = kind === 'productionCards' ? 'cards' : work ? (ownWork ? 'work-log' : 'work-log-reports') : kind;
    const enc = encodeURIComponent;
    const path = kind === 'bulletinStories' ? '/bulletins/' + enc(data.bulletinId) + '?story=' + enc(recordId) : '/' + root + '/' + enc(recordId);
    const status = typeof data.status === 'string' ? data.status : undefined;
    const title = (work && data.templateSnapshot ? workLogEntryTitle(data) : data.title || data.name || data.slug) || WORK_FOCUS_RECORD_LABELS[kind];
    const view = (focus: WorkFocus, inherited?: boolean, fieldLink = false): WorkFocusLink | null => {
      const match = bindings.find(item => fieldLink && work || (!focus.stationIds.length || !!item.stationId && focus.stationIds.includes(item.stationId)) &&
        (!focus.departmentIds.length || !!item.departmentId && focus.departmentIds.includes(item.departmentId)));
      return match ? { kind, recordId, title, status, path, ...match, dueAt: data.dueAt || data.dueDate,
        date: data.workDate || data.date || data.broadcastDate || data.createdAt || parent?.broadcastDate || parent?.date, ...(inherited ? { inherited } : {}) } : null;
    };
    return { data, canChange, view };
  };
}
export const linkTotals = (links: WorkFocusLink[], today: string) => {
  let completed = 0, approved = 0, overdue = 0;
  for (const link of links) {
    const status = link.status?.toUpperCase() || '';
    const done = ['COMPLETED', 'DONE', 'CLOSED', 'PUBLISHED', 'BROADCASTED'].includes(status) ||
      link.kind === 'workLogEntries' && (status === 'APPROVED' || status === 'RECORDED');
    if (done) completed++;
    if (status === 'APPROVED') approved++;
    if (!done && !['ARCHIVED', 'CANCELLED', 'CANCELED', 'REJECTED'].includes(status) && link.dueAt &&
      (link.dueAt.length === 10 ? link.dueAt < today : Date.parse(link.dueAt) < Date.now())) overdue++;
  }
  return { linked: links.length, completed, approved, overdue };
};

/** Match the visible direct, custom field, and inherited links once per record. */
export function linksForFocus(db: NewsroomDatabase, reader: ReturnType<typeof recordReader>, focus: WorkFocus, direct: FocusTarget[]) {
  const visible = new Set<string>();
  const links = direct.flatMap(target => {
    const item = reader(target)?.view(focus);
    if (!item) return [];
    visible.add(targetKey(target));
    return [item];
  });
  for (const row of db.workLogEntriesForFocusField(focus.id)) {
    const target = { kind: 'workLogEntries', recordId: row.id } as const;
    if (visible.has(targetKey(target))) continue;
    const item = reader(target, row.d)?.view(focus, false, true);
    if (!item) continue;
    visible.add(targetKey(target));
    links.push(item);
  }
  if (visible.size && direct.some(target => target.kind !== 'workLogEntries' && visible.has(targetKey(target)))) {
    for (const row of db.workLogEntriesForFocusSources(direct.filter(target => visible.has(targetKey(target))).map(target => target.recordId))) {
      const original = sourceTarget(row.d.source);
      const target = { kind: 'workLogEntries', recordId: row.id } as const;
      const day = row.d.workDate;
      if (!original || !visible.has(targetKey(original)) || visible.has(targetKey(target)) ||
        typeof day !== 'string' || day < focus.startsOn || day > focus.endsOn) continue;
      const item = reader(target, row.d)?.view(focus, true);
      if (item) {
        visible.add(targetKey(target));
        links.push(item);
      }
    }
  }
  return links;
}

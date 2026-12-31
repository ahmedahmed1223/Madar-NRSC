import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { CollectionName, EntityRow } from '../shared/collections';
import { canOpenScreen } from '../shared/screens';
import { assignedWorkOnly } from '../shared/assignedWork';
import { findDepartmentId } from '../shared/departments';
import { addDaysIso, fromLocalInputValue, stationTimeZone } from '../shared/dates';
import type { WorkCalendarEvent } from '../shared/workCalendar';
import { findUserRole } from '../shared/rbac';
import { taskAssigneeId } from '../shared/assignedWork';
import { workLogEntryTitle } from '../shared/workLogEntryTitle';
import { WORK_FOCUS_RECORD_LABELS, type WorkFocusRecordKind } from '../shared/workFocus';
import { explicitProductionLinks, PRODUCTION_RECORD_LABELS, productionRecordKey, productionReverseKinds,
  validProductionRef, type ProductionLink, type ProductionRecordKind, type ProductionRef, type ProductionRelationsPage, type RelatedProductionItem, type RelationKind } from '../shared/productionRelations';
import type { AuthContext } from './auth';
import type { CollectionPagePosition, NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { canRead, stationBindingVisible } from './policy';
import { recordReader } from './workFocusRecords';
import { focusScope } from './workFocusScope';

const pageSize = 50, scanBudget = 400, resultBudget = 100, durationBudgetMs = 180;
const cursorKey = randomBytes(32); // Ephemeral and opaque: raw cursors may refer to unauthorized records.
type Cursor = { source: string; user: string; session: string; db: string; rev: number; kind: number; after: CollectionPagePosition | null; clipped: boolean };
function seal(value: Cursor) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', cursorKey, iv);
  const bytes = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64url');
}
function unseal(token: string): Cursor | undefined {
  if (token.length > 1800 || !/^[A-Za-z0-9_-]+$/.test(token)) return;
  try {
    const bytes = Buffer.from(token, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', cursorKey, bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')) as Cursor;
  } catch { return undefined; }
}
const text = (value: unknown, max = 300) => typeof value === 'string' && value.trim() ? value.slice(0, max) : undefined;
const focusKind = (kind: ProductionRecordKind): kind is WorkFocusRecordKind => Object.hasOwn(WORK_FOCUS_RECORD_LABELS, kind);
const routeKind = (kind: ProductionRecordKind) => kind === 'productionCards' ? 'cards' : kind === 'bulletinStories' ? 'bulletins'
  : kind === 'news' ? 'news' : kind;

/** Bounded request-local reader. The relationship itself grants no new visibility. */
export function relatedReader(db: NewsroomDatabase, auth: AuthContext) {
  const settings = db.getRow('settings', 'singleton')?.d;
  const focus = focusScope(auth, settings);
  const readFocusRecord = recordReader(db, auth, focus);
  const records = new Map<string, EntityRow | null>();
  const obtain = (kind: CollectionName, id: string) => {
    const key = JSON.stringify([kind, id]);
    if (!records.has(key)) records.set(key, db.getRow(kind, id));
    return records.get(key) ?? null;
  };
  const lookup = (kind: CollectionName, id: string) => {
    if (typeof id !== 'string' || !id) return undefined;
    const row = obtain(kind, id);
    return row && !row.deleted && !row.d?.deletedAt ? row.d : undefined;
  };
  const canOpen = (screen: string) => canOpenScreen(screen, findUserRole(auth.user, auth.roles), auth.can, auth.user.role === 'SUPER_ADMIN');
  const canView = (ref: ProductionRef, row: EntityRow | null) => {
    if (!row || row.deleted || !row.d || row.d.deletedAt || row.c !== ref.kind || row.id !== ref.id) return false;
    const data = row.d;
    if (focusKind(ref.kind)) {
      if (!readFocusRecord({ kind: ref.kind, recordId: ref.id }, { ...data, id: row.id })) return false;
      if (ref.kind === 'bulletinStories' || ref.kind === 'episodes') {
        const parent = ref.kind === 'bulletinStories' ? validProductionRef('bulletins', data.bulletinId) : validProductionRef('programs', data.programId);
        // An explicit parent must exist and remain within the permitted station; do not infer a parent for legacy records.
        if (parent) {
          const record = lookup(parent.kind, parent.id);
          if (!record || !stationBindingVisible(auth, record.stationId ?? record.ownerStationId, settings)) return false;
          // Programme assignments may grant just the episode; avoid revealing the parent.
          if (ref.kind === 'bulletinStories' && !canRead(auth, 'bulletins', record, lookup)) return false;
        } else if (ref.kind === 'bulletinStories') return false;
      }
      return true;
    }
    if (!canRead(auth, ref.kind, data, lookup)) return false;
    if (ref.kind === 'media' && (data.privateMessageMedia || !auth.can('media.view') || !moduleAllowed(auth, 'media'))) return false;
    if (!canOpen(routeKind(ref.kind))) return false;
    const boundUserId = ref.kind === 'media' ? data.ownerId || data.uploadedById : ref.kind === 'requests' ? undefined : data.createdById;
    const station = ref.kind === 'bookings' ? lookup('resources', data.resourceId)?.stationId
      : data.stationId ?? data.ownerStationId ?? (boundUserId ? lookup('users', boundUserId)?.stationId : undefined);
    return stationBindingVisible(auth, station, settings);
  };
  const read = (ref: ProductionRef, candidate?: EntityRow) => {
    const row = candidate ?? obtain(ref.kind, ref.id);
    return canView(ref, row) ? row! : undefined;
  };
  const projected = (ref: ProductionRef, row: EntityRow): Omit<RelatedProductionItem, 'relations'> => {
    const data = row.d;
    const parent = ref.kind === 'bulletinStories' ? lookup('bulletins', data.bulletinId) : undefined;
    const owner = ref.kind === 'tasks' ? taskAssigneeId(data) : ref.kind === 'media' ? data.ownerId || data.uploadedById
      : ref.kind === 'news' ? data.authorId : undefined;
    const stationId = text(data.stationId ?? data.ownerStationId ?? parent?.stationId ?? (owner && lookup('users', owner)?.stationId), 128);
    const path = ref.kind === 'bulletinStories' ? '/bulletins/' + encodeURIComponent(data.bulletinId) + '?story=' + encodeURIComponent(ref.id)
      : ref.kind === 'workLogEntries' ? (data.employeeId === auth.user.id ? '/work-log/' : '/work-log-reports/') + encodeURIComponent(ref.id)
        : '/' + routeKind(ref.kind) + '/' + encodeURIComponent(ref.id);
    const title = ref.kind === 'workLogEntries' && data.templateSnapshot ? workLogEntryTitle(data) : text(data.title || data.name || data.slug || (ref.kind === 'media' ? data.fileName : undefined));
    return { ref, title: title || PRODUCTION_RECORD_LABELS[ref.kind], path, version: row.v,
      ...(text(data.status, 80) && { status: text(data.status, 80) }), ...(text(data.dueAt || data.dueDate, 64) && { dueAt: text(data.dueAt || data.dueDate, 64) }),
      ...(stationId && stationBindingVisible(auth, stationId, settings) && { stationId }) };
  };
  const validProof = (link: ProductionLink, owner: ProductionRef) => {
    if (!link.via) return true;
    const intermediary = read(link.via);
    // A copied request's bulletin must be the actual parent of the same readable child.
    return owner.kind === 'requests' && link.ref.kind === 'bulletins' && intermediary?.d.bulletinId === link.ref.id;
  };
  return { read, projected, validProof, readFocusRecord };
}

export type ProductionRelationsResult = { kind: 'ok'; data: ProductionRelationsPage } | { kind: 'missing' } | { kind: 'stale' };
export function readProductionRelations(db: NewsroomDatabase, auth: AuthContext, source: ProductionRef, token?: string): ProductionRelationsResult {
  const reader = relatedReader(db, auth);
  const existing = reader.read(source);
  if (!existing) return { kind: 'missing' };
  const rev = db.currentRev(); const dbId = db.dbId; const sourceKey = productionRecordKey(source);
  const groups = productionReverseKinds[source.kind];
  const init: Cursor = { source: sourceKey, user: auth.user.id, session: auth.sessionId, db: dbId, rev, kind: 0, after: null, clipped: false };
  const state = token ? unseal(token) : init;
  if (!state || state.source !== sourceKey || state.user !== auth.user.id || state.session !== auth.sessionId || state.db !== dbId || state.rev !== rev ||
    !Number.isInteger(state.kind) || state.kind < 0 || state.kind > groups.length) return { kind: 'stale' };
  const items = new Map<string, RelatedProductionItem>();
  const add = (ref: ProductionRef, relation: RelationKind, row?: EntityRow) => {
    const key = productionRecordKey(ref);
    if (key === sourceKey) return;
    const prior = items.get(key);
    if (prior) { if (!prior.relations.includes(relation)) prior.relations.push(relation); return; }
    const target = reader.read(ref, row);
    if (target) items.set(key, { ...reader.projected(ref, target), relations: [relation] });
  };
  if (!token) {
    const direct = explicitProductionLinks(source.kind, existing.d);
    state.clipped ||= direct.clipped;
    for (const link of direct.links) if (reader.validProof(link, source)) add(link.ref, link.relation);
  }
  const deadline = performance.now() + durationBudgetMs;
  let scanned = 0;
  while (state.kind < groups.length && scanned < scanBudget && items.size < resultBudget && performance.now() < deadline) {
    const kind = groups[state.kind];
    const page = db.listCollectionPageAfter(kind, state.after, Math.min(pageSize, scanBudget - scanned));
    if (!page.length) { state.kind++; state.after = null; continue; }
    for (const row of page) {
      state.after = { position: row.p, id: row.id }; scanned++;
      const ref = validProductionRef(kind, row.id);
      if (ref && !row.deleted && row.d && !row.d.deletedAt) {
        const candidates = explicitProductionLinks(kind, row.d);
        if (candidates.clipped && reader.read(ref, row)) state.clipped = true;
        const matching = candidates.links.filter(link => productionRecordKey(link.ref) === sourceKey);
        if (matching.length && reader.read(ref, row)) for (const link of matching) if (reader.validProof(link, ref)) add(ref, link.relation, row);
      }
      if (scanned >= scanBudget || items.size >= resultBudget || performance.now() >= deadline) break;
    }
  }
  const more = state.kind < groups.length;
  return { kind: 'ok', data: { source, items: [...items.values()], complete: !more && !state.clipped,
    ...(more && { nextCursor: seal(state) }), scope: { userId: auth.user.id, dbId } } };
}

export type ProductionCalendarQuery = { from: string; to: string; scope: 'personal' | 'department'; department?: string };
export function validProductionCalendarRange(from: string, to: string) {
  const dates = [from, to].map(value => /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value + 'T00:00:00Z') : NaN);
  return dates.every(Number.isFinite) && dates.every((date, idx) => new Date(date).toISOString().slice(0, 10) === [from,to][idx]) &&
    dates[1] >= dates[0] && dates[1] - dates[0] <= 41 * 86_400_000;
}

type CalendarResult = { kind: 'denied' } | { kind: 'stale' } | { kind: 'ok'; data: {
  scope: { userId: string; dbId: string }; events: WorkCalendarEvent[]; complete: boolean;
} };
const hhmm = (value: unknown): value is string => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const calendarDone = (value: string) => ['DONE','CANCELLED','BROADCASTED','ARCHIVED','COMPLETED'].includes(value);

/** Planned editorial milestones only; work effort and bookings remain their independent canonical events. */
export async function readProductionCalendar(db: NewsroomDatabase, auth: AuthContext, query: ProductionCalendarQuery): Promise<CalendarResult> {
  const open = (screen: string) => canOpenScreen(screen, findUserRole(auth.user, auth.roles), auth.can, auth.user.role === 'SUPER_ADMIN');
  if (!open('work-calendar') || assignedWorkOnly(auth.can)) return { kind: 'denied' };
  const settings = db.getRow('settings', 'singleton')?.d;
  const focus = focusScope(auth, settings);
  if (query.scope === 'department' && (!query.department || !focus.choices.some(item => item.id === query.department) ||
    !(focus.canManage || ['tasks.create_assign', 'cards.manage', 'requests.manage'].some(auth.can)))) return { kind: 'denied' };
  const zone = stationTimeZone(settings?.defaultTimezone) || 'UTC';
  const first = addDaysIso(query.from, -1), last = query.to;
  const dbId = db.dbId, rev = db.currentRev();
  const reader = relatedReader(db, auth);
  const events: WorkCalendarEvent[] = [];
  let complete = true;
  const users = new Map<string, ReturnType<NewsroomDatabase['getRow']>>();
  for (const collection of ['episodes', 'bulletins', 'diary'] as const) {
    if (!open(collection) || !moduleAllowed(auth, collection === 'episodes' ? 'programmes' : collection === 'bulletins' ? 'bulletins' : 'planning')) continue;
    let rows: EntityRow[];
    try { rows = await db.editorialCalendarRows(collection, first, last, 201); }
    catch { complete = false; continue; }
    if (rows.length > 200) { complete = false; rows = rows.slice(0, 200); }
    for (const candidate of rows) {
      const ref = validProductionRef(collection, candidate.id);
      if (!ref) continue;
      // Re-read by exact key after the bounded snapshot; no stale row grants access.
      const row = reader.read(ref);
      if (!row) continue;
      const data = row.d;
      const owners: string[] = [...new Set<string>((collection === 'episodes' ? [data.producerId, data.presenterId] : collection === 'bulletins' ? [data.editorId] :
        Array.isArray(data.assigneeIds) ? [...data.assigneeIds.slice(0, 30), data.createdById] : [data.createdById]).filter((id): id is string => typeof id === 'string' && !!id))];
      let assigneeId: string | undefined;
      if (query.scope === 'personal') {
        if (!owners.includes(auth.user.id)) continue;
        assigneeId = auth.user.id;
      } else {
        assigneeId = owners.find(id => {
          if (!users.has(id)) users.set(id, db.getRow('users', id));
          const user = users.get(id)?.d;
          if (!user || user.deletedAt || !stationBindingVisible(auth, user.stationId, settings)) return false;
          return findDepartmentId(user, focus.departments) === query.department &&
            focus.visible({ stationIds: user.stationId ? [user.stationId] : [], departmentIds: [query.department!] });
        });
        if (!assigneeId) continue;
      }
      const title = reader.projected(ref, row).title;
      const status = text(data.status, 80) || 'PLANNING';
      const kind = collection === 'episodes' ? 'episode' : collection === 'bulletins' ? 'bulletin' : 'diary';
      const base = { kind: 'editorial' as const, title, assigneeId, status, completed: calendarDone(status), path: '/' + collection + '/' + encodeURIComponent(ref.id) };
      const add = (id: string, day: unknown, start: unknown, end?: unknown, duration?: unknown, prefix = '') => {
        if (typeof day !== 'string' || day < first || day > last || !validProductionCalendarRange(day, day)) return;
        const allDay = !hhmm(start);
        if (allDay && day < query.from) return;
        const startIso = !allDay ? fromLocalInputValue(day + 'T' + start, zone) : day;
        if (!startIso) return;
        const endIso = !allDay && hhmm(start) && hhmm(end) && end !== start ? fromLocalInputValue((end < start ? addDaysIso(day, 1) : day) + 'T' + end, zone)
          : !allDay && typeof duration === 'number' && Number.isFinite(duration) && duration > 0 && duration <= 7 * 86_400 ? new Date(Date.parse(startIso) + duration * 1000).toISOString() : undefined;
        if (day < query.from && (!endIso || endIso <= fromLocalInputValue(query.from + 'T00:00', zone))) return;
        events.push({ ...base, ...(prefix && { title: prefix + title }), id: 'editorial:' + kind + ':' + ref.id + id,
          start: startIso, allDay, ...(endIso && { end: endIso }) });
      };
      if (collection === 'episodes') {
        add(':air', data.broadcastDate, data.startTime, data.endTime, typeof data.durationMinutes === 'number' ? data.durationMinutes * 60 : undefined);
        // RecordingDate has no independent clock field; present it as a separate undated-time milestone, not a second air slot.
        if (data.recordingDate) add(':recording', data.recordingDate, undefined, undefined, undefined, 'تسجيل: ');
      } else if (collection === 'bulletins') add('', data.date, data.startTime, undefined, data.plannedSeconds);
      else add('', data.date, data.startTime, data.endTime);
    }
  }
  if (db.dbId !== dbId || db.currentRev() !== rev) return { kind: 'stale' };
  const canonical = [...new Map(events.map(event => [event.id, event])).values()].sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
  return { kind: 'ok', data: { scope: { userId: auth.user.id, dbId }, events: canonical, complete } };
}

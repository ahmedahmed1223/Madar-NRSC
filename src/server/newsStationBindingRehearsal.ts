import { ENTITY_ID_PATTERN } from '../shared/collections';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { stationBindingVisible } from './policy';
import { SyncReject } from './syncStampers';

type Binding = { version: 1; stationId: string; initialCreatorId: string };
const armed = new WeakSet<NewsroomDatabase>();
const key = (id: string) => 'news_station_binding_rehearsal:v1:' + id;
const recordId = (value: unknown): value is string =>
  typeof value === 'string' && ENTITY_ID_PATTERN.test(value) && value !== '.' && value !== '..';
const stationId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(value);
const unavailable = () => new SyncReject('FORBIDDEN', 'مرجع محطة الخبر غير متاح');
const immutable = () => new SyncReject('FORBIDDEN', 'لا يمكن تغيير مصدر الخبر المسجل');

export function armNewsStationBindingRehearsal(db: NewsroomDatabase) {
  if (process.env.NODE_ENV !== 'test' || db.engine !== 'sqlite') throw new Error('Isolated SQLite rehearsal only');
  armed.add(db);
  return () => armed.delete(db);
}

export function isNewsStationBindingRehearsal(db: NewsroomDatabase) {
  return armed.has(db);
}

export function rehearsalNewsStationBinding(db: NewsroomDatabase, id: string): Binding | null {
  if (!armed.has(db)) return null;
  const raw = db.getMeta(key(id));
  if (raw === null) return null;
  let binding: Binding;
  try { binding = JSON.parse(raw); } catch { throw unavailable(); }
  if (!binding || binding.version !== 1 || !stationId(binding.stationId) || !recordId(binding.initialCreatorId)) throw unavailable();
  return binding;
}

function allowedAt(db: NewsroomDatabase, auth: AuthContext, station: string) {
  const settings = db.getRow('settings', 'singleton')?.d;
  return Array.isArray(settings?.stations) &&
    settings.stations.filter((row: { id?: unknown }) => row?.id === station).length === 1 &&
    stationBindingVisible(auth, station, settings) && moduleAllowed(auth, 'news', station);
}

export function checkNewsStationWrite(db: NewsroomDatabase, auth: AuthContext, id: string, before: Record<string, unknown> | null) {
  const binding = rehearsalNewsStationBinding(db, id);
  if (binding && (!before || !allowedAt(db, auth, binding.stationId))) throw unavailable();
}

export function prepareNewsStationCreate(
  db: NewsroomDatabase, auth: AuthContext, id: string, before: Record<string, unknown> | null, change: Record<string, unknown>,
): { row: Record<string, unknown>; binding?: Binding } {
  if (Object.hasOwn(change, 'newsStationBinding')) throw immutable();
  const requested = Object.hasOwn(change, 'initialStationId');
  const { initialStationId, ...row } = change;
  if (before) {
    if (requested) throw immutable();
    if (rehearsalNewsStationBinding(db, id) &&
      (row.stationId !== before.stationId || row.ownerStationId !== before.ownerStationId)) throw immutable();
    return { row };
  }
  if (!requested) return { row };
  if (!recordId(id) || !recordId(auth.user.id) || !stationId(initialStationId) ||
    !auth.can('news.create') || row.status !== 'DRAFT' || row.deletedAt ||
    Object.hasOwn(row, 'stationId') || Object.hasOwn(row, 'ownerStationId') ||
    !allowedAt(db, auth, initialStationId)) throw unavailable();
  return { row, binding: { version: 1, stationId: initialStationId, initialCreatorId: auth.user.id } };
}

/** Persist only immediately after the canonical row write, in the same SQLite transaction. */
export function persistNewsStationBinding(db: NewsroomDatabase, id: string, binding: Binding) {
  db.setMeta(key(id), JSON.stringify(binding));
}

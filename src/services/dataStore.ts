import { isWorkspaceRecord, MAX_WORKSPACE_RECORDS, workspaceRecordKey, workspaceRecordKinds, type WorkspaceRecord } from './workspaceRecords';
import { EXTENDED_LAUNCHER_RESULT_LIMIT, LAUNCHER_CATALOG_SOURCES, type ExtendedLauncherResults, type ExtendedLauncherSource, sameTaskLauncherHit, taskLauncherHit, TASK_LAUNCHER_LIMIT, TASK_LAUNCHER_QUERY_LENGTH, type TaskLauncherHit } from "../shared/taskLauncherSearch";
import {
  APPEND_ONLY_COLLECTIONS,
  COLLECTIONS,
  COLLECTION_NAMES,
  ENTITY_ID_PATTERN,
  CollectionName,
  EntityRow,
  SINGLETON_ID,
  SyncOp,
  SyncOpResult,
  collectionForStorageKey,
  lockIdFor,
} from '../shared/collections';
import { ApiError, apiFetch, withRequestDeadline } from './http';
import { selectTerminalAccount, sharedTerminalEnabled } from './sharedTerminal';
import type { EditorialTask, TaskStatus } from '../types';
import { migrateLegacyOutbox, newOutboxToken, syncScopeKey, updateOutbox, withOutboxLock, type OutboxAcknowledgement, type OutboxEntry, type OutboxSnapshot, type SyncScope } from './dataSyncOutbox';
import { moduleForCollection, moduleForRecord, MODULE_UNAVAILABLE, type ModuleAvailability } from '../shared/moduleAccess';

export type ReviewedBulkTask = {
  scope: string;
  task: EditorialTask;
  version: number;
  position: number;
  requestId: string;
};

// Only used within one synchronous remote batch; never survives a pull or account switch.
interface RemoteBatchList {
  items: any[];
  accepted: number;
  indices?: Map<string, number> | null;
}
type RemoteBatch = Map<CollectionName, RemoteBatchList>;
const REMOTE_BATCH_MIN = 16;

function firstRowIndices(items: any[]): Map<string, number> | null {
  const indices = new Map<string, number>();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    // A malformed row or accessor must not make an otherwise short-circuiting
    // linear lookup fail earlier. Only index ordinary IDs in the snapshot.
    if (!item || typeof item !== 'object') return null;
    const field = Object.getOwnPropertyDescriptor(item, 'id');
    if (!field || !('value' in field) || typeof field.value !== 'string') return null;
    if (!indices.has(field.value)) indices.set(field.value, i);
  }
  return indices;
}

interface RowMeta {
  /** Server version; 0 while a locally created row awaits its first acknowledgement. */
  v: number;
  p: number;
  /** JSON of the last state known to match the server (used for change detection). */
  json: string;
}

export type DataStoreEvent =
  /** The server advanced or replaced the access view, even if no visible row accompanied the change. */
  | { type: 'server-revision'; sameAccess?: boolean }
  | { type: 'data-changed'; collections: CollectionName[]; remote: boolean }
  | { type: 'write-confirmation'; collection: CollectionName; id: string; outcome: WriteOutcome }
  | { type: 'sync-error'; code: string; message: string; collection: CollectionName }
  | {
      type: 'sync-status';
      pending: number;
      /** The server answered the last request (false after a failed attempt or a dropped stream). */
      online: boolean;
      /** What the browser reports (navigator.onLine). */
      browserOnline?: boolean;
      /** When the next automatic retry is due (epoch ms), or null when none is scheduled. */
      retryAt?: number | null;
    }
  /** The server answered from a different database than before (several copies behind one address). */
  | { type: 'storage-warning'; message: string };

export interface WriteOutcome {
  ok: boolean;
  /** Still waiting for the server when the wait ended (kept and retried in the background). */
  pending?: boolean;
  /**
   * There is no connection: the write is stored on this device and will be sent automatically
   * once the connection is back. Always comes with `pending: true`.
   */
  queued?: boolean;
  message?: string;
}

interface CollectionWindow {
  cursor: string | null;
  hasMore: boolean;
}

interface CollectionPageResponse {
  rows: EntityRow[];
  cursor: string | null;
  hasMore: boolean;
}

interface CollectionSearchWindow extends CollectionPageResponse {
  query: string;
}

/** Said to the user when a write waits on this device for the connection to come back. */
export const QUEUED_MESSAGE = 'محفوظ على جهازك — سيُرسل تلقائياً عند عودة الاتصال.';
const QUEUED_OUTCOME: WriteOutcome = { ok: false, pending: true, queued: true, message: QUEUED_MESSAGE };
const PENDING_STORAGE_WARNING = 'تعذّر حفظ التعديلات على هذا الجهاز. أبقِ الصفحة مفتوحة حتى يعود الاتصال ويكتمل إرسالها.';

/** Browser connectivity as seen by the sync layer; injectable for tests. */
export interface Connectivity {
  isOnline(): boolean;
  /** Calls back on the browser's online/offline events; returns an unsubscribe function. */
  subscribe(listener: (online: boolean) => void): () => void;
}

const browserConnectivity: Connectivity = {
  // Node (tests, SSR) has no navigator.onLine: treat as online.
  isOnline: () => typeof navigator === 'undefined' || (navigator as Navigator).onLine !== false,
  subscribe(listener) {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => undefined;
    const on = () => listener(true);
    const off = () => listener(false);
    const resume = () => { if (document.visibilityState === 'visible' && navigator.onLine !== false) on(); };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', resume);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pageshow', resume);
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  },
};

export interface DataStoreOptions {
  connectivity?: Connectivity;
  /** Source of randomness for retry jitter (0 ≤ x < 1). */
  random?: () => number;
}

/** First retry after a failed sync, doubled on each further failure… */
export const RETRY_BASE_MS = 1000;
/** …up to this cap. */
export const RETRY_MAX_MS = 60_000;
/** While the browser says it is offline, one probe this often in case navigator.onLine is wrong. */
export const OFFLINE_PROBE_MS = 60_000;

type AttemptResult = 'ok' | 'again' | 'network' | 'server' | 'auth' | 'idle';

type Listener = (event: DataStoreEvent) => void;

interface PendingWrite {
  token: string;
  predecessorToken?: string;
  c: CollectionName;
  id: string;
  op: SyncOp['op'];
  baseV?: number;
  upcomingAirStartedAt?: string;
  sent?: SyncOp;
}

interface PendingStorage {
  scope: SyncScope;
  saved: Map<string, OutboxEntry>;
  acknowledgements: Map<string, OutboxAcknowledgement>;
  deferredWaiters: Map<string, string>;
  writes: Promise<void>;
  backlog: number;
}

const SCOPE_WARNING = 'تغيّر الحساب أو قاعدة البيانات. بقيت التعديلات المعلّقة مرتبطة بمصدرها.';
const JOURNAL_KEY = 'nrcs_recent_writes_v1';
const accountStorageKey = (key: string, userId: string) => `${key}:${userId}`;

const scopedJournalKey = (userId: string, dbId: string) => accountStorageKey(JOURNAL_KEY, syncScopeKey({ userId, dbId }));
/** Writes the server confirmed recently, kept to resend if it later answers from older data. */
const JOURNAL_MS = 30 * 60_000;
const JOURNAL_MAX = 300;

interface JournalEntry {
  c: CollectionName;
  id: string;
  op: 'upsert' | 'delete';
  d?: any;
  p?: number;
  /** Row version the server gave this write. */
  v: number;
  at: number;
}

interface PersistedJournal {
  userId: string;
  /** Database and revision the entries were confirmed by. */
  dbId: string | null;
  rev: number;
  entries: JournalEntry[];
}
const BATCH_SIZE = 200;
const POLL_FALLBACK_MS = 30_000;

const EMPTY_LIST: readonly unknown[] = Object.freeze([]);
const clone = <T>(v: T): T => {
  if (v === undefined || v === null || typeof v !== 'object') return v;
  try {
    return structuredClone(v);
  } catch {
    return JSON.parse(JSON.stringify(v));
  }
};
const keyOf = (c: CollectionName, id: string) => `${c}\u0000${id}`;

/**
 * Browser-side mirror of the server's SQLite collections.
 *
 * Reads are synchronous (from memory) so the existing views keep working unchanged.
 * Writes are diffed per row, applied optimistically, and pushed to the server in batches
 * with the row version they were based on. If another user changed the row in the
 * meantime the server answers CONFLICT and the local copy is replaced by the latest one.
 * Other users' changes arrive through Server-Sent Events (with a polling fallback).
 */
export type Transport = <T>(url: string, init?: RequestInit & { json?: unknown; onDownloadProgress?: () => void }) => Promise<T>;

export class DataStore {
  /** `transport` is injectable so tests can run several independent users in one process. */
  constructor(private request: Transport = apiFetch, private realtime = true, options: DataStoreOptions = {}) {
    this.connectivity = options.connectivity ?? browserConnectivity;
    this.random = options.random ?? Math.random;
  }

  private connectivity: Connectivity;
  private random: () => number;

  private data = new Map<CollectionName, any>();
  // An array shared with getSnapshot must never be reused for another write,
  // even when a caller observes it inside a synchronous remote batch.
  private readonly mutableRemoteLists = new WeakSet<any[]>();
  private meta = new Map<CollectionName, Map<string, RowMeta>>();
  private collectionWindows = new Map<CollectionName, CollectionWindow>();
  // A page of stories spans multiple bulletins. Only an explicit rundown load
  // proves that all children of one bulletin were present in a partial snapshot.
  private completeBulletins = new Set<string>();
  private collectionHydrations = new Map<CollectionName, Promise<void>>();
  private collectionSearchWindows = new Map<CollectionName, CollectionSearchWindow>();
  private searchGenerations = new Map<CollectionName, number>();
  private dirty = new Map<string, PendingWrite>();
  private inFlight = new Map<string, PendingWrite>();
  private listeners = new Set<Listener>();
  private rev = 0;
  private announcedRev = 0;
  private lastReceivedAt?: number;
  private lastSentAt?: number;
  private requestEpisodeRefEpoch = 0;
  private requestEpisodePin: string | null = null;
  private accessRevision?: string;
  private modules?: ModuleAvailability;
  private workLogReportDelegated?: boolean;
  private userId: string | null = null;
  private lifecycle = 0;
  private lifecycleController: AbortController | null = null;
  private ready = false;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  /** The one scheduled retry after a failure (or the offline probe). */
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAt: number | null = null;
  /** Consecutive failed sync attempts; drives the exponential backoff. */
  private failures = 0;
  private lastFailure: Exclude<AttemptResult, 'ok' | 'again' | 'idle'> | null = null;
  /** The single sync request in flight, if any. */
  private syncing: Promise<void> | null = null;
  private attemptListeners = new Set<() => void>();
  private unsubscribeConnectivity: (() => void) | null = null;
  private online = true;
  private pulling = false;
  private pullAgain = false;
  private pendingStreamRevision = 0;
  private eventSource: EventSource | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  /** Identity of the server database; a change means the deployment serves several copies. */
  private dbId: string | null = null;
  /** After a malformed batch, ops are sent one by one so a single bad op cannot sink the rest. */
  private singleOps = 0;
  private waiters = new Map<string, ((o: WriteOutcome) => void)[]>();
  private lastErrorAt = 0;
  /** Set when a response came from another database: the next pull reloads everything. */
  private dbSwitched = false;
  private workspaceGeneration = 0;
  private journal = new Map<string, JournalEntry>();
  private journalDbId: string | null = null;
  private journalRev = 0;

  /**
   * Resolves once the server has accepted or refused the pending write of this row, so forms
   * can report success only when the data is really stored (and keep their input otherwise).
   */
  awaitWrite(c: CollectionName, id: string, timeoutMs = 12_000): Promise<WriteOutcome> {
    const k = keyOf(c, id);
    if (!this.hasPendingWrite(c, id)) return Promise.resolve({ ok: true });
    // No connection: say so at once instead of waiting; the write stays queued on this device.
    if (this.waitingForConnection()) return this.pendingStorage?.writes.then(() => this.offlineWriteOutcome()) ?? Promise.resolve(this.offlineWriteOutcome());
    return new Promise((resolve) => {
      const done = (o: WriteOutcome) => {
        clearTimeout(timer);
        resolve(o);
      };
      const timer = setTimeout(() => {
        const list = this.waiters.get(k) || [];
        this.waiters.set(k, list.filter((f) => f !== done));
        resolve({ ok: false, pending: true, message: 'لم يؤكد الخادم الحفظ بعد؛ سيُعاد الإرسال تلقائياً ولن يُفقد ما كتبته.' });
      }, timeoutMs);
      this.waiters.set(k, [...(this.waiters.get(k) || []), done]);
      this.scheduleFlush(0);
    });
  }

  hasPendingWrite(c: CollectionName, id: string): boolean {
    const key = keyOf(c, id);
    return this.dirty.has(key) || this.inFlight.has(key) || !!this.pendingStorage?.deferredWaiters.has(key);
  }

  private settleWaiters(k: string, outcome: WriteOutcome) {
    if (!outcome.pending) {
      const separator = k.indexOf('\u0000');
      this.emit({ type: 'write-confirmation', collection: k.slice(0, separator) as CollectionName, id: k.slice(separator + 1), outcome });
    }
    const list = this.waiters.get(k);
    if (!list) return;
    this.waiters.delete(k);
    list.forEach((f) => f(outcome));
  }

  /** Every write still waiting is kept on this device: tell its form now. */
  private async settleAllWaitersQueued() {
    const lifecycle = this.lifecycle;
    const userId = this.userId;
    await this.pendingStorage?.writes;
    if (!this.isCurrent(lifecycle, userId)) return;
    for (const k of [...this.waiters.keys()]) this.settleWaiters(k, this.offlineWriteOutcome());
  }

  private offlineWriteOutcome(): WriteOutcome {
    if (this.pendingStorage?.scope.memoryOnly) {
      return { ok: false, pending: true, message: 'التغييرات في هذه الصفحة فقط. أبقها مفتوحة حتى يؤكد الخادم الحفظ.' };
    }
    if (this.pendingStorageFailed) return { ok: false, pending: true, message: PENDING_STORAGE_WARNING };
    return this.lastFailure === 'auth'
      ? { ...QUEUED_OUTCOME, message: 'محفوظ على جهازك. سجّل الدخول بالحساب الأصلي لاستكمال المزامنة.' }
      : { ...QUEUED_OUTCOME };
  }

  /** A stopped session also keeps new edits queued until the owner returns or retries. */
  private waitingForConnection() {
    return this.lastFailure === 'auth' || !this.connectivity.isOnline() || (this.retryTimer !== null && this.lastFailure === 'network');
  }

  private checkDb(dbId: unknown) {
    if (typeof dbId !== 'string' || !dbId) return;
    if (this.dbId && this.dbId !== dbId) {
      this.dbSwitched = true;
      this.workspaceGeneration++;
      this.invalidateRequestEpisodeReference();
      void this.pull();
      this.emit({
        type: 'storage-warning',
        message:
          'الخادم أجاب من قاعدة بيانات مختلفة عن السابقة: هذا النشر يشغّل أكثر من نسخة من النظام بتخزين غير مشترك، فقد تختفي تعديلات. على مدير النظام تشغيل نسخة واحدة بقرص دائم.',
      });
    }
    this.dbId = dbId;
  }

  isReady() {
    return this.ready;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: DataStoreEvent) {
    this.listeners.forEach((l) => {
      try {
        l(event);
      } catch (err) {
        console.error('[DataStore] listener error', err);
      }
    });
  }

  pendingCount() {
    return this.dirty.size + this.inFlight.size + (this.pendingStorage?.backlog ?? 0);
  }

  isServerOnline() {
    return this.online;
  }

  /** Snapshot for status chips: what waits, whether the server answers, and when the next retry is. */
  syncState() {
    return { pending: this.pendingCount(), online: this.online, browserOnline: this.connectivity.isOnline(), retryAt: this.retryAt };
  }

  /** Identifies the hydrated database for local workspace references; never guesses a database. */
  workspaceDatabase(userId: string): string | null {
    return this.ready && !this.dbSwitched && this.userId === userId ? this.dbId : null;
  }

  /** Navigation only. Undefined preserves the original hierarchy for accounts without a rule. */
  workLogReportDelegation(userId: string): boolean | undefined {
    return this.workspaceDatabase(userId) ? this.workLogReportDelegated : undefined;
  }

  /** Identifies this verified entry, not merely the logical DB which a later entry can reuse. */
  workspaceEntryScope(userId: string): string | null {
    const dbId = this.workspaceDatabase(userId);
    return dbId ? JSON.stringify([userId, dbId, this.lifecycle, this.workspaceGeneration]) : null;
  }

  /** Versions may be compared with an offline packet only while all source records are synchronized. */
  synchronizedVersions(userId: string, sources: { collection: CollectionName; id: string }[], check: { collection: CollectionName; id: string }) {
    if (!this.ready || !this.dbId || this.userId !== userId || !this.online || !this.connectivity.isOnline() || this.dbSwitched) return null;
    const isPending = ({ collection, id }: { collection: CollectionName; id: string }) => {
      const key = keyOf(collection, id);
      return this.dirty.has(key) || this.inFlight.has(key);
    };
    if ([...sources, check].some(isPending)) return null;
    const versions = sources.map(({ collection, id }) => this.meta.get(collection)?.get(id)?.v || 0);
    if (versions.some(version => version === 0)) return null;
    return { dbId: this.dbId, versions };
  }

  private emitStatus() {
    this.emit({ type: 'sync-status', ...this.syncState() });
  }

  moduleAvailability(userId: string, module: keyof ModuleAvailability): boolean | undefined {
    return this.userId === userId ? this.modules?.[module] : undefined;
  }

  collectionHasMore(collection: CollectionName): boolean {
    return this.collectionWindows.get(collection)?.hasMore ?? false;
  }

  collectionContextComplete(collection: 'episodes' | 'bulletins', id: string): boolean {
    if (!this.meta.get(collection)?.has(id)) return this.hasPendingWrite(collection, id);
    return collection === 'episodes' || !this.collectionHasMore('bulletinStories') || this.completeBulletins.has(id);
  }

  /** Hydrate a complete workspace collection for screens whose totals must cover full history. */
  async loadAllCollection(collection: CollectionName, onPage?: (loadedPages: number) => void): Promise<void> {
    const active = this.collectionHydrations.get(collection);
    if (active) return active;
    const task = async () => {
      let loadedPages = 0;
      while (this.isReady() && this.collectionHasMore(collection)) {
        const loaded = await this.loadMoreCollection(collection);
        if (!loaded) break;
        loadedPages += 1;
        onPage?.(loadedPages);
      }
      if (this.collectionHasMore(collection)) throw new Error('لم يكتمل تحميل المجموعة. أعد المحاولة عند استقرار الاتصال.');
    };
    const pending = task();
    this.collectionHydrations.set(collection, pending);
    try { await pending; } finally { if (this.collectionHydrations.get(collection) === pending) this.collectionHydrations.delete(collection); }
  }

  async loadMoreCollection(collection: CollectionName): Promise<boolean> {
    const window = this.collectionWindows.get(collection);
    if (!window?.hasMore || window.cursor === null || !this.userId) return false;
    const lifecycle = this.lifecycle;
    const userId = this.userId;
    const signal = this.lifecycleController?.signal;
    const params = new URLSearchParams({ cursor: window.cursor, limit: '100' });
    const result = await this.request<{ success: boolean } & CollectionPageResponse>(
      `/api/v1/data/collections/${encodeURIComponent(collection)}?${params}`,
      { signal }
    );
    if (!this.isCurrent(lifecycle, userId)) return false;
    const changed = this.mergeCollectionRows(result.rows);
    this.collectionWindows.set(collection, { cursor: result.cursor, hasMore: result.hasMore });
    if (changed.length) this.emit({ type: 'data-changed', collections: changed, remote: true });
    return result.rows.length > 0;
  }

  /** Load referenced rows independently of the visible list window (e.g. open rundown/media links). */
  async loadReferences(collection: CollectionName, ids: string[]): Promise<EntityRow[]> {
    const unique = [...new Set(ids)].filter(id => typeof id === 'string' && id.length > 0);
    if (!unique.length || !this.userId) return [];
    const lifecycle = this.lifecycle;
    const userId = this.userId;
    const rows: EntityRow[] = [];
    for (let offset = 0; offset < unique.length; offset += 200) {
      const result = await this.request<{ success: boolean; rows: EntityRow[] }>(
        '/api/v1/data/references',
        { method: 'POST', json: { collection, ids: unique.slice(offset, offset + 200) }, signal: this.lifecycleController?.signal },
      );
      if (!this.isCurrent(lifecycle, userId)) return [];
      rows.push(...result.rows);
      const changed = this.mergeCollectionRows(result.rows);
      if (changed.length) this.emit({ type: 'data-changed', collections: changed, remote: true });
    }
    return rows;
  }
  /** Load authorized catalog matches without replacing the source screen's search cursor. */
  async prefetchLauncherCatalog(query: string, signal: AbortSignal) {
    const userId = this.userId;
    if (!userId) return;
    const dbId = this.workspaceDatabase(userId);
    const lifecycle = this.lifecycle;
    const text = query.trim();
    if (!dbId || signal.aborted || !this.connectivity.isOnline() ||
        text.length < 2 || text.length > TASK_LAUNCHER_QUERY_LENGTH) return;
    const access = this.accessRevision;
    const result = await this.request<{
      success: boolean;
      scope?: SyncScope;
      query?: string;
      sources?: { collection: typeof LAUNCHER_CATALOG_SOURCES[number]; rows: EntityRow[]; hasMore: boolean }[];
    }>('/api/v1/data/launcher-catalog-search', {
      method: 'POST', json: { scope: { userId, dbId }, query: text }, signal, cache: 'no-store',
    });
    if (!result?.success || signal.aborted || !this.isCurrent(lifecycle, userId) || !this.connectivity.isOnline() ||
        this.workspaceDatabase(userId) !== dbId || result.scope?.userId !== userId || result.scope.dbId !== dbId ||
        access !== this.accessRevision || result.query !== text || !Array.isArray(result.sources)) return;
    const valid = result.sources.filter(source => source && LAUNCHER_CATALOG_SOURCES.includes(source.collection) &&
      Array.isArray(source.rows) && source.rows.length <= 100 &&
      source.rows.every(row => row && row.c === source.collection && ENTITY_ID_PATTERN.test(row.id)));
    this.mergeSearchRows(valid.flatMap(source => source.rows));
    return valid.map(({ collection, hasMore }) => ({ collection, hasMore: hasMore !== false }));
  }

  /** Search beyond the loaded list without adding results or their text to persisted caches. */
  async searchLauncherSource(
    source: ExtendedLauncherSource, query: string, signal: AbortSignal,
  ): Promise<ExtendedLauncherResults | null> {
    const userId = this.userId;
    if (!userId || signal.aborted || !this.connectivity.isOnline()) return null;
    const dbId = this.workspaceDatabase(userId);
    if (!dbId) return null;
    const lifecycle = this.lifecycle;
    const access = this.accessRevision;
    const result = await this.request<{
      success: boolean; scope?: SyncScope; source?: string; query?: string;
    } & Partial<ExtendedLauncherResults>>('/api/v1/data/launcher-source-search', {
      method: 'POST', json: { scope: { userId, dbId }, source, query }, signal, cache: 'no-store',
    });
    if (!result?.success || signal.aborted || !this.isCurrent(lifecycle, userId) || !this.connectivity.isOnline() ||
        access !== this.accessRevision || this.workspaceDatabase(userId) !== dbId ||
        result.scope?.userId !== userId || result.scope.dbId !== dbId || result.source !== source || result.query !== query ||
        typeof result.incomplete !== 'boolean' || !Array.isArray(result.hits) || result.hits.length > EXTENDED_LAUNCHER_RESULT_LIMIT ||
        !result.hits.every(hit => hit && ENTITY_ID_PATTERN.test(hit.id) && typeof hit.title === 'string' && hit.title.trim())) return null;
    return { hits: result.hits, incomplete: result.incomplete };
  }

  /** Typed launcher results are ephemeral, with no insertion into generic task caches. */
  async searchTasksForLauncher(userId: string, query: string, signal: AbortSignal): Promise<TaskLauncherHit[]> {
    const dbId = this.workspaceDatabase(userId);
    if (!dbId || !this.connectivity.isOnline() || signal.aborted || query.length < 2 ||
        query.length > TASK_LAUNCHER_QUERY_LENGTH || query !== query.trim()) return [];
    const lifecycle = this.lifecycle;
    const result = await this.request<{ success: boolean; scope?: SyncScope; query?: string; hits?: TaskLauncherHit[] }>(
      '/api/v1/data/task-launcher-search', { method: 'POST', json: { scope: { userId, dbId }, query }, signal, cache: 'no-store' },
    );
    if (!result?.success || signal.aborted || !this.isCurrent(lifecycle, userId) || !this.connectivity.isOnline() ||
        this.workspaceDatabase(userId) !== dbId || result.scope?.userId !== userId || result.scope.dbId !== dbId ||
        result.query !== query || !Array.isArray(result.hits) || result.hits.length > TASK_LAUNCHER_LIMIT) return [];
    return result.hits.filter(hit => hit && typeof hit.id === 'string' && ENTITY_ID_PATTERN.test(hit.id) &&
      typeof hit.title === 'string' && !!hit.title.trim() && typeof hit.status === 'string' && typeof hit.assignee === 'string')
      .map(({ id, title, status, assignee }) => ({ id, title, status, assignee }));
  }

  /** Background rechecks only need labels. Opening a tab still requires its own authorized read. */
  async readWorkspaceTitles(userId: string, refs: readonly WorkspaceRecord[], signal: AbortSignal) {
    const dbId = this.workspaceDatabase(userId);
    const entry = this.workspaceEntryScope(userId);
    const access = this.accessRevision;
    const names = new Map<string, string>();
    const current = () => !signal.aborted && this.connectivity.isOnline() &&
      this.workspaceEntryScope(userId) === entry && this.accessRevision === access;
    if (!dbId || !entry || !current() || refs.length > MAX_WORKSPACE_RECORDS) return names;
    const groups = new Map<WorkspaceRecord['kind'], Set<string>>();
    for (const ref of refs) {
      if (!isWorkspaceRecord(ref)) continue;
      const ids = groups.get(ref.kind) ?? new Set<string>();
      ids.add(ref.id);
      groups.set(ref.kind, ids);
    }
    await Promise.all([...groups].map(async ([kind, ids]) => {
      const collection = workspaceRecordKinds[kind].collection;
      // Keep verified groups available when another collection times out.
      type Titles = { success: boolean; scope?: SyncScope; titles?: {id: string; title: string}[] };
      const result = await withRequestDeadline(6_000, groupSignal =>
        this.request<Titles>('/api/v1/data/references', {
          method: 'POST', signal: groupSignal, cache: 'no-store',
          json: { collection, ids: [...ids], scope: {userId, dbId}, projection: 'workspace-titles' },
        }), signal).catch(() => null);
      if (!current() || !result?.success || result.scope?.userId !== userId || result.scope.dbId !== dbId ||
          !Array.isArray(result.titles) || result.titles.length > ids.size) return;
      const valid = new Map<string, string>();
      for (const row of result.titles) {
        if (!row || !ids.has(row.id) || valid.has(row.id) || typeof row.title !== 'string' || !row.title.trim()) return;
        valid.set(row.id, row.title);
      }
      for (const [id, title] of valid) {
        if (this.allowsLocalRecord(collection, id)) names.set(workspaceRecordKey({ kind, id }), title);
      }
    }));
    return current() ? names : new Map<string, string>();
  }

  /** Workspace tabs resolve an exact reference in the current account and database. Only activation hydrates it. */
  async readWorkspaceRecord(
    userId: string, ref: WorkspaceRecord, signal: AbortSignal, hydrate = false,
  ): Promise<string | null> {
    const dbId = this.workspaceDatabase(userId);
    const entry = this.workspaceEntryScope(userId);
    const access = this.accessRevision;
    const { kind, id } = ref;
    if (!dbId || !entry || signal.aborted || !ENTITY_ID_PATTERN.test(id) || !this.connectivity.isOnline()) return null;
    const collection = workspaceRecordKinds[kind].collection;
    const result = await this.request<{ success: boolean; rows: EntityRow[]; scope?: SyncScope }>('/api/v1/data/references', {
      method: 'POST', json: { collection, ids: [id], scope: { userId, dbId } }, signal, cache: 'no-store',
    });
    if (signal.aborted || this.workspaceEntryScope(userId) !== entry || access !== this.accessRevision ||
        !this.connectivity.isOnline() || !result?.success || result.scope?.userId !== userId || result.scope.dbId !== dbId ||
        !Array.isArray(result.rows) || result.rows.length !== 1) return null;
    const [row] = result.rows;
    const title = kind === 'program' ? row.d?.name : row.d?.title;
    if (row.c !== collection || row.id !== id || row.deleted || row.d?.id !== id || row.d.deletedAt ||
        typeof title !== 'string' || !title.trim() || !this.allowsLocalRecord(collection, id, row.d)) return null;
    if (hydrate && !this.hasPendingWrite(collection, id)) {
      const touched = this.mergeCollectionRows([row]);
      if (touched.length) this.emit({ type: 'data-changed', collections: touched, remote: true });
    }
    return title;
  }

  /** Read the exact task under the current authorized session, without hydrating or retaining it in the list cache. */
  async readTaskNotificationReference(userId: string, id: string, signal: AbortSignal): Promise<EditorialTask | null> {
    return (await this.readScopedTaskReference(userId, id, signal))?.d ?? null;
  }

  private async readScopedTaskReference(userId: string, id: string, signal: AbortSignal): Promise<EntityRow | null> {
    const dbId = this.workspaceDatabase(userId);
    if (!dbId || signal.aborted || !ENTITY_ID_PATTERN.test(id)) return null;
    const lifecycle = this.lifecycle;
    const result = await this.request<{ success: boolean; rows: EntityRow[]; scope?: SyncScope }>('/api/v1/data/references', {
      method: 'POST', json: { collection: 'tasks', ids: [id], scope: { userId, dbId } }, signal, cache: 'no-store',
    });
    if (signal.aborted || !this.isCurrent(lifecycle, userId) || this.workspaceDatabase(userId) !== dbId ||
        result?.scope?.userId !== userId || result.scope.dbId !== dbId) return null;
    const row = result.success && Array.isArray(result.rows) && result.rows.find(entry => entry.c === 'tasks' && entry.id === id && !entry.deleted);
    return row && row.d?.id === id && !row.d.deletedAt ? row : null;
  }

  bulkTaskReviewScope(userId: string): string | null {
    return this.foregroundScope(userId);
  }

  foregroundScope(userId: string): string | null {
    const dbId = this.workspaceDatabase(userId);
    return dbId && this.connectivity.isOnline()
      ? JSON.stringify([userId, dbId, this.lifecycle, this.accessRevision]) : null;
  }

  /** A reviewed action gets one attempt only. A late response cannot confirm it. */
  private sendForegroundOp(op: SyncOp, syncScope: SyncScope, parent?: AbortSignal) {
    return withRequestDeadline(10_000, signal =>
      this.request<{ dbId?: string; results: SyncOpResult[] }>('/api/v1/data/sync', {
        method: 'POST', priority: 'high', json: { ops: [op], syncScope }, signal, cache: 'no-store',
      }), parent);
  }

  /** Live commands require a foreground decision. Never persist or replay them. */
  async sendAirDecision(userId: string, scope: string, reviewed: EntityRow | null,
    decision: { action: 'start' | 'move'; showId: string; segmentId: string } |
      { action: import('../shared/onair').AirControlAction | 'finish'; recoveryReason?: string }) {
    const dbId = this.workspaceDatabase(userId);
    const { action } = decision;
    const id = 'showId' in decision ? decision.showId : reviewed?.id;
    const d = reviewed?.d;
    const segment = 'segmentId' in decision ? decision.segmentId : d?.currentSegmentId;
    if (!dbId || !scope || scope !== this.foregroundScope(userId) || !id || !segment ||
        (reviewed && (reviewed.c !== 'onAir' || reviewed.id !== id)) ||
        (action === 'start' ? d && d.status !== 'ENDED' : d?.status !== 'LIVE') ||
        this.hasPendingWrite('onAir', id) || this.confirmedRow('onAir', id)?.v !== reviewed?.v) {
      throw new Error('تغيّرت حالة الهواء أو الاتصال. راجع الشاشة مجددًا.');
    }
    const finish = action === 'finish';
    const transfer = action !== 'start' && action !== 'move' && !finish;
    const op: SyncOp = { c: 'onAir', id, op: 'upsert', baseV: reviewed?.v, d: {
      id, episodeId: id, status: finish ? 'ENDED' : 'LIVE', currentSegmentId: segment,
      ...(transfer && { controlAction: action }),
      ...('recoveryReason' in decision && { recoveryReason: decision.recoveryReason }),
    } };
    const uncertain = 'لم يصل تأكيد الخادم. حدّث الشاشة وتحقّق من حالة الهواء قبل أي إجراء.';
    const reply = await this.sendForegroundOp(op, { userId, dbId }).catch(() => { throw new Error(uncertain); });
    if (scope !== this.foregroundScope(userId) || reply.dbId !== dbId || reply.results?.length !== 1) throw new Error(uncertain);
    const [result] = reply.results;
    if (result.ok === false) throw new Error(result.message || 'تعذّر تنفيذ الإجراء. حدّث شاشة الهواء.');
    const row = result.row;
    const expectedOwner = !transfer || action === 'recover' || action === 'takeover'
      ? userId : action === 'accept' ? d.controlRequest?.userId : d.operatorId;
    const expectedRequest = action === 'request' ? userId : action === 'move' ? d.controlRequest?.userId : undefined;
    if (row?.c !== 'onAir' || row.id !== id || (reviewed ? row.v !== reviewed.v + 1 : !(row.v > 0)) || row.deleted || row.d?.episodeId !== id ||
        row.d.status !== (finish ? 'ENDED' : 'LIVE') || (action !== 'start' && row.d.startedAt !== d.startedAt) ||
        row.d.currentSegmentId !== segment || row.d.operatorId !== expectedOwner || row.d.controlRequest?.userId !== expectedRequest)
      throw new Error(uncertain);
    const touched = this.mergeCollectionRows([row]);
    if (touched.length) this.emit({ type: 'data-changed', collections: touched, remote: true });
  }

  /** Read without merging so a preview never changes the visible list or accepts cached authority. */
  async readBulkTaskReview(userId: string, id: string, signal: AbortSignal): Promise<ReviewedBulkTask | null> {
    const scope = this.bulkTaskReviewScope(userId);
    if (!scope || signal.aborted || this.hasPendingWrite('tasks', id)) return null;
    const row = await this.readScopedTaskReference(userId, id, signal);
    if (!row || !Number.isSafeInteger(row.v) || row.v < 1 ||
        this.bulkTaskReviewScope(userId) !== scope || this.hasPendingWrite('tasks', id)) return null;
    return { scope, task: row.d, version: row.v, position: row.p, requestId: newOutboxToken() };
  }

  /** Foreground command: exact reviewed version and token; never rebase through the generic outbox. */
  async sendReviewedTaskStatus(
    userId: string, reviewed: ReviewedBulkTask, status: TaskStatus, signal: AbortSignal, retry = false,
  ): Promise<'saved' | 'blocked' | 'unconfirmed'> {
    const id = reviewed.task.id;
    const dbId = this.workspaceDatabase(userId);
    const current = () => !signal.aborted && this.bulkTaskReviewScope(userId) === reviewed.scope;
    if (!dbId || !current() || this.hasPendingWrite('tasks', id)) return 'blocked';
    let sent = false;
    try {
      const fresh = await withRequestDeadline(10_000, read => this.readScopedTaskReference(userId, id, read), signal);
      if (!fresh || !current() || this.hasPendingWrite('tasks', id) ||
          (fresh.v !== reviewed.version && !(retry && fresh.v === reviewed.version + 1 && fresh.d.status === status)))
        return 'blocked';
      const op: SyncOp = {
        c: 'tasks', op: 'upsert', id, baseV: reviewed.version, p: reviewed.position,
        d: { ...reviewed.task, status }, requestId: reviewed.requestId,
      };
      sent = true;
      const reply = await this.sendForegroundOp(op, { userId, dbId }, signal);
      if (!current() || reply.dbId !== dbId || !Array.isArray(reply.results) || reply.results.length !== 1) return 'unconfirmed';
      const [result] = reply.results;
      if (!result.ok) return 'blocked';
      const row = result.row;
      if (row.c !== 'tasks' || row.id !== id || row.v !== reviewed.version + 1 || row.deleted ||
          row.d?.id !== id || row.d.deletedAt || row.d.status !== status) return 'unconfirmed';
      const touched = this.mergeCollectionRows([row]);
      if (touched.length) this.emit({ type: 'data-changed', collections: touched, remote: true });
      return 'saved';
    } catch {
      // If the wire failed after commit, only the canonical receipt replay can confirm.
      return sent ? 'unconfirmed' : 'blocked';
    }
  }

  /** Only the successfully selected, just reauthorized task may hydrate the details route. */
  async openTypedLauncherTask(userId: string, hit: TaskLauncherHit, signal: AbortSignal, current: () => boolean, onOpen: () => void): Promise<boolean> {
    const row = await this.readScopedTaskReference(userId, hit.id, signal);
    const fresh = row && taskLauncherHit(row.d);
    const prior = this.meta.get('tasks')?.get(hit.id);
    if (!row || !fresh || signal.aborted || !current() || !sameTaskLauncherHit(fresh, hit) ||
        !this.allowsLocalRecord('tasks', hit.id, row.d) || this.hasPendingWrite('tasks', hit.id) ||
        prior && prior.v > row.v) return false;
    const touched = this.mergeCollectionRows([row]);
    if (!this.meta.get('tasks')?.has(hit.id)) return false;
    onOpen();
    if (touched.length) this.emit({ type: 'data-changed', collections: touched, remote: true });
    return true;
  }

  /** Open an episode linked from a request without paging other episodes or persisting a snapshot. */
  async loadScopedRequestEpisode(userId: string, id: string, signal: AbortSignal): Promise<boolean> {
    const dbId = this.workspaceDatabase(userId);
    if (!dbId || signal.aborted || !ENTITY_ID_PATTERN.test(id) || id === '.' || id === '..' || !this.connectivity.isOnline()) return false;
    const lifecycle = this.lifecycle;
    const revision = this.requestEpisodeRefEpoch;
    const result = await this.request<{ success: boolean; rows: EntityRow[]; scope?: SyncScope }>('/api/v1/data/references', {
      method: 'POST', json: { collection: 'episodes', ids: [id], scope: { userId, dbId } }, signal, cache: 'no-store',
    });
    if (signal.aborted || !this.isCurrent(lifecycle, userId) || this.workspaceDatabase(userId) !== dbId ||
        revision !== this.requestEpisodeRefEpoch || !this.connectivity.isOnline() ||
        !result?.success || result.scope?.userId !== userId || result.scope.dbId !== dbId ||
        !Array.isArray(result.rows) || result.rows.length !== 1) return false;
    const [row] = result.rows;
    if (row.c !== 'episodes' || row.id !== id || row.deleted || row.d?.id !== id || row.d.deletedAt ||
        !this.allowsLocalRecord('episodes', id, row.d) || this.hasPendingWrite('episodes', id)) return false;
    const existing = this.meta.get('episodes')?.get(id);
    if (existing && existing.v > row.v) return false;
    if (this.requestEpisodePin && this.requestEpisodePin !== id) this.invalidateRequestEpisodeReference();
    const touched = this.mergeCollectionRows([row]);
    if (!existing) this.requestEpisodePin = id;
    if (touched.length) this.emit({ type: 'data-changed', collections: touched, remote: true });
    return this.meta.get('episodes')?.get(id)?.json === JSON.stringify(row.d);
  }

  private invalidateRequestEpisodeReference() {
    this.requestEpisodeRefEpoch++;
    const id = this.requestEpisodePin;
    this.requestEpisodePin = null;
    if (!id) return;
    // Do not erase any explicitly queued user edit; remove its visible projection instead.
    if (this.hasPendingWrite('episodes', id)) {
      this.data.set('episodes', (this.data.get('episodes') || []).filter((item: { id: string }) => item.id !== id));
    } else this.removeLocal('episodes', id);
    this.emit({ type: 'data-changed', collections: ['episodes'], remote: true });
  }

  /** Load the complete bounded child context for an opened rundown without paging other bulletins. */
  async loadCollectionContext(collection: 'episodes' | 'bulletins', id: string): Promise<EntityRow[]> {
    if (!id || !this.userId) return [];
    const lifecycle = this.lifecycle;
    const userId = this.userId;
    const snapshot = this.collectionWindows;
    const result = await this.request<{ success: boolean; parent: EntityRow; rows: EntityRow[] }>(
      '/api/v1/data/context',
      { method: 'POST', json: { collection, id }, signal: this.lifecycleController?.signal },
    );
    if (!this.isCurrent(lifecycle, userId) || snapshot !== this.collectionWindows) return [];
    const rows = [result.parent, ...result.rows];
    const changed = this.mergeCollectionRows(rows);
    if (collection === 'bulletins' && !this.completeBulletins.has(id)) {
      this.completeBulletins.add(id);
      if (!changed.includes('bulletinStories')) changed.push('bulletinStories');
    }
    if (changed.length) this.emit({ type: 'data-changed', collections: changed, remote: true });
    const mediaIds = new Set<string>();
    for (const row of rows) {
      const data = row.d;
      if (Array.isArray(data?.mediaIds)) data.mediaIds.forEach((mediaId: unknown) => typeof mediaId === 'string' && mediaIds.add(mediaId));
      if (Array.isArray(data?.sourceMediaIds)) data.sourceMediaIds.forEach((mediaId: unknown) => typeof mediaId === 'string' && mediaIds.add(mediaId));
      if (data?.resultMediaId) mediaIds.add(data.resultMediaId);
      if (data?.clipMediaId) mediaIds.add(data.clipMediaId);
      if (Array.isArray(data?.videos)) for (const video of data.videos) if (video?.kind === 'library' && video.mediaId) mediaIds.add(video.mediaId);
      if (Array.isArray(data?.rundown)) for (const segment of data.rundown) if (Array.isArray(segment?.mediaIds)) segment.mediaIds.forEach((mediaId: unknown) => typeof mediaId === 'string' && mediaIds.add(mediaId));
    }
    if (mediaIds.size) await this.loadReferences('media', [...mediaIds]);
    return this.isCurrent(lifecycle, userId) ? rows : [];
  }
  /** Full-history search is requested only when the user searches; the server filters rows first. */
  async searchCollection(collection: CollectionName, query: string, signal?: AbortSignal): Promise<EntityRow[]> {
    const text = query.trim();
    if (!text) return [];
    const lifecycle = this.lifecycle;
    const userId = this.userId;
    if (!userId) return [];
    const generation = (this.searchGenerations.get(collection) || 0) + 1;
    this.searchGenerations.set(collection, generation);
    this.collectionSearchWindows.set(collection, { query: text, cursor: null, hasMore: false, rows: [] });
    const params = new URLSearchParams({ limit: '100', query: text });
    const result = await this.request<{ success: boolean } & CollectionPageResponse>(
      `/api/v1/data/collections/${encodeURIComponent(collection)}?${params}`,
      { signal }
    );
    if (!this.isCurrent(lifecycle, userId) || this.searchGenerations.get(collection) !== generation) return [];
    this.collectionSearchWindows.set(collection, { query: text, cursor: result.cursor, hasMore: result.hasMore, rows: result.rows });
    this.mergeSearchRows(result.rows);
    return result.rows;
  }

  collectionSearchHasMore(collection: CollectionName, query: string): boolean {
    const window = this.collectionSearchWindows.get(collection);
    return window?.query === query.trim() && window.hasMore;
  }

  async loadMoreSearchCollection(collection: CollectionName, query: string): Promise<boolean> {
    const text = query.trim();
    const window = this.collectionSearchWindows.get(collection);
    if (!window?.hasMore || window.query !== text || window.cursor === null || !this.userId) return false;
    const lifecycle = this.lifecycle;
    const userId = this.userId;
    const generation = this.searchGenerations.get(collection);
    const params = new URLSearchParams({ cursor: window.cursor, limit: '100', query: text });
    const result = await this.request<{ success: boolean } & CollectionPageResponse>(
      `/api/v1/data/collections/${encodeURIComponent(collection)}?${params}`,
      { signal: this.lifecycleController?.signal }
    );
    if (!this.isCurrent(lifecycle, userId) || this.searchGenerations.get(collection) !== generation) return false;
    this.collectionSearchWindows.set(collection, { query: text, cursor: result.cursor, hasMore: result.hasMore, rows: result.rows });
    this.mergeSearchRows(result.rows);
    return result.rows.length > 0;
  }

  mergeSearchRows(rows: EntityRow[]) {
    const touched = this.mergeCollectionRows(rows);
    if (touched.length) this.emit({ type: 'data-changed', collections: touched, remote: true });
  }

  private mergeCollectionRows(rows: EntityRow[]): CollectionName[] {
    const changed = new Set<CollectionName>();
    const batch: RemoteBatch | undefined = rows.length >= REMOTE_BATCH_MIN ? new Map() : undefined;
    for (const row of rows) {
      const key = keyOf(row.c, row.id);
      if (this.dirty.has(key) || this.inFlight.has(key)) continue;
      const json = JSON.stringify(row.d);
      const prior = this.meta.get(row.c)?.get(row.id);
      if (prior && prior.v > row.v) continue;
      // Keep referenced reads quiet when the server returns the same canonical row again.
      if (prior && prior.v === row.v && prior.p === row.p && prior.json === json) continue;
      const before = prior && { v: prior.v, p: prior.p, json: prior.json };
      this.replaceLocal(row.c, row, true, batch);
      const after = this.meta.get(row.c)?.get(row.id);
      if (after && (!before || before.v !== after.v || before.p !== after.p || before.json !== after.json)) changed.add(row.c);
    }
    return [...changed];
  }

  private allowsLocalRecord(collection: CollectionName, id?: string, data?: unknown): boolean {
    if (!this.modules) return true;
    const module = moduleForRecord(collection, id, data, showId => !!showId &&
      (this.meta.get('episodes')?.has(showId) === true || this.meta.get('bulletins')?.has(showId) !== true));
    return !module || this.modules[module];
  }

  // --- Lifecycle -------------------------------------------------------------

  private starting: Promise<void> | null = null;
  private pendingStorage: PendingStorage | null = null;
  private pendingStorageFailed = false;

  /** Idempotent per user (React StrictMode mounts effects twice in development). */
  start(userId: string): Promise<void> {
    if (this.starting && this.userId === userId) return this.starting;
    if (this.userId && this.userId !== userId) this.stop();
    const lifecycle = ++this.lifecycle;
    this.lifecycleController?.abort();
    this.lifecycleController = new AbortController();
    this.userId = userId;
    this.starting = (async () => {
      this.watchConnectivity();
      // The first full snapshot can be much larger than a live update on a mobile connection.
      await this.bootstrap(lifecycle, userId, true);
      if (!this.isCurrent(lifecycle, userId)) return;
      this.connectRealtime();
    })().catch((err) => {
      if (!this.isCurrent(lifecycle, userId)) return;
      this.starting = null;
      throw err;
    });
    return this.starting;
  }

  private isCurrent(lifecycle: number, userId: string | null): boolean {
    return lifecycle === this.lifecycle && userId !== null && this.userId === userId;
  }

  stop() {
    for (const key of [...this.waiters.keys()]) this.settleWaiters(key, { ok: false, pending: true, message: 'انتهت الجلسة قبل تأكيد الحفظ' });
    this.lifecycle++;
    this.lifecycleController?.abort();
    this.lifecycleController = null;
    this.eventSource?.close();
    this.eventSource = null;
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.clearRetry();
    this.failures = 0;
    this.lastFailure = null;
    this.unsubscribeConnectivity?.();
    this.unsubscribeConnectivity = null;
    this.syncing = null;
    this.pulling = false;
    this.pullAgain = false;
    this.pendingStreamRevision = 0;
    this.requestEpisodePin = null;
    this.requestEpisodeRefEpoch++;
    this.data.clear();
    this.meta.clear();
    this.collectionWindows.clear();
    this.completeBulletins.clear();
    this.collectionHydrations.clear();
    this.collectionSearchWindows.clear();
    this.searchGenerations.clear();
    this.dirty.clear();
    this.inFlight.clear();
    this.journal.clear();
    this.journalDbId = null;
    this.journalRev = 0;
    this.ready = false;
    this.userId = null;
    this.starting = null;
    this.pendingStorage = null;
    this.dbId = null;
    this.dbSwitched = false;
    this.pendingStorageFailed = false;
    this.rev = 0;
    this.announcedRev = 0;
    this.lastReceivedAt = undefined;
    this.lastSentAt = undefined;
    this.accessRevision = undefined;
    this.modules = undefined;
    this.workLogReportDelegated = undefined;
  }

  // A stalled delta or replacement snapshot must not hold the single pull slot
  // through reconnects. Only abort this read, never the account's writes or stream.
  private readRevision<T>(url: string, initial = false): Promise<T> {
    return withRequestDeadline(initial ? 90_000 : 30_000,
      (signal, onDownloadProgress) => this.request<T>(url, { signal, cache: 'no-store', onDownloadProgress }),
      this.lifecycleController!.signal, initial ? 300_000 : undefined);
  }

  private async bootstrap(lifecycle: number, userId: string, initial = false) {
    if (!this.isCurrent(lifecycle, userId)) return;
    const res = await this.readRevision<{ rev: number; dbId?: string; access?: string; modules?: ModuleAvailability; workLogReportDelegated?: boolean; collections: Partial<Record<CollectionName, EntityRow[]>>; windows?: Partial<Record<CollectionName, CollectionWindow>> }>('/api/v1/data', initial);
    if (!this.isCurrent(lifecycle, userId)) return;
    const scope = res.dbId ? { userId, dbId: res.dbId, memoryOnly: sharedTerminalEnabled() } : null;
    if (sharedTerminalEnabled()) selectTerminalAccount(userId, res.dbId ?? null);
    if (this.journalDbId !== (scope?.dbId ?? null)) this.loadJournal(scope?.dbId ?? null);
    const nextScopeKey = scope && syncScopeKey(scope);
    const storageChanged = typeof window !== 'undefined' &&
      nextScopeKey !== (this.pendingStorage && syncScopeKey(this.pendingStorage.scope));
    if (storageChanged) {
      this.ready = false;
      for (const key of [...this.waiters.keys()]) this.settleWaiters(key, { ok: false, pending: true, message: SCOPE_WARNING });
      this.dirty.clear();
      this.inFlight.clear();
      this.pendingStorage = scope && {
        scope, saved: new Map(), acknowledgements: new Map(), deferredWaiters: new Map(), writes: Promise.resolve(), backlog: 0,
      };
      this.pendingStorageFailed = false;
    }
    this.checkDb(res.dbId);
    this.dbSwitched = false;
    this.accessRevision = res.access;
    this.modules = res.modules;
    this.workLogReportDelegated = typeof res.workLogReportDelegated === 'boolean' ? res.workLogReportDelegated : undefined;
    this.collectionWindows = new Map(Object.entries(res.windows || {}) as [CollectionName, CollectionWindow][]);
    this.completeBulletins.clear();
    // Unsent local edits survive a full reload: they are laid back over the server copy.
    const pendingKeys = [...new Set([...this.dirty.keys(), ...this.inFlight.keys()])];
    const pending = pendingKeys
      .map((k) => {
        const [c, id] = k.split('\u0000') as [CollectionName, string];
        const m = this.meta.get(c)?.get(id);
        if (!this.allowsLocalRecord(c, id, m && JSON.parse(m.json))) {
          this.dirty.delete(k);
          this.settleWaiters(k, { ok: false, message: MODULE_UNAVAILABLE });
          return null;
        }
        return m ? { c, id, m } : null;
      })
      .filter(Boolean) as { c: CollectionName; id: string; m: RowMeta }[];
    const journalSize = this.journal.size;
    for (const [key, entry] of this.journal) {
      if (!this.allowsLocalRecord(entry.c, entry.id, entry.d)) this.journal.delete(key);
    }
    this.data.clear();
    this.meta.clear();
    for (const name of COLLECTION_NAMES) {
      const rows = res.collections[name] || [];
      const metaMap = new Map<string, RowMeta>();
      rows.forEach((r) => metaMap.set(r.id, { v: r.v, p: r.p, json: JSON.stringify(r.d) }));
      this.meta.set(name, metaMap);
      if (COLLECTIONS[name].kind === 'singleton') {
        this.data.set(name, rows[0]?.d ?? null);
      } else {
        this.data.set(name, rows.map((r) => r.d));
      }
    }
    this.rev = res.rev;
    this.lastReceivedAt = Date.now();
    this.announcedRev = res.rev;
    for (const { c, id, m } of pending) {
      if (!this.meta.has(c)) continue;
      this.replaceLocal(c, { c, id, v: m.v, p: m.p, d: JSON.parse(m.json) });
    }
    if (storageChanged && this.pendingStorage) {
      const storage = this.pendingStorage;
      try {
        const entries = await migrateLegacyOutbox(storage.scope);
        if (!this.isCurrent(lifecycle, userId) || storage !== this.pendingStorage) return;
        this.replayOutbox(storage, entries);
      } catch {
        if (!this.isCurrent(lifecycle, userId) || storage !== this.pendingStorage) return;
        this.reportStorageFailure();
      }
    }
    this.ready = true;
    this.recoverRecentWrites(res.rev, res.dbId ?? null);
    if (this.journal.size !== journalSize) this.persistJournal();
    if (this.pendingCount() || pendingKeys.length || this.pendingStorage?.saved.size) this.persistPending();
    if (this.dirty.size) this.scheduleFlush(0);
    this.emitStatus();
  }

  private watchConnectivity() {
    if (this.unsubscribeConnectivity) return;
    this.unsubscribeConnectivity = this.connectivity.subscribe((online) => this.onConnectivityChange(online));
  }

  /** Browser went offline: stop trying (bar a rare probe). Back online: resume at once. */
  private onConnectivityChange(online: boolean) {
    if (!this.userId) return;
    if (!online) {
      // The stream would otherwise reconnect every few seconds into the void.
      this.eventSource?.close();
      this.eventSource = null;
      // A fresh exact reference can succeed even while background sync is already
      // marked unavailable. Never retain that one-off record across browser offline.
      if (!this.online) this.invalidateRequestEpisodeReference();
      this.setOnline(false);
      void this.settleAllWaitersQueued();
      if (this.dirty.size > 0 || this.inFlight.size > 0) this.scheduleRetry();
      this.emitStatus();
      return;
    }
    // A fresh connection: start the backoff over, with a little jitter so a whole newsroom
    // coming back at once does not hit the server in the same millisecond.
    this.failures = 0;
    this.clearRetry();
    if (this.realtime && !this.eventSource) this.openStream();
    if (this.dirty.size > 0 || this.pendingStorage) this.scheduleFlush(Math.round(this.random() * RETRY_BASE_MS));
    void this.pull();
    this.emitStatus();
  }

  private connectRealtime() {
    if (!this.realtime) return;
    if (this.connectivity.isOnline()) this.openStream();
    // Safety net for proxies that buffer SSE.
    this.pollTimer = setInterval(() => void this.pull(), POLL_FALLBACK_MS);
  }

  private openStream() {
    // Connectivity can resume while the first snapshot is still loading.
    // Only connectRealtime should open the initial stream in that case.
    if (!this.ready || this.eventSource) return;
    if (typeof EventSource !== 'undefined' && this.userId) {
      const lifecycle = this.lifecycle;
      const userId = this.userId;
      const stream = new EventSource('/api/v1/data/stream', { withCredentials: true });
      this.eventSource = stream;
      const current = () => this.eventSource === stream && this.isCurrent(lifecycle, userId);
      stream.addEventListener('rev', (e) => {
        if (!current()) return;
        const remoteRev = Number((e as MessageEvent).data);
        if (Number.isSafeInteger(remoteRev)) this.announcedRev = Math.max(this.announcedRev, remoteRev);
        // A slow changes response may already cover a whole burst of announcements.
        // A rewind or explicit recheck must still trigger an unconditional pull.
        if (this.pulling && Number.isSafeInteger(remoteRev) && remoteRev > this.rev) {
          this.pendingStreamRevision = Math.max(this.pendingStreamRevision, remoteRev);
          return;
        }
        if (Number.isFinite(remoteRev) && remoteRev !== this.rev) void this.pull();
      });
      stream.addEventListener('session-ended', () => {
        if (!current()) return;
        stream.close();
        this.eventSource = null;
        void this.pull();
      });
      stream.onopen = () => {
        if (!current()) return;
        this.setOnline(true);
        void this.pull();
      };
      stream.onerror = () => {
        if (!current()) return;
        this.setOnline(false);
        if (this.connectivity.isOnline() && !this.pulling) void this.pull();
      };
    }
  }

  private setOnline(online: boolean) {
    if (this.online === online || (online && this.lastFailure === 'auth')) return;
    this.online = online;
    if (!online) this.invalidateRequestEpisodeReference();
    this.emitStatus();
    if (!online || this.dirty.size === 0) return;
    if (this.retryTimer && this.lastFailure === 'network') {
      // The server answered another request: the network is back, so retry soon. The failure
      // count is kept, so if this attempt fails too the next wait is still longer.
      this.clearRetry();
      this.scheduleFlush(Math.round(this.random() * RETRY_BASE_MS));
    } else if (!this.retryTimer) this.scheduleFlush(0);
  }

  // --- Synchronous access (used by ApiService) ------------------------------

  confirmedRow(collection: CollectionName, id: string): EntityRow | null {
    const meta = this.meta.get(collection)?.get(id);
    if (!meta?.v || this.hasPendingWrite(collection, id)) return null;
    return { c: collection, id, v: meta.v, p: meta.p, d: JSON.parse(meta.json) };
  }

  /** Queues an edit against the confirmed revision opened by the form. */
  queueVersionedRow(row: EntityRow, upcomingAirStartedAt?: string) {
    const { c, id, v, d } = row;
    if (!this.ready) throw new Error('البيانات لم تُحمّل بعد من الخادم');
    const current = this.meta.get(c)?.get(id);
    if (!current || !Number.isSafeInteger(v) || v < 1) throw new Error('تعذر تحديد النسخة التي بُني عليها التعديل');
    if (this.hasPendingWrite(c, id)) throw new Error('انتظر تأكيد الحفظ السابق لهذه القصة');
    if (!this.allowsLocalRecord(c, id, d)) throw new Error(MODULE_UNAVAILABLE);
    this.replaceLocal(c, { ...row, p: current.p });
    this.markDirty(c, id, 'upsert', undefined, upcomingAirStartedAt);
    this.afterLocalChange(c);
  }

  /** Zero-copy read snapshot; callers MUST NOT mutate the returned collection in place. */
  getSnapshot<T>(storageKey: string, fallback: T): T {
    const c = collectionForStorageKey(storageKey);
    if (!c) return fallback;
    const module = moduleForCollection(c);
    if (module && c !== 'media' && this.modules?.[module] === false) {
      return COLLECTIONS[c].kind === 'list' ? (EMPTY_LIST as unknown as T) : fallback;
    }
    const value = this.data.get(c);
    if (value === undefined || value === null) {
      return COLLECTIONS[c].kind === 'list' ? (EMPTY_LIST as unknown as T) : fallback;
    }
    if (Array.isArray(value)) this.mutableRemoteLists.delete(value);
    return value as T;
  }

  /** Deep copy, so callers may mutate freely before calling set(). */
  get<T>(storageKey: string, fallback: T): T {
    const c = collectionForStorageKey(storageKey);
    if (!c) return fallback;
    const module = moduleForCollection(c);
    if (module && c !== 'media' && this.modules?.[module] === false) return COLLECTIONS[c].kind === 'list' ? [] as unknown as T : fallback;
    const value = this.data.get(c);
    if (value === undefined || value === null) {
      return COLLECTIONS[c].kind === 'list' ? ([] as unknown as T) : fallback;
    }
    return clone(value) as T;
  }

  set<T>(storageKey: string, value: T) {
    const c = collectionForStorageKey(storageKey);
    if (!c) throw new Error(`Unknown collection key ${storageKey}`);
    if (!this.ready) throw new Error('البيانات لم تُحمّل بعد من الخادم');
    const module = moduleForCollection(c);
    if (module && this.modules?.[module] === false) throw new Error(MODULE_UNAVAILABLE);
    const metaMap = this.meta.get(c)!;

    if (COLLECTIONS[c].kind === 'singleton') {
      const json = JSON.stringify(value);
      const m = metaMap.get(SINGLETON_ID);
      if (m?.json === json) return;
      metaMap.set(SINGLETON_ID, { v: m?.v ?? 0, p: 0, json });
      this.data.set(c, clone(value));
      this.markDirty(c, SINGLETON_ID, 'upsert');
      this.afterLocalChange(c);
      return;
    }

    const next = (Array.isArray(value) ? value : []).filter((it: any) => it && typeof it.id === 'string');
    const seen = new Set<string>();
    let lastP: number | undefined;
    next.forEach((item: any, idx: number) => {
      seen.add(item.id);
      const json = JSON.stringify(item);
      const m = metaMap.get(item.id);
      if (m) {
        lastP = m.p;
        if (m.json !== json) {
          metaMap.set(item.id, { ...m, json });
          this.markDirty(c, item.id, 'upsert');
        }
        return;
      }
      // New row: place it between its neighbours so everyone sees the same order.
      const following = next.slice(idx + 1).find((n: any) => metaMap.has(n.id));
      const nextP = following ? metaMap.get(following.id)!.p : undefined;
      let p: number;
      if (lastP === undefined) p = nextP === undefined ? 0 : nextP - 1;
      else p = nextP === undefined ? lastP + 1 : (lastP + nextP) / 2;
      lastP = p;
      metaMap.set(item.id, { v: 0, p, json });
      this.markDirty(c, item.id, 'upsert');
    });

    // Safety net: callers often read a list without soft-deleted rows and write it back.
    // Such rows must survive (trash / restore), so a missing soft-deleted row is kept, not deleted.
    const previous: any[] = this.data.get(c) || [];
    const keptSoftDeleted = previous.filter((it) => it && it.deletedAt && !seen.has(it.id));
    keptSoftDeleted.forEach((it) => seen.add(it.id));
    if (keptSoftDeleted.length) next.push(...keptSoftDeleted);

    for (const id of [...metaMap.keys()]) {
      if (seen.has(id)) continue;
      const known = metaMap.get(id);
      metaMap.delete(id);
      // Logs are append-only on the server; trimming them locally is purely cosmetic.
      if (!APPEND_ONLY_COLLECTIONS.has(c)) {
        this.markDirty(c, id, 'delete', known && known.v > 0 ? known.v : undefined);
      } else {
        this.dirty.delete(keyOf(c, id));
      }
    }

    this.data.set(c, clone(next));
    this.afterLocalChange(c);
  }

  private afterLocalChange(c: CollectionName) {
    this.persistPending();
    this.emitStatus();
    this.scheduleFlush(30);
    this.emit({ type: 'data-changed', collections: [c], remote: false });
  }

  private markDirty(c: CollectionName, id: string, op: 'upsert' | 'delete', baseV?: number, upcomingAirStartedAt?: string) {
    const key = keyOf(c, id);
    const predecessorToken = this.inFlight.get(key)?.token ?? this.dirty.get(key)?.predecessorToken;
    const guard = op === 'upsert' ? upcomingAirStartedAt ?? this.dirty.get(key)?.upcomingAirStartedAt : undefined;
    this.dirty.set(key, { token: newOutboxToken(), c, id, op, baseV, predecessorToken, upcomingAirStartedAt: guard });
  }

  // --- Push -----------------------------------------------------------------

  /** Short delay before sending (batches quick edits); never preempts a scheduled retry. */
  private scheduleFlush(delay: number) {
    if (this.flushTimer || this.retryTimer) return;
    if (!this.connectivity.isOnline()) {
      this.scheduleRetry(false);
      return;
    }
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      if (!this.connectivity.isOnline()) this.scheduleRetry(false);
      else void this.runOnce();
    }, delay);
  }

  private clearRetry() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryAt = null;
  }

  /** Delay before the next automatic attempt: 1s, 2s, 4s … capped at 60s, with jitter. */
  private retryDelay() {
    const base = this.connectivity.isOnline() ? Math.min(RETRY_BASE_MS * 2 ** Math.max(0, this.failures - 1), RETRY_MAX_MS) : OFFLINE_PROBE_MS;
    // "Equal jitter": somewhere between half and all of the base delay.
    return Math.round(base / 2 + this.random() * (base / 2));
  }

  /** Schedules the single retry timer. `replace` moves an existing one (after a new failure). */
  private scheduleRetry(replace = true) {
    if (this.retryTimer && !replace) return;
    this.clearRetry();
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const delay = this.retryDelay();
    this.retryAt = Date.now() + delay;
    // Runs even when the browser says offline: that is the probe in case navigator.onLine is wrong.
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.retryAt = null;
      void this.runOnce();
    }, delay);
  }

  /** Resolves when the next sync attempt finishes, or after `ms`. */
  private nextAttempt(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.attemptListeners.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.attemptListeners.add(done);
    });
  }

  /**
   * Starts one sync request unless one is already in flight (then returns that one).
   * There is never more than one request at a time; what follows it is decided in `afterAttempt`.
   */
  private runOnce(force = false): Promise<void> {
    if (this.syncing) return this.syncing;
    // A reconnect read may complete behind a partially accepted write. Neither
    // a revision rewind nor a queued timer proves the original session is back.
    if (!force && this.lastFailure === 'auth') return Promise.resolve();
    if (!this.ready || this.dbSwitched || (this.dirty.size === 0 && !this.pendingStorage)) return Promise.resolve();
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.clearRetry();
    let result: AttemptResult = 'idle';
    const lifecycle = this.lifecycle;
    const userId = this.userId;
    const signal = this.lifecycleController?.signal;
    let pending: Promise<void>;
    pending = this.syncOutbox(lifecycle, userId, signal)
      .then((r) => {
        result = r;
      })
      .finally(() => {
        if (this.syncing === pending) this.syncing = null;
        if (this.isCurrent(lifecycle, userId)) {
          this.afterAttempt(result);
          this.attemptListeners.forEach((f) => f());
        }
      });
    this.syncing = pending;
    return pending;
  }

  private afterAttempt(result: AttemptResult) {
    switch (result) {
      case 'ok':
        this.failures = 0;
        this.lastFailure = null;
        if (this.dirty.size > 0 || this.pendingStorage?.backlog) this.scheduleFlush(0);
        break;
      case 'again':
        if (this.dirty.size > 0 || this.pendingStorage?.backlog) this.scheduleFlush(0);
        break;
      case 'network':
      case 'server':
        this.failures++;
        this.lastFailure = result;
        this.scheduleRetry();
        break;
      case 'auth':
        // Changes stay queued until the session returns or the user requests a retry.
        if (this.flushTimer) clearTimeout(this.flushTimer);
        this.flushTimer = null;
        this.clearRetry();
        this.lastFailure = 'auth';
        break;
    }
    this.emitStatus();
  }

  private buildOp(c: CollectionName, id: string, op: 'upsert' | 'delete', explicitBaseV?: number, upcomingAirStartedAt?: string): SyncOp {
    const m = this.meta.get(c)?.get(id);
    if (op === 'delete') {
      const baseV = explicitBaseV ?? this.dirty.get(keyOf(c, id))?.baseV ?? (m && m.v > 0 ? m.v : undefined);
      return { c, op, id, baseV };
    }
    const baseV = m && m.v > 0 ? m.v : undefined;
    return { c, op, id, d: m ? JSON.parse(m.json) : undefined, p: m?.p, baseV,
      ...(upcomingAirStartedAt !== undefined ? { upcomingAirStartedAt } : {}) };
  }

  /**
   * Pushes everything pending and waits until the server has answered (or the timeout passes).
   * Returns false at once when there is no connection: the writes stay queued on this device.
   */
  async settle(timeoutMs = 10_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (this.pendingCount() > 0) {
      if (this.syncing) {
        await this.syncing;
        continue;
      }
      if (this.waitingForConnection()) return false;
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      if (this.flushTimer || this.retryTimer) {
        await this.nextAttempt(remaining);
        continue;
      }
      if (!this.ready || this.dbSwitched || (this.dirty.size === 0 && !this.pendingStorage?.backlog)) break;
      await this.runOnce();
    }
    return this.pendingCount() === 0;
  }

  /**
   * Sends pending rows now. Waits for a request already in flight instead of starting a second
   * one. Without a connection, or while waiting out a retry delay, it does nothing unless
   * `force` is set (an explicit "retry now" from the user).
   */
  async flush(opts: { force?: boolean } = {}): Promise<void> {
    if (this.syncing) {
      await this.syncing;
      if (this.lastFailure === 'auth') return;
    }
    if (!this.ready || this.dbSwitched || (this.dirty.size === 0 && !this.pendingStorage)) return;
    if (!opts.force && (!this.connectivity.isOnline() || this.retryTimer)) return;
    await this.runOnce(opts.force);
  }

  private async syncOutbox(lifecycle: number, userId: string | null, signal?: AbortSignal): Promise<AttemptResult> {
    const storage = this.pendingStorage;
    if (!storage) return this.sendBatch(lifecycle, userId, signal);
    try {
      const result = await withOutboxLock(storage.scope, signal, async () => {
        try {
          // A local save can land while this tab waits for the read. Recheck before pruning.
          while (this.isCurrent(lifecycle, userId) && this.pendingStorage === storage && !this.dbSwitched) {
            const writes = storage.writes;
            await writes;
            const entries = await migrateLegacyOutbox(storage.scope);
            if (!this.isCurrent(lifecycle, userId) || this.pendingStorage !== storage || this.dbSwitched) return 'idle' as const;
            if (storage.writes !== writes) continue;
            if (this.replayOutbox(storage, entries)) await this.bootstrap(lifecycle, userId!);
            if (this.pendingStorage !== storage || this.dbSwitched) return 'idle' as const;
            const persisted = this.persistPending();
            await persisted;
            if (storage.writes !== persisted) continue;
            return this.sendBatch(lifecycle, userId, signal);
          }
          return 'idle' as const;
        } catch {
          if (!this.isCurrent(lifecycle, userId) || this.pendingStorage !== storage || this.dbSwitched) return 'idle' as const;
          this.reportStorageFailure();
          return storage.saved.size ? 'server' as const : this.sendBatch(lifecycle, userId, signal);
        }
      });
      return result ?? 'server';
    } catch {
      if (!this.isCurrent(lifecycle, userId) || this.pendingStorage !== storage || this.dbSwitched) return 'idle';
      this.reportStorageFailure();
      await storage.writes;
      if (!navigator.locks && !storage.saved.size && this.pendingStorage === storage) {
        return this.sendBatch(lifecycle, userId, signal);
      }
      return 'server';
    }
  }

  /** One request with the next batch of dirty rows; never throws. */
  private async sendBatch(lifecycle: number, userId: string | null, signal?: AbortSignal): Promise<AttemptResult> {
    if (!this.isCurrent(lifecycle, userId) || this.dbSwitched) return 'idle';
    const storage = this.pendingStorage;
    const entries = [...this.dirty.entries()].slice(0, this.singleOps > 0 ? 1 : BATCH_SIZE);
    if (entries.length === 0) return 'idle';

    const ops = entries.map(([, e]) => ({ ...this.buildOp(e.c, e.id, e.op, e.baseV, e.upcomingAirStartedAt), requestId: e.token }));
    entries.forEach(([k, e], i) => {
      this.dirty.delete(k);
      this.inFlight.set(k, { ...e, sent: ops[i] });
    });

    try {
      const syncScope = storage ? { userId: storage.scope.userId, dbId: storage.scope.dbId }
        : userId && this.dbId ? { userId, dbId: this.dbId } : undefined;
      const res = await withRequestDeadline(30_000, attempt =>
        this.request<{ rev: number; dbId?: string; results: SyncOpResult[] }>('/api/v1/data/sync', {
          method: 'POST', priority: 'high', json: { ops, syncScope }, signal: attempt,
        }), signal);
      if (!this.isCurrent(lifecycle, userId) || storage !== this.pendingStorage) return 'idle';
      if (syncScope && res.dbId && res.dbId !== syncScope.dbId) {
        this.checkDb(res.dbId);
        throw new ApiError(409, SCOPE_WARNING, 'SYNC_SCOPE_MISMATCH');
      }
      if (res.results.length !== ops.length) throw new Error('Incomplete sync results');
      if (this.singleOps > 0) this.singleOps--;
      const sessionCutoff = res.results.findIndex(result => result.ok === false && result.code === 'SYNC_SESSION_CHANGED');
      const appliedResults = sessionCutoff < 0 ? res.results : res.results.slice(0, sessionCutoff);
      this.failures = 0;
      this.lastFailure = sessionCutoff < 0 ? null : 'auth';
      this.setOnline(sessionCutoff < 0);
      const touched = new Set<CollectionName>();
      appliedResults.forEach((result, i) => {
        const op = ops[i];
        const { token } = entries[i][1];
        if (storage) {
          const acknowledgement: OutboxAcknowledgement = result.ok
            ? { c: op.c, id: op.id, ok: true, baseV: op.op === 'delete' || result.row.deleted ? undefined : result.row.v }
            : { c: op.c, id: op.id, ok: false };
          storage.acknowledgements.set(token, acknowledgement);
        }
        this.handleResult(token, op, result, touched);
      });
      this.recordJournal(ops, appliedResults, res.rev, res.dbId ?? null);
      if (appliedResults.some(result => result.ok)) this.lastSentAt = Date.now();
      entries.forEach(([k, edit], i) => {
        this.inFlight.delete(k);
        if (sessionCutoff >= 0 && i >= sessionCutoff && !this.dirty.has(k)) this.dirty.set(k, edit);
      });
      if (touched.size) this.emit({ type: 'data-changed', collections: [...touched], remote: true });
      if (sessionCutoff >= 0) {
        this.emit({ type: 'storage-warning', message: 'تغيّرت جلسة المزامنة. سجّل الدخول بالحساب الأصلي لإرسال التعديلات المعلّقة.' });
        await this.persistPending();
        await this.settleAllWaitersQueued();
        return 'auth';
      }
      return 'ok';
    } catch (err) {
      if (!this.isCurrent(lifecycle, userId) || storage !== this.pendingStorage) return 'idle';
      const status = err instanceof ApiError ? err.status : 0;
      // Only a malformed request is final; everything else (404 from a proxy, 5xx, network) is retried.
      const malformed = status === 400 || status === 413 || status === 422;
      entries.forEach(([k, e]) => {
        this.inFlight.delete(k);
        if (!this.dirty.has(k)) this.dirty.set(k, e);
      });
      if (err instanceof ApiError && err.code === 'SYNC_SCOPE_MISMATCH') {
        this.emit({ type: 'storage-warning', message: SCOPE_WARNING });
        void this.pull();
        return 'auth';
      }
      if (status === 401) return 'auth';
      if (malformed && entries.length > 1) {
        // Isolate the bad op: resend these one at a time.
        this.singleOps = entries.length;
        return 'again';
      }
      if (malformed) {
        const [k, e] = entries[0];
        this.dirty.delete(k);
        if (this.singleOps > 0) this.singleOps--;
        const message = (err as ApiError).message || 'رفض الخادم هذه العملية';
        this.emit({ type: 'sync-error', code: 'INVALID', message, collection: e.c });
        this.settleWaiters(k, { ok: false, message });
        // Realign this row with the server copy.
        void this.pull();
        return 'again';
      }
      this.setOnline(false);
      const network = status === 0;
      // No connection: forms waiting on these rows learn now that the rows are kept on this device.
      if (network) void this.settleAllWaitersQueued();
      // Say it once per streak of failures, with the server's reason, without dropping anything.
      // When the browser itself is offline the connection chip already says so.
      if (this.connectivity.isOnline() && Date.now() - this.lastErrorAt > 60_000 && entries[0]) {
        this.lastErrorAt = Date.now();
        const reason = err instanceof ApiError ? err.message : 'تعذر الاتصال بالخادم';
        const message = storage?.scope.memoryOnly ? 'تعذّر الإرسال. أبقِ هذه الصفحة مفتوحة حتى يؤكد الخادم الحفظ.' : this.pendingStorageFailed
          ? PENDING_STORAGE_WARNING
          : `${reason} — تعديلاتك محفوظة على جهازك وستُرسل تلقائياً عند استجابة الخادم.`;
        this.emit({ type: 'sync-error', code: 'RETRY', message, collection: entries[0][1].c });
      }
      return network ? 'network' : 'server';
    } finally {
      if (this.isCurrent(lifecycle, userId) && storage === this.pendingStorage) {
        await this.persistPending();
        this.emitStatus();
      }
    }
  }

  private handleResult(token: string, op: SyncOp, result: SyncOpResult, touched: Set<CollectionName>) {
    const metaMap = this.meta.get(op.c)!;
    const k = keyOf(op.c, op.id);
    if (!this.allowsLocalRecord(op.c, op.id, op.d)) {
      this.removeLocal(op.c, op.id);
      this.settleWaiters(k, { ok: false, message: MODULE_UNAVAILABLE });
      return;
    }
    if (result.ok) {
      const { row } = result as Extract<SyncOpResult, { ok: true }>;
      const queued = this.dirty.get(k);
      if (!queued && !this.pendingStorage?.deferredWaiters.has(k)) this.settleWaiters(k, { ok: true });
      const m = metaMap.get(op.id);
      if (queued?.predecessorToken === token) {
        // Keep the newer local data and carry forward the confirmed row version.
        queued.predecessorToken = undefined;
        queued.baseV = op.op === 'delete' || row.deleted ? undefined : row.v;
        if (m && queued.op === 'upsert') metaMap.set(op.id, { ...m, v: queued.baseV ?? 0 });
        return;
      }
      if (op.op === 'delete' || row.deleted) return;
      const serverJson = JSON.stringify(row.d);
      metaMap.set(op.id, { v: row.v, p: row.p, json: serverJson });
      if (m?.json !== serverJson) {
        // Server stamped/normalised fields (e.g. log author): adopt its copy.
        this.replaceLocal(op.c, row);
        touched.add(op.c);
      }
      return;
    }

    const failure = result as Extract<SyncOpResult, { ok: false }>;
    this.dirty.delete(k);
    if (!this.pendingStorage?.deferredWaiters.has(k)) this.settleWaiters(k, { ok: false, message: failure.message });
    this.emit({ type: 'sync-error', code: failure.code, message: failure.message, collection: op.c });
    if (failure.current) this.replaceLocal(op.c, failure.current);
    else this.removeLocal(op.c, op.id);
    touched.add(op.c);
  }

  // --- Pull -----------------------------------------------------------------

  async pull(): Promise<void> {
    await this.pullRevision();
  }

  /** A skipped, failed or superseded pull must never certify an empty send queue. */
  async verifySync() {
    const lifecycle = this.lifecycle;
    const user = this.userId;
    const db = this.dbId;
    const minimum = Math.max(this.rev, this.announcedRev, this.journalRev);
    const received = await this.pullRevision();
    if (!this.isCurrent(lifecycle, user) || !db || db !== this.dbId || this.dbSwitched) return null;
    const expected = Math.max(minimum, this.announcedRev, this.journalRev);
    return {
      pending: this.pendingCount(), lastSentAt: this.lastSentAt, lastReceivedAt: this.lastReceivedAt,
      revision: this.rev, expected,
      current: received !== undefined && received === this.rev && received >= expected &&
        this.online && this.connectivity.isOnline() && !this.pulling,
    };
  }

  private async pullRevision(): Promise<number | undefined> {
    // Offline: nothing to fetch; the 'online' event pulls again.
    if (!this.ready || !this.connectivity.isOnline()) return;
    if (this.pulling) {
      this.pullAgain = true;
      return;
    }
    const lifecycle = this.lifecycle;
    const userId = this.userId;
    this.pulling = true;
    try {
      const access = this.accessRevision ? `&access=${encodeURIComponent(this.accessRevision)}` : '';
      const res = await this.readRevision<{ rev: number; dbId?: string; reset: boolean; changes?: EntityRow[] }>(`/api/v1/data/changes?since=${this.rev}${access}`);
      if (!this.isCurrent(lifecycle, userId)) return;
      this.checkDb(res.dbId);
      if (res.reset || res.rev !== this.rev) {
        const pin = this.requestEpisodePin;
        const lock = res.changes?.[0];
        // The workspace creates its own lease on open (and renews it). Keep the
        // verified episode only for that one proven revision, not just because
        // the visible rows happen to be locks: a filtered batch can hide an
        // episode/scope change. A mismatched access token makes the server reset.
        const ownLeaseOnly = !!(pin && access && res.dbId === this.dbId && !this.dbSwitched &&
          !res.reset && res.rev === this.rev + 1 && res.changes?.length === 1 &&
          lock?.c === 'editLocks' && lock.id === lockIdFor('episodes', pin) && !lock.deleted &&
          lock.d?.collection === 'episodes' && lock.d?.entityId === pin && lock.d?.userId === userId &&
          !lock.d?.revokedAt);
        if (!ownLeaseOnly) this.invalidateRequestEpisodeReference();
        // A non-reset delta confirms the server accepted this access revision.
        this.emit({ type: 'server-revision', sameAccess: !!access && !res.reset && res.dbId === this.dbId &&
          !this.dbSwitched && res.rev > this.rev && Array.isArray(res.changes) &&
          !res.changes.some(row => ['settings','roles','users','departments','stations'].includes(row.c)) });
      }
      this.setOnline(true);
      const rewound = res.dbId && res.dbId === this.journalDbId && res.rev < this.journalRev;
      if (res.reset || this.dbSwitched || rewound) {
        if (!this.dbSwitched) await this.flush();
        if (!this.isCurrent(lifecycle, userId)) return;
        await this.bootstrap(lifecycle, userId!);
        if (!this.isCurrent(lifecycle, userId)) return;
        this.emit({ type: 'data-changed', collections: [...COLLECTION_NAMES], remote: true });
        return res.dbId === this.dbId && this.rev >= res.rev ? this.rev : undefined;
      }
      const touched = new Set<CollectionName>();
      const rows = res.changes || [];
      const batch: RemoteBatch | undefined = rows.length >= REMOTE_BATCH_MIN ? new Map() : undefined;
      for (const row of rows) {
        if (!this.meta.has(row.c)) continue;
        const k = keyOf(row.c, row.id);
        // Local unsent edits win locally; the server will report a conflict on push.
        if (this.dirty.has(k) || this.inFlight.has(k)) continue;
        const known = this.meta.get(row.c)!.get(row.id);
        if (known && known.v >= row.v && !row.deleted) continue;
        if (row.deleted) this.removeLocal(row.c, row.id);
        else this.replaceLocal(row.c, row, true, batch);
        touched.add(row.c);
      }
      this.rev = res.rev;
      this.lastReceivedAt = Date.now();
      if (touched.size) this.emit({ type: 'data-changed', collections: [...touched], remote: true });
      if (res.dbId && res.dbId === this.dbId && Number.isSafeInteger(res.rev)) return res.rev;
    } catch (err) {
      if (this.isCurrent(lifecycle, userId) && !(err instanceof ApiError && err.status === 401)) this.setOnline(false);
    } finally {
      if (this.isCurrent(lifecycle, userId)) {
        this.pulling = false;
        const followUp = this.pullAgain || this.pendingStreamRevision > this.rev;
        this.pullAgain = false;
        this.pendingStreamRevision = 0;
        if (followUp) void this.pull();
      }
    }
  }

  private replaceLocal(c: CollectionName, row: EntityRow, fromServer = false, batch?: RemoteBatch) {
    // The server may send media that is explicitly attached to still-visible work.
    if (!(fromServer && c === 'media') && !this.allowsLocalRecord(c, row.id, row.d)) return;
    const metadata = { v: row.v, p: row.p, json: JSON.stringify(row.d) };
    // A supplied object may execute a getter during serialization/cloning.
    // Do it before selecting a reusable array, so any snapshot it observes
    // loses its mutable marker before the next write chooses its working copy.
    const replacement = clone(row.d);
    const metaMap = this.meta.get(c)!;
    if (COLLECTIONS[c].kind === 'singleton') {
      metaMap.set(row.id, metadata);
      this.data.set(c, replacement);
      return;
    }
    const prev: any[] = this.data.get(c) || [];
    // The first write copies the immutable snapshot. A deletion replaces the
    // array; getSnapshot invalidates its mutable marker. No normal remote
    // notifications occur until the batch ends.
    let working = batch?.get(c);
    if (batch && (!working || working.items !== prev || !this.mutableRemoteLists.has(prev))) {
      working = { items: prev.slice(), accepted: 0 };
      batch.set(c, working);
      this.mutableRemoteLists.add(working.items);
    }
    let next = working?.items ?? prev.slice();
    // Avoid building an O(n) map for a collection touched only once, even if
    // the whole transport batch is large. Preserve first-match behavior.
    if (working && ++working.accepted >= 3 && next.length >= 64 && working.indices === undefined) {
      working.indices = firstRowIndices(next);
    }
    const idx = working?.indices ? (working.indices.get(row.id) ?? -1) : next.findIndex((it) => it.id === row.id);
    // A fallback lookup on an unusual object can itself observe the array.
    const keepSnapshotImmutable = () => {
      if (working && !this.mutableRemoteLists.has(next)) {
        next = next.slice();
        working.items = next;
        this.mutableRemoteLists.add(next);
      }
    };
    if (idx !== -1) {
      keepSnapshotImmutable();
      next[idx] = replacement;
      if (working && replacement?.id !== row.id) {
        working.indices = undefined;
        working.accepted = 0;
      }
      metaMap.set(row.id, metadata);
      this.data.set(c, next);
      return;
    }
    // Insert by position, preserving the previous list order.
    let at = next.length;
    for (let i = 0; i < next.length; i++) {
      const p = metaMap.get(next[i].id)?.p ?? 0;
      if (p > row.p) {
        at = i;
        break;
      }
    }
    keepSnapshotImmutable();
    next.splice(at, 0, replacement);
    if (working) {
      // Ordered appends are cheap; non-tail insertion shifts lookup offsets.
      if (at === next.length - 1 && replacement?.id === row.id) working.indices?.set(row.id, at);
      else {
        working.indices = undefined;
        working.accepted = 0;
      }
    }
    metaMap.set(row.id, metadata);
    this.data.set(c, next);
  }

  private removeLocal(c: CollectionName, id: string) {
    this.meta.get(c)?.delete(id);
    if (COLLECTIONS[c].kind === 'singleton') return;
    const list: any[] = this.data.get(c) || [];
    this.data.set(
      c,
      list.filter((it) => it.id !== id)
    );
  }

  // --- Recent-writes journal -------------------------------------------------

  private recordJournal(ops: SyncOp[], results: SyncOpResult[], rev: number, dbId: string | null) {
    if (!dbId || dbId !== this.journalDbId) return;
    const now = Date.now();
    results.forEach((result, i) => {
      if (!result.ok) return;
      const op = ops[i];
      if (op.c === 'editLocks' || op.c === 'onAir' || !this.allowsLocalRecord(op.c, op.id, op.d)) return;
      const { row } = result as Extract<SyncOpResult, { ok: true }>;
      this.journal.set(keyOf(op.c, op.id), { c: op.c, id: op.id, op: op.op, d: op.op === 'delete' ? undefined : row?.d ?? op.d, p: row?.p ?? op.p, v: row?.v ?? 0, at: now });
    });
    this.journalRev = Math.max(this.journalRev, rev);
    this.persistJournal();
  }

  private pruneJournal() {
    const cutoff = Date.now() - JOURNAL_MS;
    for (const [k, e] of this.journal) if (e.at < cutoff) this.journal.delete(k);
    if (this.journal.size > JOURNAL_MAX) {
      const oldest = [...this.journal.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, this.journal.size - JOURNAL_MAX);
      oldest.forEach(([k]) => this.journal.delete(k));
    }
  }

  private persistJournal() {
    this.pruneJournal();
    if (sharedTerminalEnabled() || typeof localStorage === 'undefined' || !this.userId || !this.journalDbId) return;
    try {
      const payload: PersistedJournal = { userId: this.userId, dbId: this.journalDbId, rev: this.journalRev, entries: [...this.journal.values()] };
      localStorage.setItem(scopedJournalKey(this.userId, this.journalDbId), JSON.stringify(payload));
    } catch {
      // Storage full or disabled: the journal still protects this tab.
    }
  }

  private loadJournal(dbId: string | null) {
    this.journal.clear();
    this.journalDbId = dbId;
    this.journalRev = 0;
    if (sharedTerminalEnabled() || typeof localStorage === 'undefined' || !this.userId || !dbId) return;
    const target = scopedJournalKey(this.userId, dbId);
    for (const key of [target, accountStorageKey(JOURNAL_KEY, this.userId), JOURNAL_KEY]) {
      try {
        const raw = localStorage.getItem(key);
        const saved: PersistedJournal | null = raw ? JSON.parse(raw) : null;
        if (!saved || saved.userId !== this.userId || saved.dbId !== dbId || !Array.isArray(saved.entries)) continue;
        this.journal = new Map(saved.entries.filter(e => e.c !== 'editLocks' && e.c !== 'onAir').map(e => [keyOf(e.c, e.id), e]));
        this.journalRev = saved.rev || 0;
        this.pruneJournal();
        if (key !== target && raw) {
          localStorage.setItem(target, raw);
          if (localStorage.getItem(key) === raw) localStorage.removeItem(key);
        }
        return;
      } catch {
        // An unreadable legacy journal can be skipped. Failed writes leave the source in place.
      }
    }
  }

  /**
   * Recover recent confirmations if the same database responds from a lower revision.
   */
  private recoverRecentWrites(serverRev: number, serverDbId: string | null) {
    this.pruneJournal();
    if (this.journal.size === 0 || !serverDbId || this.journalDbId !== serverDbId || serverRev >= this.journalRev) return;
    let resent = 0;
    for (const e of this.journal.values()) {
      if (!this.meta.has(e.c)) continue;
      const k = keyOf(e.c, e.id);
      if (this.dirty.has(k) || this.inFlight.has(k)) continue;
      const known = this.meta.get(e.c)!.get(e.id);
      if (e.op === 'delete') {
        if (!known || known.v >= e.v) continue;
        this.removeLocal(e.c, e.id);
        this.markDirty(e.c, e.id, 'delete', known.v > 0 ? known.v : undefined);
      } else {
        if (known && known.v >= e.v) continue;
        // Based on this copy's version (or new here), so the server accepts it as the latest edit.
        this.replaceLocal(e.c, { c: e.c, id: e.id, v: known?.v ?? 0, p: e.p ?? known?.p ?? 0, d: e.d });
        this.markDirty(e.c, e.id, 'upsert');
      }
      resent++;
    }
    this.journalDbId = serverDbId;
    this.journalRev = serverRev;
    this.persistJournal();
    if (resent > 0) {
      this.emit({
        type: 'storage-warning',
        message: `أجاب الخادم من نسخة بيانات أقدم لا تحتوي ${resent} من تعديلاتك الأخيرة، فأُعيد إرسالها تلقائياً. إن تكرر هذا فالنشر يشغّل أكثر من نسخة بتخزين غير دائم؛ على مدير النظام ضبط نسخة واحدة بقرص دائم.`,
      });
      this.scheduleFlush(0);
    }
  }

  // --- Durability across reloads -------------------------------------------

  private reportStorageFailure() {
    if (this.pendingStorageFailed) return;
    this.pendingStorageFailed = true;
    this.emit({ type: 'storage-warning', message: PENDING_STORAGE_WARNING });
  }

  private persistPending(): Promise<void> {
    const storage = this.pendingStorage;
    if (!storage) {
      if (typeof window !== 'undefined' && this.pendingCount()) this.reportStorageFailure();
      return Promise.resolve();
    }
    const writes = [
      ...this.dirty.values(),
      ...this.inFlight.values(),
    ].filter(entry => entry.c !== 'editLocks' || entry.op === 'delete');
    const current = new Map<string, OutboxEntry>(writes.map(entry => [entry.token, {
      token: entry.token,
      op: entry.sent ?? this.buildOp(entry.c, entry.id, entry.op, entry.baseV, entry.upcomingAirStartedAt),
      predecessorToken: entry.predecessorToken,
    }]));
    storage.writes = storage.writes.then(async () => {
      const additions: OutboxEntry[] = [];
      const updates: OutboxEntry[] = [];
      for (const [token, entry] of current) {
        const previous = storage.saved.get(token);
        if (!previous) additions.push(entry);
        else if (JSON.stringify(previous) !== JSON.stringify(entry)) updates.push(entry);
      }
      const removals = [...storage.saved.keys()].filter(token => !current.has(token));
      const acknowledgements = new Map(storage.acknowledgements);
      if (additions.length || updates.length || removals.length || acknowledgements.size) {
        await updateOutbox(storage.scope, additions, updates, removals, acknowledgements);
        for (const token of acknowledgements.keys()) storage.acknowledgements.delete(token);
        if (this.pendingStorage === storage) this.pendingStorageFailed = false;
      }
      storage.saved = current;
    }).catch(() => {
      if (this.pendingStorage === storage) this.reportStorageFailure();
    });
    return storage.writes;
  }

  /** Load operations for this account/database, keeping the original edit versions. */
  private replayOutbox(storage: PendingStorage, { entries, receipts }: OutboxSnapshot) {
    const available = new Set(entries.map(entry => entry.token));
    const heads = new Map<string, string>();
    for (const { token, op } of entries) {
      const key = keyOf(op.c, op.id);
      if (!heads.has(key)) heads.set(key, token);
    }
    let refresh = false;
    const peerOutcome = (token: string): WriteOutcome => {
      const confirmed = receipts.get(token);
      if (confirmed === true) return { ok: true };
      if (confirmed === false) return { ok: false, message: 'رفض الخادم التعديل في نافذة أخرى. يُحدّث السجل الآن.' };
      return { ok: false, pending: true, message: 'تجري مراجعة نتيجة التعديل من أحدث نسخة للسجل.' };
    };
    for (const [key, token] of storage.deferredWaiters) {
      if (available.has(token)) continue;
      storage.deferredWaiters.delete(key);
      this.settleWaiters(key, peerOutcome(token));
      refresh = true;
    }
    for (const [key, edit] of this.dirty) {
      if (!storage.saved.has(edit.token) || heads.get(key) === edit.token) continue;
      this.dirty.delete(key);
      storage.saved.delete(edit.token);
      if (available.has(edit.token)) {
        // Send the oldest durable edit first, even if this tab has a later local edit.
        storage.deferredWaiters.set(key, edit.token);
      } else {
        if (!storage.deferredWaiters.has(key)) this.settleWaiters(key, peerOutcome(edit.token));
        refresh = true;
      }
    }
    const touched = new Set<CollectionName>();
    storage.backlog = 0;
    for (const entry of entries) {
      const { token, op, predecessorToken } = entry;
      const key = keyOf(op.c, op.id);
      // Never turn an interrupted live operation from an older client into a new take.
      // Offline rehearsals use their own explicit import, not the onAir collection.
      if (op.c === 'onAir' && op.op === 'upsert') {
        storage.saved.set(token, entry);
        storage.acknowledgements.set(token, { c: op.c, id: op.id, ok: false });
        this.dirty.delete(key);
        this.settleWaiters(key, { ok: false, message: 'تجاهلنا أمر هواء سابقًا. راجع حالة البث الحالية.' });
        continue;
      }
      const active = this.dirty.get(key);
      if (active?.token === token) {
        if (op.baseV !== storage.saved.get(token)?.op.baseV) {
          active.baseV = op.baseV;
          const meta = this.meta.get(op.c)?.get(op.id);
          if (op.op === 'upsert' && meta) meta.v = op.baseV ?? 0;
        }
        active.predecessorToken = predecessorToken;
        storage.saved.set(token, entry);
        continue;
      }
      if (active || this.inFlight.has(key)) {
        storage.backlog++;
        continue;
      }
      storage.saved.set(token, entry);
      if (storage.deferredWaiters.get(key) === token) storage.deferredWaiters.delete(key);
      if (!this.meta.has(op.c) || !this.allowsLocalRecord(op.c, op.id, op.d)) continue;
      const known = this.meta.get(op.c)!.get(op.id);
      if (op.op === 'delete') {
        if (!known && !op.baseV) continue;
        this.removeLocal(op.c, op.id);
      } else {
        this.replaceLocal(op.c, { c: op.c, id: op.id, v: op.baseV ?? 0, p: op.p ?? known?.p ?? 0, d: op.d });
      }
      this.dirty.set(key, { token, predecessorToken, c: op.c, id: op.id, op: op.op, upcomingAirStartedAt: op.upcomingAirStartedAt,
        baseV: op.baseV ?? (op.op === 'delete' ? known?.v : undefined) });
      touched.add(op.c);
    }
    if (touched.size) this.emit({ type: 'data-changed', collections: [...touched], remote: false });
    return refresh;
  }
}

export const dataStore = new DataStore();

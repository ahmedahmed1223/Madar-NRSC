import type { AppConfig } from './config';
import { createProductionTaskSearch, productionTaskSearchStopped, type ProductionTaskSearch } from './indexedTaskServing';
import type { ChatMessage, ChatPin } from '../shared/chat';
import { ADMIN_SESSION_ACTIONS, type AdminSessionAction } from '../shared/adminSessions';
import { CHAT_PRESENCE_HEARTBEAT_MS, CHAT_PRESENCE_ONLINE_MS, type ChatPresence } from '../shared/chatPresence';
import type { ChatSearchCursor } from '../shared/chatSearch';
import type { Operations } from './postgres/businessOperations';
import { BusinessWriteError, type PostgresWork, type PostgresWriterLease } from './postgres/businessCommands';
import { aiUsageRequestScope, canonicalAiUsageAttempt, type AiUsageAttempt } from './aiUsageRollup';
import { parseAiMoney } from './aiUsageMoney';
import { PostgresBusinessDispatcher } from './postgres/businessDispatcher';
import { DatabaseMaintenance, DatabaseMaintenanceBusy } from './databaseMaintenance';
import { REFERENCE_FIELDS, resolveReferenceNames } from '../shared/referenceNames';
import { PostgresReadPool, type AsyncReadSession } from './postgres/readPool';
import { assignedTaskSearchIndexFingerprint, assignedTaskSearchIndexName, postgres19IndexDefinitionSha256, indexedTaskLauncherConcurrency, readIndexedTaskLauncherAuth, taskLauncherIdentityStatements } from './postgres/assignedTaskSearchCandidate';
import { canonicalTaskPayload } from '../shared/canonicalTask';
import type { AuditLog, User, EditorialTask } from '../types';
import crypto from 'crypto';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { CollectionName, EntityRow, isCollectionName, SETTLED_NEWS_STATUSES, type PrivateRecordCollection } from '../shared/collections';
import { logger } from './logger';
import { ARCHIVE_FILTER, MIGRATIONS, PENDING_PERSONAL_REMINDER, SETTLED_SQL } from './dbMigrations';
import type { WorkReminder, WorkReminderCollection } from './workReminders';
import { withBackupSource, withStableBackup } from './databaseRecovery';
import { buildVocabulary, type Vocabulary } from '../shared/arabicSearch';
import type { NewsArchiveFilters } from '../shared/newsArchive';
import type { DatabaseTarget } from './databaseEngineState';
import { streamPostgresSnapshot, transferDatabase, type TransferStore } from './databaseTransfer';
import { PostgresDatabase, type PostgresResult } from './postgres/driver';
import { assignedTaskLauncherCandidatesSql, assignedTaskLauncherWitnessSql } from './postgres/taskAssignmentSql';
import type { TaskLauncherWitnessSink } from './taskLauncherReadFence';
import { PostgresWritePool } from './postgres/writePool';
import { commitPostgresLogin } from './postgres/login';
import type { PersonalMutation } from './personalSyncMutation';
import { initializePostgresSchema } from './postgres/schema';
import { applySqliteMigrations, openSqliteDatabase } from './sqliteDatabase';
import { rankPostgresArchive, rankPostgresArchiveAsync, rebuildPostgresArchive, updatePostgresArchiveEntry } from './postgresArchive';
import { postgresStorageStats } from './postgresStats';
import { AI_VAULT_CREDENTIALS, mutateAiVaultEnvelope, readAiVaultEnvelope, StoredSecrets, type StoredSecretsOptions } from './storedSecrets';
import { withPrimaryBackupStaging } from './primaryBackupStorage';
import { readConsoleQuery } from './sqlConsole';

function archiveScopeParameters(filters: NewsArchiveFilters) {
  return Object.fromEntries((filters.excludedStations ?? []).map((station, index) => ['excludedStation' + index, station]));
}

function archiveScopeSql(filters: NewsArchiveFilters) {
  const publishedDay = "substr(COALESCE(NULLIF(json_extract(e.data, '$.publishDate'), ''), e.updated_at), 1, 10)";
  return [
    filters.excludedStations?.length && `AND COALESCE(json_extract(e.data, '$.stationId'),
      (SELECT json_extract(author.data, '$.stationId') FROM entities AS author
       WHERE author.collection = 'users' AND author.id = json_extract(e.data, '$.authorId')), '') NOT IN
       (${Object.keys(archiveScopeParameters(filters)).map(key => "@" + key).join(", ")})`,
    filters.from && `AND ${publishedDay} >= @from`,
    filters.to && `AND ${publishedDay} <= @to`,
    filters.station && `AND COALESCE(json_extract(e.data, '$.stationId'),
      (SELECT json_extract(author.data, '$.stationId') FROM entities AS author
       WHERE author.collection = 'users' AND author.id = json_extract(e.data, '$.authorId')), '') = @station`,
  ].filter(Boolean).join(' ');
}

type AiUsageReservationFence = { dbId: string; floor: string; generation: number };

export interface DbBackupFileInfo {
  fileName: string;
  sizeBytes: number;
  sizeFormatted: string;
  createdAt: string;
}

export interface CollectionPagePosition {
  position: number;
  id: string;
}

export interface TrashPagePosition {
  deletedAt: string;
  collection: CollectionName;
  id: string;
}

export interface CredentialRecord {
  userId: string;
  email: string;
  passwordHash: string;
  mustChangePassword: boolean;
  failedAttempts: number;
  lockedUntil: string | null;
  totpSecret: string | null;
  totpEnabled: boolean;
  totpLastCounter: number;
}

export interface UploadRecord {
  id: string;
  storedName: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBy: string;
  createdAt: string;
  /** The server's own copy was removed; the file is read from a copy elsewhere. */
  localEvicted?: boolean;
  /** The upload was committed directly to its remote primary destination. */
  remotePrimary?: boolean;
  scope?: 'media' | 'chat' | 'legacy';
}

export interface WorkUploadRecord {
  id: string;
  storedName: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBy: string;
  createdAt: string;
}

export interface SessionRecord {
  id: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
  lastSeenAt: string;
}

interface RawEntityRow {
  collection: string;
  id: string;
  data: string;
  position: number;
  version: number;
  rev: number;
  deleted: number;
}

interface NewsReportGroup {
  stationId: string | null;
  categoryId: string | null;
  status: string | null;
  total: number;
  approvalCount: number;
  approvalMs: number;
}

const BACKUP_NAME_PATTERN = /^newsroom_backup_[0-9TZ\-]+(?:_[a-z]+)?\.sqlite$/;

export interface UploadCopyRow {
  uploadId: string;
  target: import('../shared/storage').CopyTarget;
  state: 'PENDING' | 'DONE' | 'FAILED';
  remotePath?: string;
  error?: string;
  attempts: number;
  nextAttemptAt?: string;
  updatedAt: string;
}

export interface ShareIndexRow {
  path: string;
  name: string;
  sizeBytes: number;
  modifiedAt?: string;
}

export interface PushSubscriptionRecord {
  endpoint: string;
  userId: string;
  p256dh: string;
  auth: string;
  userAgent?: string;
  createdAt: string;
}

function formatSize(bytes: number): string {
  if (bytes > 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function toEntityRow(raw: RawEntityRow): EntityRow {
  const row: EntityRow = {
    c: raw.collection as CollectionName,
    id: raw.id,
    v: raw.version,
    p: raw.position,
  };
  if (raw.deleted) row.deleted = true;
  else row.d = JSON.parse(raw.data);
  return row;
}

/**
 * Durable newsroom store for one active application instance. Both engines preserve
 * the synchronous transaction boundary used by sync, authentication and scheduled jobs.
 */
/** Scoped identity and deadline-aware reads for an attached PostgreSQL source. */
export type NativeTaskLauncherFixture = Pick<PostgresReadPool, 'readBefore'> & {
  readonly schema: string;
  readonly generation: number;
  isCurrent(): boolean;
};

export class NewsroomDatabase {
  readonly maintenance = new DatabaseMaintenance();
  readonly dataDir: string;
  readonly filePath: string;
  readonly backupsDir: string;
  readonly engine: DatabaseTarget['engine'];
  private connection!: Database.Database | PostgresDatabase;
  private get db() {
    this.maintenance.checkConnection();
    return this.connection;
  }
  private referenceRows = new Map<CollectionName, Map<string, any>>();
  private txSettingsRaw: RawEntityRow | null | undefined = undefined;
  private txRolesRaw: RawEntityRow[] | undefined = undefined;
  private txLeaseVerified = false;
  private txSingleOpSync = false;
  private prefetchedSyncAccess?: { userId: string; access: { user: any; settings: any; roles: any[]; mustChangePassword: boolean } };
  private prefetchedBusinessActor?: { sessionId: string; userId: string; rows: Parameters<NewsroomDatabase['decodeSyncActorRows']>[0] };
  private stagedSyncMetadata?: { rev: number; dbId: string };
  get canSkipNestedSyncSavepoint(): boolean {
    return this.transactionDepth === 1 && this.experimentalTaskSync && this.txSingleOpSync;
  }
  private decodeEntityRow = (raw: RawEntityRow): EntityRow => {
    const row = toEntityRow(raw);
    if (!row.deleted && REFERENCE_FIELDS[row.c]) row.d = this.resolveCurrentNames(row.c, row.d);
    return row;
  };

  resolveCurrentNames<T>(collection: CollectionName, data: T): T {
    return resolveReferenceNames(collection, data, (target, id) => {
      let records = this.referenceRows.get(target);
      if (!records) {
        const rows = this.db.prepare('SELECT id, data FROM entities WHERE collection = ? AND deleted = 0').all(target) as { id: string; data: string }[];
        records = new Map(rows.map(row => [row.id, JSON.parse(row.data)]));
        this.referenceRows.set(target, records);
      }
      return records.get(id);
    });
  }

  generation = 0;
  private readPool?: PostgresReadPool;
  private indexedTaskPool?: PostgresReadPool;
  private writePool?: PostgresWritePool;
  private readonly dispatchers = new Map<'business' | 'scheduled' | 'housekeeping', PostgresBusinessDispatcher>();
  private transactionDepth = 0;
  private experimentalTaskSync = false;
  private writerLease?: PostgresWriterLease;
  private afterCommitCallbacks: (() => void)[] = [];
  private archiveVocabularyCache?: { revision: number; before: string; vocabulary: Vocabulary };
  private newsReportCache = { revision: -1, periods: new Map<string | null, NewsReportGroup[]>() };

  private readonly storedSecrets: StoredSecrets;

  constructor(dataDir: string, private readonly target: DatabaseTarget = { engine: 'sqlite', filename: 'newsroom.sqlite' },
    private readonly postgresUrl?: string, private readonly startupIdentity?: string, private readonly secretsOptions?: StoredSecretsOptions,
    private readonly mode: { businessWorker?: PostgresWriterLease } = {}) {
    this.storedSecrets = new StoredSecrets(this.secretsOptions);
    this.dataDir = dataDir;
    this.engine = target.engine;
    this.filePath = path.join(dataDir, target.engine === 'sqlite' ? target.filename : 'newsroom.sqlite');
    this.backupsDir = path.join(dataDir, 'backups');
    fs.mkdirSync(this.backupsDir, { recursive: true });
    this.open();
  }

  private open() {
    this.generation += 1;
    this.referenceRows.clear();
    this.archiveVocabularyCache = undefined;
    this.newsReportCache = { revision: -1, periods: new Map() };
    if (this.target.engine === 'sqlite') {
      if (this.startupIdentity) {
        const probe = new Database(this.filePath, { readonly: true, fileMustExist: true });
        try { this.verifyStartupIdentity(probe.prepare("SELECT value FROM meta WHERE key = 'db_id'").get()); }
        finally { probe.close(); }
      }
      const sqlite = openSqliteDatabase(this.filePath);
      this.connection = sqlite;
      try {
        sqlite.pragma('secure_delete = ON');
        if (this.storedSecrets.migrate(this.db)) sqlite.pragma('wal_checkpoint(TRUNCATE)');
      } catch (error) {
        this.db.close();
        throw error;
      }
      return;
    }
    if (!this.postgresUrl) throw new Error('يتطلب تشغيل PostgreSQL رابط اتصال مضبوطًا على الخادم');
    const postgres = new PostgresDatabase(this.postgresUrl, {
      schema: this.target.schema, acquireAppLock: !this.mode.businessWorker,
      ...(this.mode.businessWorker && { applicationName: 'madar-nrcs-business:' + this.target.schema }),
    });
    try {
      if (this.startupIdentity) {
        let identity: unknown;
        try { identity = postgres.query("SELECT value FROM meta WHERE key = 'db_id'").rows[0]; }
        catch { throw new Error('قاعدة PostgreSQL المتصلة لا تحتوي على هوية القاعدة النشطة'); }
        this.verifyStartupIdentity(identity);
      }
      this.connection = postgres;
      if (this.mode.businessWorker) return;
      initializePostgresSchema(postgres);
      this.storedSecrets.migrate(postgres);
      const pid = postgres.query<{ pid: number }>('SELECT pg_catalog.pg_backend_pid() AS pid').rows[0].pid;
      this.writerLease = { pid, epoch: crypto.randomUUID() };
      this.transaction(() => this.restoreWriterEpoch());
      this.readPool = new PostgresReadPool(this.postgresUrl, postgres.schema);
      this.writePool = new PostgresWritePool(this.postgresUrl);
    } catch (error) {
      postgres.close();
      throw error;
    }
  }

  private verifyStartupIdentity(row: unknown) {
    if ((row as { value?: string } | undefined)?.value !== this.startupIdentity) {
      throw new Error('هوية قاعدة البيانات المتصلة تختلف عن القاعدة النشطة');
    }
  }

  importFrom(source: NewsroomDatabase) {
    const target = this.db;
    if (target instanceof PostgresDatabase) {
      return this.transaction(() => {
        target.query('SET LOCAL synchronous_commit = on');
        const evidence = transferDatabase(source.db, source.engine, target, 'postgresql');
        this.restoreWriterEpoch();
        rebuildPostgresArchive(target);
        return evidence;
      });
    }
    const synchronous = Number(target.pragma('synchronous', { simple: true }));
    target.pragma('synchronous = FULL');
    try {
      const evidence = transferDatabase(source.db, source.engine, target, 'sqlite');
      target.pragma('wal_checkpoint(TRUNCATE)');
      return evidence;
    } finally { target.pragma(`synchronous = ${synchronous}`); }
  }

  verifyLocalUploadInventory() {
    const rows = [
      ...(this.db.prepare('SELECT stored_name, size_bytes FROM uploads WHERE local_evicted = 0').all() as { stored_name: string; size_bytes: number }[]),
      ...(this.db.prepare('SELECT stored_name, size_bytes FROM work_uploads').all() as { stored_name: string; size_bytes: number }[]),
    ];
    for (const { stored_name, size_bytes } of rows) {
      if (path.basename(stored_name) !== stored_name) throw new Error('Invalid upload filename during database transfer');
      const file = fs.lstatSync(path.join(this.dataDir, 'uploads', stored_name));
      if (!file.isFile() || file.size !== Number(size_bytes)) throw new Error('Upload inventory could not be verified');
    }
  }

  close() {
    this.closeDispatchers();
    void this.readPool?.close().catch(() => {});
    this.readPool = undefined;
    void this.indexedTaskPool?.close().catch(() => {});
    this.indexedTaskPool = undefined;
    void this.writePool?.close().catch(() => {});
    this.writePool = undefined;
    if (this.connection instanceof PostgresDatabase || this.connection?.open) this.connection.close();
  }

  transaction<T>(
    fn: (lockedRevision?: number) => T,
    options?: { experimentalTaskSync?: boolean; singleOpSync?: boolean; preloadActor?: { sessionId: string; userId: string } },
  ): T {
    const database: TransferStore = this.db;
    const outer = this.transactionDepth === 0;
    // Different apps can share a worker. Only the outer synchronous transaction
    // can opt in, and nested savepoints inherit its choice until commit or rollback.
    if (outer) {
      this.experimentalTaskSync = options?.experimentalTaskSync === true;
      this.txSingleOpSync = options?.singleOpSync === true;
      this.txLeaseVerified = false;
      this.prefetchedBusinessActor = undefined;
    }
    const effectsStart = this.afterCommitCallbacks.length;
    this.transactionDepth++;
    let result: T;
    try {
      const execute = (entry?: { value: string | null; valid?: boolean }, followUpResult?: PostgresResult) => {
        let lockedRevision: number | undefined;
        if (outer && database instanceof PostgresDatabase) {
          if (this.mode.businessWorker && !entry?.valid) {
            throw new BusinessWriteError(503, 'فقد الخادم ملكية الكتابة. حدّث حالة النظام قبل الحفظ.', 'DATABASE_LEASE_LOST');
          }
          if (this.experimentalTaskSync && entry?.value != null) lockedRevision = Number(entry.value);
          this.referenceRows.clear();
          this.txSettingsRaw = undefined;
          this.txRolesRaw = undefined;
          this.txLeaseVerified = false;
          if (options?.preloadActor && followUpResult) {
            this.prefetchedBusinessActor = {
              sessionId: options.preloadActor.sessionId,
              userId: options.preloadActor.userId,
              rows: followUpResult.rows as Parameters<NewsroomDatabase['decodeSyncActorRows']>[0],
            };
          }
        }
        const value = lockedRevision === undefined ? fn() : fn(lockedRevision);
        if (outer && database instanceof PostgresDatabase && this.mode.businessWorker && !this.txLeaseVerified) {
          this.verifyWriterLease(database, this.mode.businessWorker);
        }
        return value;
      };
      if (outer && database instanceof PostgresDatabase) {
        const lease = this.mode.businessWorker;
        const followUp = options?.preloadActor
          ? { text: NewsroomDatabase.BUSINESS_SYNC_ACTOR_SQL, values: [options.preloadActor.sessionId, options.preloadActor.userId] }
          : undefined;
        const beginQuery = lease
          ? {
            text: `
              WITH rev_lock AS MATERIALIZED (
                SELECT value FROM meta WHERE key = 'rev' FOR UPDATE
              )
              SELECT
                rev_lock.value AS value,
                (
                  EXISTS (SELECT 1 FROM meta WHERE key = 'postgres.writer-epoch' AND value = $1)
                  AND EXISTS (
                    SELECT 1 FROM pg_catalog.pg_locks
                    WHERE pid = $2 AND locktype = 'advisory' AND granted AND objsubid = 2 AND mode = 'ExclusiveLock'
                      AND database = (SELECT oid FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database())
                      AND classid = (pg_catalog.hashtext(pg_catalog.current_database())::bigint & 4294967295)::oid
                      AND objid = (pg_catalog.hashtext('madar-writer:' || $3::text)::bigint & 4294967295)::oid
                  )
                ) AS valid
              FROM (SELECT 1) AS anchor
              LEFT JOIN rev_lock ON TRUE
            `,
            values: [lease.epoch, lease.pid, database.schema],
            ...(followUp && { followUp }),
          }
          : { text: "SELECT value FROM meta WHERE key = 'rev' FOR UPDATE", ...(followUp && { followUp }) };
        result = database.transactionWithBegin<{ value: string | null; valid?: boolean }, T>(
          beginQuery,
          (beginResult, followUpResult) => execute(beginResult.rows[0], followUpResult),
        )();
      } else {
        result = database.transaction(() => execute())();
      }
    } catch (error) {
      this.afterCommitCallbacks.length = effectsStart;
      this.txSettingsRaw = undefined;
      this.txRolesRaw = undefined;
      this.txLeaseVerified = false;
      this.prefetchedBusinessActor = undefined;
      throw error;
    } finally {
      this.transactionDepth--;
      if (outer) {
        this.experimentalTaskSync = false;
        this.txSingleOpSync = false;
        this.txSettingsRaw = undefined;
        this.txRolesRaw = undefined;
        this.txLeaseVerified = false;
        this.prefetchedBusinessActor = undefined;
      }
      this.referenceRows.clear();
    }
    if (outer) {
      for (const effect of this.afterCommitCallbacks.splice(0)) {
        try { effect(); } catch { logger.warn('post-commit cleanup failed'); }
      }
    }
    return result;
  }

  private restoreWriterEpoch() {
    if (this.writerLease) this.setMeta('postgres.writer-epoch', this.writerLease.epoch);
  }

  private verifyWriterLease(database: PostgresDatabase, lease: PostgresWriterLease) {
    const status = database.query<{ valid: boolean }>(`
      SELECT EXISTS (
        SELECT 1 FROM meta WHERE key = 'postgres.writer-epoch' AND value = $1
      ) AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_locks
        WHERE pid = $2 AND locktype = 'advisory' AND granted AND objsubid = 2 AND mode = 'ExclusiveLock'
          AND database = (SELECT oid FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database())
          AND classid = (pg_catalog.hashtext(pg_catalog.current_database())::bigint & 4294967295)::oid
          AND objid = (pg_catalog.hashtext('madar-writer:' || $3::text)::bigint & 4294967295)::oid
      ) AS valid
    `, [lease.epoch, lease.pid, database.schema]).rows[0];
    if (!status?.valid) throw new BusinessWriteError(503, 'فقد الخادم ملكية الكتابة. حدّث حالة النظام قبل الحفظ.', 'DATABASE_LEASE_LOST');
  }

  afterCommit(effect: () => void) {
    if (this.transactionDepth) this.afterCommitCallbacks.push(effect);
    else effect();
  }

  private closeDispatchers() {
    this.dispatchers.forEach(dispatcher => dispatcher.close());
    this.dispatchers.clear();
  }

  async dispatchBusiness<K extends keyof Operations>(request: PostgresWork<K>) {
    const result = await this.maintenance.background(async () => {
      if (this.target.engine !== 'postgresql' || !this.postgresUrl || !this.writerLease || this.mode.businessWorker || this.postgresWriterLost) {
        throw new DatabaseMaintenanceBusy('PostgreSQL business writer is unavailable');
      }
      const name = 'job' in request ? request.job === 'housekeeping' ? 'housekeeping' : 'scheduled' : 'business';
      let dispatcher = this.dispatchers.get(name);
      if (!dispatcher) {
        dispatcher = new PostgresBusinessDispatcher({
          schema: this.target.schema, connectionString: this.postgresUrl, dataDir: this.dataDir,
          databaseId: this.dbId, writerLease: this.writerLease, storedSecrets: this.secretsOptions,
        });
        this.dispatchers.set(name, dispatcher);
      }
      const output = await dispatcher.dispatch(request);
      if (output.collections.length) this.referenceRows.clear();
      return output;
    });
    if (!result) throw new DatabaseMaintenanceBusy('Database maintenance');
    return result;
  }

  /** Serialize lease and entity writes across processes on the same PostgreSQL database. */
  serializeEditLock(id: string): void {
    if (this.engine === 'postgresql') this.db.prepare('SELECT pg_advisory_xact_lock(hashtext(?))').get('madar:edit:' + id);
  }

  /** Acquire the entity's advisory lock and load both the target row and active editLock in one compact-sync query. */
  lockAndReadSyncTarget(collection: CollectionName, id: string, editLockId?: string): { current: EntityRow | null; editLock: EntityRow | null | undefined } {
    const loadEditLock = collection !== 'editLocks' && !!editLockId;
    if (this.experimentalTaskSync && this.db instanceof PostgresDatabase) {
      const { rows } = this.db.query<RawEntityRow & { row_kind: string }>(`
        WITH lock_guard AS MATERIALIZED (
          SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext($3::text)) AS locked
          WHERE $3::text IS NOT NULL
        ),
        gate AS MATERIALIZED (
          SELECT count(*) AS n FROM lock_guard
        )
        SELECT r.row_kind, r.collection, r.id, r.data, r.position, r.version, r.rev, r.deleted
        FROM gate g
        CROSS JOIN LATERAL (
          SELECT 'target'::text AS row_kind, collection, id, data, position, version, rev, deleted
          FROM entities WHERE g.n >= 0 AND collection = $1 AND id = $2 AND deleted = 0
          UNION ALL
          SELECT 'lock'::text AS row_kind, collection, id, data, position, version, rev, deleted
          FROM entities WHERE g.n >= 0 AND $4::text IS NOT NULL AND collection = 'editLocks' AND id = $4::text AND deleted = 0
        ) AS r
      `, [collection, id, editLockId ? 'madar:edit:' + editLockId : null, loadEditLock ? editLockId! : null]);
      let current: EntityRow | null = null;
      let editLock: EntityRow | null | undefined = loadEditLock ? null : undefined;
      for (const row of rows) {
        if (row.row_kind === 'target') current = this.decodeEntityRow(row);
        else if (row.row_kind === 'lock') editLock = this.decodeEntityRow(row);
      }
      return { current, editLock };
    }
    if (editLockId) this.serializeEditLock(editLockId);
    return { current: this.getRow(collection, id), editLock: undefined };
  }

  get postgresSchema(): string | undefined {
    return this.target.engine === 'postgresql' ? this.target.schema : undefined;
  }

  get postgresWriterLost(): boolean {
    return this.connection instanceof PostgresDatabase && !this.connection.open;
  }

  isHealthy(): boolean {
    try {
      return (this.db.prepare('SELECT 1 AS ok').get() as { ok: number }).ok === 1;
    } catch {
      return false;
    }
  }

  // --- Change sequence -----------------------------------------------------

  currentRev(): number {
    return Number((this.db.prepare(`SELECT value FROM meta WHERE key = 'rev'`).get() as { value: string }).value);
  }

  stageSyncResponseMetadata(markers: { rev: number; dbId: string }) {
    this.stagedSyncMetadata = markers;
  }

  clearStagedSyncMetadata() {
    this.stagedSyncMetadata = undefined;
  }

  /** Read the committed revision and database identity together for the sync
   * response. No metadata from before the asynchronous write is reused. */
  syncResponseMetadata(): { rev: number; dbId: string } {
    if (this.stagedSyncMetadata) {
      const staged = this.stagedSyncMetadata;
      this.stagedSyncMetadata = undefined;
      return staged;
    }
    if (this.engine !== 'postgresql') return { rev: this.currentRev(), dbId: this.dbId };
    const row = this.db.prepare(`SELECT value AS rev, (SELECT value FROM meta WHERE key = 'db_id') AS db_id
      FROM meta WHERE key = 'rev'`).get() as { rev: string; db_id: string | null };
    // Preserve the existing lazy identity creation for older databases.
    const dbId = row.db_id && this.storedSecrets.decodeMeta('db_id', row.db_id);
    return { rev: Number(row.rev), dbId: dbId || this.dbId };
  }

  private nextRev(): number {
    const row = this.db.prepare(`UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'rev' RETURNING value`).get() as {
      value: string | number;
    };
    return Number(row.value);
  }

  tombstoneFloor(): number {
    return Number((this.db.prepare(`SELECT value FROM meta WHERE key = 'tombstone_floor'`).get() as { value: string }).value);
  }

  /** Removes every row of a collection that is no longer part of the product. */
  dropRetiredCollection(collection: string) {
    this.txLeaseVerified = false;
    this.stagedSyncMetadata = undefined;
    if (collection === 'settings') this.txSettingsRaw = undefined;
    else if (collection === 'roles') this.txRolesRaw = undefined;
    if (collection === 'users' || collection === 'settings' || collection === 'roles') {
      this.prefetchedSyncAccess = undefined;
      this.prefetchedBusinessActor = undefined;
    }
    return this.db.prepare('DELETE FROM entities WHERE collection = ?').run(collection).changes;
  }

  /** Stable identity of this database file (lets clients detect several copies behind one address). */
  get dbId(): string {
    let id = this.getMeta('db_id');
    if (!id) {
      id = crypto.randomUUID();
      this.setMeta('db_id', id);
    }
    return id;
  }

  hasStoredSecretsEncryption(): boolean { return this.storedSecrets.encrypted; }

  /** Read immutable attempt facts only through the exact canonical request scope binding. */
  readAiUsageFacts(scope: string, limit: number): { request_id: string; attempt_id: string; fact: string | null }[] {
    return this.db.prepare(`
      SELECT r.request_id, f.attempt_id, CASE WHEN length(f.fact) <= 2048 THEN f.fact END AS fact
        FROM ai_usage_request_scopes r
        JOIN ai_usage_attempt_facts f ON f.request_id = r.request_id
       WHERE r.scope = ?
       LIMIT ?
    `).all(scope, limit) as { request_id: string; attempt_id: string; fact: string | null }[];
  }

  /** Organization-wide aggregate for the settings administrator. Never return individual usage or identity data. */
  readAiUsageUsdTotals(from: number, now: number) {
    const limit = 20_000;
    // Use the retention index for both states. Large months report a partial sum.
    const rows = this.db.prepare(`
      SELECT attempt_id, request_id, occurred_at, state, CASE WHEN length(fact) <= 2048 THEN fact END AS fact
        FROM ai_usage_attempt_facts
       WHERE state IN ('reserved', 'settled') AND occurred_at BETWEEN ? AND ?
       ORDER BY state DESC, occurred_at DESC, attempt_id DESC LIMIT ?
    `).all(from, now, limit + 1) as {
      attempt_id: string; request_id: string; occurred_at: number | string; state: string; fact: string | null;
    }[];
    let incomplete = rows.length > limit || !!this.db.prepare(`SELECT 1 FROM ai_usage_attempt_facts
      WHERE state IN ('reserved', 'settled') AND occurred_at IS NULL LIMIT 1`).get();
    if (rows.length > limit) rows.pop();
    let known = 0n;
    let unknown = 0;
    for (const row of rows) {
      let attempt: AiUsageAttempt | null = null;
      try {
        const raw = row.fact && JSON.parse(row.fact);
        if (raw) attempt = canonicalAiUsageAttempt(raw);
      } catch { /* A damaged fact leaves the total incomplete. */ }
      if (!attempt || attempt.attemptId !== row.attempt_id || attempt.requestId !== row.request_id ||
          attempt.at !== Number(row.occurred_at) || (row.state === 'reserved' && attempt.cost.kind !== 'unknown')) {
        incomplete = true;
        unknown++;
      } else if (attempt.cost.kind === 'unknown' || attempt.cost.currency !== 'USD') unknown++;
      else known += parseAiMoney(attempt.cost.amount)!;
    }
    return { known, unknown, incomplete };
  }

  /** Oldest day still guaranteed complete in reports; null means retention has not pruned anything. */
  getAiUsageRetentionFloor(): number | null {
    const raw = this.getMeta('ai_usage_retention_floor');
    if (raw === null) return null;
    const floor = Number(raw);
    if (!Number.isSafeInteger(floor) || floor < 0 || floor > 8_640_000_000_000_000) throw new Error('Invalid AI usage retention floor');
    return floor;
  }

  /**
   * Delete a bounded batch of expired, settled detail facts only. In-flight reservations,
   * request-key receipts and the independent daily/monthly admission ledgers are untouched.
   * The floor makes out-of-retention report windows unavailable instead of silently incomplete.
   */
  pruneAiUsageAttempts(retentionDays: number, now = Date.now(), batchSize = 250) {
    if (!Number.isSafeInteger(retentionDays) || retentionDays < 32 || retentionDays > 3650 ||
        !Number.isSafeInteger(now) || now < 0 || now > 8_640_000_000_000_000 ||
        !Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 1000) {
      throw new Error('Invalid AI usage retention policy');
    }
    const day = 86_400_000;
    const cutoff = now - retentionDays * day;
    const floor = Date.parse(new Date(cutoff).toISOString().slice(0, 10) + 'T00:00:00.000Z');
    const started = performance.now();
    const apply = () => {
      const selected = this.db.prepare(`SELECT attempt_id, request_id FROM ai_usage_attempt_facts
        WHERE state = 'settled' AND occurred_at IS NOT NULL AND occurred_at < ?
        ORDER BY occurred_at, attempt_id LIMIT ?`).all(floor, batchSize + 1) as { attempt_id: string; request_id: string }[];
      const expired = selected.slice(0, batchSize);
      let deleted = 0;
      if (expired.length) {
        const ids = expired.map(row => row.attempt_id);
        deleted = this.db.prepare(`DELETE FROM ai_usage_attempt_facts WHERE state = 'settled' AND occurred_at < ?
          AND attempt_id IN (${ids.map(() => '?').join(',')})`).run(floor, ...ids).changes;
        const requestIds = [...new Set(expired.map(row => row.request_id))];
        this.db.prepare(`DELETE FROM ai_usage_request_scopes WHERE request_id IN (${requestIds.map(() => '?').join(',')})
          AND NOT EXISTS (SELECT 1 FROM ai_usage_attempt_facts f WHERE f.request_id = ai_usage_request_scopes.request_id)`)
          .run(...requestIds);
      }
      const previousFloor = this.getAiUsageRetentionFloor();
      const coverageFloor = Math.max(previousFloor ?? 0, floor);
      if (previousFloor !== coverageFloor) this.setMeta('ai_usage_retention_floor', String(coverageFloor));
      return { deleted, remainingEligible: selected.length > batchSize, coverageFloor,
        elapsedMs: Math.max(0, Math.round((performance.now() - started) * 100) / 100) };
    };
    return this.transactionDepth ? apply() : this.transaction(apply);
  }

  /** Window the immutable ledger inside the database before returning capped rows.
   * The canonical scope's final two elements are the station and department at admission.
   */
  async readAiAdminUsageFacts(stationId: string, departmentId: string, from: number, until: number, limit: number) {
    const suffix = ',' + JSON.stringify([stationId, departmentId]).slice(1);
    const timestamp = this.engine === 'postgresql' ? `
      CASE WHEN length(f.fact) <= 2048 AND pg_catalog.pg_input_is_valid(f.fact, 'jsonb') THEN
        CASE WHEN jsonb_typeof(f.fact::jsonb -> 'at') = 'number' AND
          (f.fact::jsonb ->> 'at') ~ '^[0-9]{1,16}$' THEN (f.fact::jsonb ->> 'at')::bigint END
      END` : `
      CASE WHEN length(f.fact) <= 2048 AND json_valid(f.fact) THEN
        CASE WHEN json_type(f.fact, '$.at') = 'integer' THEN json_extract(f.fact, '$.at') END
      END`;
    // An undatable in-scope fact prevents a complete total, so return it for validation.
    const sql = `
      WITH window_source AS (
        SELECT r.scope, r.request_id, f.attempt_id, f.state,
          CASE WHEN length(f.fact) <= 2048 THEN f.fact END AS fact, ${timestamp} AS at
          FROM ai_usage_request_scopes r
          JOIN ai_usage_attempt_facts f ON f.request_id = r.request_id
         WHERE substr(r.scope, length(r.scope) - length(?) + 1) = ?
      )
      SELECT scope, request_id, attempt_id, state, fact FROM window_source
       WHERE at IS NULL OR at < 0 OR at > 8640000000000000 OR (at >= ? AND at < ?)
       LIMIT ?
    `;
    type Fact = { scope: string; request_id: string; attempt_id: string; fact: string | null; state: string };
    const args = [suffix, suffix, from, until, limit];
    return this.engine === 'postgresql'
      ? this.readSnapshot(session => session.all<Fact>(sql, ...args), 1500)
      : this.db.prepare(sql).all(...args) as Fact[];
  }

  /** Cursor contains opaque workspace keys only. No chat content leaves this storage boundary. */
  workspaceThreadKeyPage(after: string, limit: number): string[] {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid thread page');
    const prefix = 'aiWorkspace:thread:';
    const rows = this.db.prepare('SELECT key FROM meta WHERE key > ? AND key < ? ORDER BY key ASC LIMIT ?')
      .all(after.startsWith(prefix) ? after : prefix, 'aiWorkspace:thread;', limit) as { key: string }[];
    return rows.map(row => row.key);
  }

  listMetadataWithPrefix(prefix: string, limit?: number): { key: string; value: string }[] {
    const end = prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);
    const sql = 'SELECT key, value FROM meta WHERE key >= ? AND key < ?' + (limit === undefined ? '' : ' ORDER BY key ASC LIMIT ?');
    const rows = this.db.prepare(sql).all(...(limit === undefined ? [prefix, end] : [prefix, end, limit])) as { key: string; value: string }[];
    return rows.filter(row => row.key !== AI_VAULT_CREDENTIALS)
      .map(row => ({ key: row.key, value: this.storedSecrets.decodeMeta(row.key, row.value) }));
  }

  getMeta(key: string): string | null {
    if (key === AI_VAULT_CREDENTIALS) return null;
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? this.storedSecrets.decodeMeta(key, row.value) : null;
  }

  /** Read metadata while holding its write lock until the surrounding transaction ends. */
  lockMeta(key: string, initialValue?: string): string | null {
    if (key === AI_VAULT_CREDENTIALS) {
      if (initialValue !== undefined) throw new Error('Reserved metadata key');
      return null;
    }
    const row = (initialValue === undefined
      ? this.db.prepare('UPDATE meta SET value = value WHERE key = ? RETURNING value').get(key)
      : this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = meta.value RETURNING value')
        .get(key, this.storedSecrets.encodeMeta(key, initialValue))) as { value: string } | undefined;
    return row ? this.storedSecrets.decodeMeta(key, row.value) : null;
  }

  setMeta(key: string, value: string) {
    this.txLeaseVerified = false;
    this.stagedSyncMetadata = undefined;
    this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, this.storedSecrets.encodeMeta(key, value));
  }

  deleteMeta(key: string) {
    if (key === AI_VAULT_CREDENTIALS) throw new Error('Reserved metadata key');
    this.stagedSyncMetadata = undefined;
    this.db.prepare('DELETE FROM meta WHERE key = ?').run(key);
  }

  /** Vault-only capability. The caller must already hold the paired registry lock. */
  [readAiVaultEnvelope]<T>(use: (plain: string | null) => T): T {
    if (!this.transactionDepth) throw new Error('AI vault reads require a transaction');
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(AI_VAULT_CREDENTIALS) as { value: string } | undefined;
    return use(row ? this.storedSecrets.openAiVault(row.value).value : null);
  }

  /** Vault-only capability. The caller must already hold the paired registry lock. */
  [mutateAiVaultEnvelope](replace: (plain: string | null) => string): void {
    const next = this[readAiVaultEnvelope](replace);
    this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(AI_VAULT_CREDENTIALS, this.storedSecrets.sealAiVault(next));
  }

  pruneExpiringMetadata(prefix: string, now: string) {
    if (AI_VAULT_CREDENTIALS.startsWith(prefix)) throw new Error('Reserved metadata prefix');
    if (this.db instanceof PostgresDatabase) {
      this.db.query(`DELETE FROM meta WHERE left(key, length($1)) = $1 AND
        CASE WHEN left(key, length($1)) = $1 THEN value::jsonb ->> 'expiresAt' END <= $2`, [prefix, now]);
      return;
    }
    this.db.prepare("DELETE FROM meta WHERE key GLOB ? AND json_extract(value, '$.expiresAt') <= ?").run(prefix + '*', now);
  }

  // --- Entities ------------------------------------------------------------

  getRow(collection: CollectionName, id: string, includeDeleted = false): EntityRow | null {
    if (this.transactionDepth > 0 && this.experimentalTaskSync && !includeDeleted &&
        collection === 'settings' && id === 'singleton' && this.txSettingsRaw !== undefined) {
      return this.txSettingsRaw ? this.decodeEntityRow(this.txSettingsRaw) : null;
    }
    const raw = this.db.prepare('SELECT * FROM entities WHERE collection = ? AND id = ?').get(collection, id) as RawEntityRow | undefined;
    if (!raw || (raw.deleted && !includeDeleted)) return null;
    return this.decodeEntityRow(raw);
  }

  /** One snapshot per check. The writer takes its own after acquiring the session lock. */
  syncAccessRows(userId: string) {
    if (this.prefetchedSyncAccess && this.prefetchedSyncAccess.userId === userId) {
      const access = this.prefetchedSyncAccess.access;
      this.prefetchedSyncAccess = undefined;
      return access;
    }
    const raw = this.db.prepare(`
      SELECT collection, id, data, position, version, rev, deleted,
        (SELECT must_change_password FROM user_credentials WHERE user_id = ?) AS must_change_password
      FROM (
        SELECT collection, id, data, position, version, rev, deleted FROM entities WHERE collection = 'users' AND id = ? AND deleted = 0
        UNION ALL SELECT collection, id, data, position, version, rev, deleted FROM entities WHERE collection = 'settings' AND id = 'singleton' AND deleted = 0
        UNION ALL SELECT collection, id, data, position, version, rev, deleted FROM entities WHERE collection = 'roles' AND deleted = 0
      ) AS access_rows
      ORDER BY position, id`).all(userId, userId) as (RawEntityRow & { must_change_password: number | null })[];
    const rows = raw.map(this.decodeEntityRow);
    return {
      user: rows.find(row => row.c === 'users')?.d,
      settings: rows.find(row => row.c === 'settings')?.d,
      roles: rows.filter(row => row.c === 'roles').map(row => row.d),
      mustChangePassword: Boolean(raw[0]?.must_change_password),
    };
  }

  clearPrefetchedSyncSession() {
    this.prefetchedSyncAccess = undefined;
  }

  private decodeSyncActorRows(rows: Array<{
    session_id: string;
    session_user_id: string;
    session_created_at: string;
    session_expires_at: string;
    session_last_seen_at: string;
    must_change_password: number | null;
    collection: string | null;
    id: string | null;
    data: string | null;
    position: number | null;
    version: number | null;
    rev: number | null;
    deleted: number | null;
  }>, cacheTxSnapshot: boolean) {
    if (!rows.length) {
      return { session: null, mustChangePassword: false, user: undefined, settings: undefined, roles: [] as any[] };
    }
    const first = rows[0];
    const session: SessionRecord = {
      id: first.session_id,
      userId: first.session_user_id,
      createdAt: first.session_created_at,
      expiresAt: first.session_expires_at,
      lastSeenAt: first.session_last_seen_at,
    };
    let userRaw: RawEntityRow | undefined;
    let settingsRaw: RawEntityRow | undefined;
    const rolesRaw: RawEntityRow[] = [];
    for (const row of rows) {
      if (row.collection === null) continue;
      const entityRaw: RawEntityRow = {
        collection: row.collection,
        id: row.id!,
        data: row.data!,
        position: row.position!,
        version: row.version!,
        rev: row.rev!,
        deleted: row.deleted!,
      };
      if (row.collection === 'users') userRaw = entityRaw;
      else if (row.collection === 'settings') settingsRaw = entityRaw;
      else if (row.collection === 'roles') rolesRaw.push(entityRaw);
    }
    if (cacheTxSnapshot && this.transactionDepth > 0 && this.experimentalTaskSync) {
      this.txSettingsRaw = settingsRaw ?? null;
      this.txRolesRaw = rolesRaw;
    }
    return {
      session,
      mustChangePassword: Boolean(first.must_change_password),
      user: userRaw ? this.decodeEntityRow(userRaw).d : undefined,
      settings: settingsRaw ? this.decodeEntityRow(settingsRaw).d : undefined,
      roles: rolesRaw.map(raw => this.decodeEntityRow(raw).d),
    };
  }

  /** Fetch session, credentials flag, user, settings, and roles in one PostgreSQL round trip for compact HTTP sync. */
  prefetchSyncSession(sessionId: string): SessionRecord | null {
    this.prefetchedSyncAccess = undefined;
    if (!(this.db instanceof PostgresDatabase)) return this.getSession(sessionId);
    const { rows } = this.db.query<Parameters<NewsroomDatabase['decodeSyncActorRows']>[0][number]>(`
      WITH sess AS MATERIALIZED (
        SELECT id, user_id, created_at, expires_at, last_seen_at
        FROM sessions WHERE id = $1
      ),
      cred AS (
        SELECT must_change_password FROM user_credentials
        WHERE user_id = (SELECT user_id FROM sess)
      ),
      profile AS (
        SELECT collection, id, data, position, version, rev, deleted
        FROM entities WHERE collection = 'users' AND id = (SELECT user_id FROM sess) AND deleted = 0
        UNION ALL
        SELECT collection, id, data, position, version, rev, deleted
        FROM entities WHERE collection = 'settings' AND id = 'singleton' AND deleted = 0
        UNION ALL
        SELECT collection, id, data, position, version, rev, deleted
        FROM entities WHERE collection = 'roles' AND deleted = 0
      )
      SELECT
        s.id AS session_id, s.user_id AS session_user_id, s.created_at AS session_created_at,
        s.expires_at AS session_expires_at, s.last_seen_at AS session_last_seen_at,
        (SELECT must_change_password FROM cred) AS must_change_password,
        p.collection, p.id, p.data, p.position, p.version, p.rev, p.deleted
      FROM sess s
      LEFT JOIN profile p ON TRUE
      ORDER BY p.position ASC, p.id ASC
    `, [sessionId]);
    if (!rows.length) return null;
    const decoded = this.decodeSyncActorRows(rows, false);
    if (!decoded.session) return null;
    this.prefetchedSyncAccess = {
      userId: decoded.session.userId,
      access: {
        user: decoded.user,
        settings: decoded.settings,
        roles: decoded.roles,
        mustChangePassword: decoded.mustChangePassword,
      },
    };
    return decoded.session;
  }

  private static readonly BUSINESS_SYNC_ACTOR_SQL = `
    WITH locked_session AS MATERIALIZED (
      SELECT id, user_id, created_at, expires_at, last_seen_at
      FROM sessions WHERE id = $1 FOR SHARE
    ),
    cred AS (
      SELECT must_change_password FROM user_credentials WHERE user_id = $2
    ),
    profile AS (
      SELECT collection, id, data, position, version, rev, deleted
      FROM entities WHERE collection = 'users' AND id = $2 AND deleted = 0
      UNION ALL
      SELECT collection, id, data, position, version, rev, deleted
      FROM entities WHERE collection = 'settings' AND id = 'singleton' AND deleted = 0
      UNION ALL
      SELECT collection, id, data, position, version, rev, deleted
      FROM entities WHERE collection = 'roles' AND deleted = 0
    )
    SELECT
      s.id AS session_id, s.user_id AS session_user_id, s.created_at AS session_created_at,
      s.expires_at AS session_expires_at, s.last_seen_at AS session_last_seen_at,
      (SELECT must_change_password FROM cred) AS must_change_password,
      p.collection, p.id, p.data, p.position, p.version, p.rev, p.deleted
    FROM locked_session s
    LEFT JOIN profile p ON TRUE
    ORDER BY p.position ASC, p.id ASC
  `;

  /** Lock the session row FOR SHARE and load credentials flag, user, settings, and roles in one PostgreSQL round trip. */
  readBusinessSyncActor(sessionId: string, userId: string) {
    if (!(this.db instanceof PostgresDatabase)) {
      throw new Error('readBusinessSyncActor requires PostgreSQL');
    }
    let rows: Parameters<NewsroomDatabase['decodeSyncActorRows']>[0];
    if (this.prefetchedBusinessActor &&
        this.prefetchedBusinessActor.sessionId === sessionId &&
        this.prefetchedBusinessActor.userId === userId) {
      rows = this.prefetchedBusinessActor.rows;
      this.prefetchedBusinessActor = undefined;
    } else {
      rows = this.db.query<Parameters<NewsroomDatabase['decodeSyncActorRows']>[0][number]>(
        NewsroomDatabase.BUSINESS_SYNC_ACTOR_SQL,
        [sessionId, userId],
      ).rows;
    }
    return this.decodeSyncActorRows(rows, true);
  }

  listCollection(collection: CollectionName, opts: { limit?: number } = {}): EntityRow[] {
    if (this.transactionDepth > 0 && this.experimentalTaskSync) {
      if (collection === 'roles' && this.txRolesRaw !== undefined) {
        const slice = opts.limit !== undefined ? this.txRolesRaw.slice(0, opts.limit) : this.txRolesRaw;
        return slice.map(this.decodeEntityRow);
      }
      if (collection === 'settings' && this.txSettingsRaw !== undefined) {
        if (!this.txSettingsRaw || opts.limit === 0) return [];
        return [this.decodeEntityRow(this.txSettingsRaw)];
      }
    }
    const sql = `SELECT * FROM entities WHERE collection = ? AND deleted = 0 ORDER BY position ASC, id ASC${opts.limit ? ' LIMIT ?' : ''}`;
    const stmt = this.db.prepare(sql);
    const rows = (opts.limit ? stmt.all(collection, opts.limit) : stmt.all(collection)) as RawEntityRow[];
    return rows.map(this.decodeEntityRow);
  }

  listEditorialIdeaRows(domain: string, userId: string, limit: number, team?: { stationId: string; departmentId: string }): EntityRow[] {
    const owner = "json_extract(data, '$.ownerId')";
    const scope = team ? `${owner} <> ? AND json_extract(data, '$.visibility') = 'team'
      AND json_extract(data, '$.stationId') = ? AND json_extract(data, '$.departmentId') = ?` : `${owner} = ?`;
    const values = team ? [domain, userId, team.stationId, team.departmentId, limit] : [domain, userId, limit];
    const rows = this.db.prepare(`SELECT * FROM entities WHERE collection = 'editorialIdeas' AND deleted = 0
      AND json_extract(data, '$.domain') = ? AND ${scope} ORDER BY position, id LIMIT ?`).all(...values) as RawEntityRow[];
    return rows.map(this.decodeEntityRow);
  }

  /** Narrow assigned-only searches before fetching. Full rows still pass the caller's read policy. */
  listTaskLauncherCandidates(assigneeId?: string, witness?: TaskLauncherWitnessSink): EntityRow[] {
    const database = this.db;
    if (assigneeId === undefined || !(database instanceof PostgresDatabase)) return this.listCollection('tasks');
    if (!witness) return database.query<RawEntityRow>(assignedTaskLauncherCandidatesSql, [assigneeId]).rows.map(this.decodeEntityRow);
    const generation = this.generation;
    const schema = database.schema;
    const rows = database.query<RawEntityRow & { pilot_revision: string | null; pilot_db_id: string | null }>(
      assignedTaskLauncherWitnessSql, [assigneeId]).rows;
    // Unavailable evidence, including a genuinely empty candidate set, leaves
    // the canonical rows intact. Witness extraction never retries its SQL.
    try {
      const first = rows[0];
      if (first?.pilot_revision && /^(0|[1-9][0-9]*)$/.test(first.pilot_revision) && first.pilot_db_id &&
          schema && this.generation === generation && rows.every(row => row.pilot_revision === first.pilot_revision && row.pilot_db_id === first.pilot_db_id)) {
        const dbId = this.storedSecrets.decodeMeta('db_id', first.pilot_db_id);
        if (dbId) witness({ schema, generation, revision: first.pilot_revision, dbId });
      }
    } catch { /* The canonical projection does not depend on shadow evidence. */ }
    return rows.map(this.decodeEntityRow);
  }

  workLogEntriesForFocusField(focusId: string): EntityRow[] {
    const postgres = this.db instanceof PostgresDatabase;
    const match = postgres ? "(data::jsonb -> 'workFocusIds') @> ?::jsonb" :
      "json_type(data, '$.workFocusIds') = 'array' AND EXISTS (SELECT 1 FROM json_each(data, '$.workFocusIds') focus WHERE focus.value = ?)";
    const rows = this.db.prepare("SELECT * FROM entities WHERE collection = 'workLogEntries' AND deleted = 0 AND " + match +
      ' ORDER BY position, id').all(postgres ? JSON.stringify([focusId]) : focusId) as RawEntityRow[];
    return rows.map(this.decodeEntityRow);
  }

  workLogEntriesForFocusSources(sourceIds: string[]): EntityRow[] {
    const ids = [...new Set(sourceIds)];
    const expression = this.db instanceof PostgresDatabase ? "(data::json -> 'source' ->> 'id')" : "json_extract(data, '$.source.id')";
    const found: EntityRow[] = [];
    for (let offset = 0; offset < ids.length; offset += 500) {
      const chunk = ids.slice(offset, offset + 500);
      const sql = "SELECT * FROM entities WHERE collection = 'workLogEntries' AND deleted = 0 AND " + expression +
        ' IN (' + chunk.map(() => '?').join(',') + ') ORDER BY position, id';
      const rows = this.db.prepare(sql).all(...chunk) as RawEntityRow[];
      found.push(...rows.map(this.decodeEntityRow));
    }
    return found;
  }

  async previousProgrammeEpisodeIds(programId: string, beforeDate: string) {
    const broadcast = "json_extract(data, '$.broadcastDate')";
    const sql = `SELECT id FROM entities WHERE collection = 'episodes' AND deleted = 0
      AND json_extract(data, '$.programId') = ? AND ${broadcast} < ?
      ORDER BY ${broadcast} DESC, id LIMIT 48`;
    type Reference = { id: string };
    const rows = this.engine === 'postgresql'
      ? await this.readSnapshot(session => session.all<Reference>(sql, programId, beforeDate), 600)
      : this.db.prepare(sql).all(programId, beforeDate) as Reference[];
    return rows.map(row => row.id);
  }

  listBroadcastDates(collection: 'episodes' | 'bulletins', first: string, last: string): EntityRow[] {
    const day = collection === 'episodes' ? "json_extract(data, '$.broadcastDate')" : "json_extract(data, '$.date')";
    const rows = this.db.prepare(`SELECT * FROM entities
      WHERE collection = ? AND deleted = 0 AND ${day} >= ? AND ${day} <= ?`).all(collection, first, last + 'T23:59:59.999Z') as RawEntityRow[];
    return rows.map(this.decodeEntityRow);
  }

  listBulletinsForDates(first: string, last: string): EntityRow[] {
    const rows = this.db.prepare(`SELECT * FROM entities
      WHERE collection = 'bulletins' AND deleted = 0 AND json_extract(data, '$.date') IN (?, ?)
      AND json_extract(data, '$.status') = 'PLANNING'`).all(first, last) as RawEntityRow[];
    return rows.map(this.decodeEntityRow);
  }

  listBulletinStories(bulletinId: string): EntityRow[] {
    const rows = this.db.prepare(`SELECT * FROM entities
      WHERE collection = 'bulletinStories' AND deleted = 0 AND json_extract(data, '$.bulletinId') = ?
      ORDER BY position, id`).all(bulletinId) as RawEntityRow[];
    return rows.map(this.decodeEntityRow);
  }

  listAuditEntriesForTarget(entity: string, id: string, limit: number): EntityRow[] {
    const rows = this.db.prepare(`SELECT * FROM entities
      WHERE collection = 'auditLogs' AND deleted = 0
        AND json_extract(data, '$.targetEntity') = ? AND json_extract(data, '$.targetId') = ?
      ORDER BY position, id LIMIT ?`).all(entity, id, limit) as RawEntityRow[];
    return rows.map(this.decodeEntityRow);
  }

  listCgHistory(filter: { stationId: string; actor: string | null; stationActivity: number;
    category: string | null; from: string | null; to: string | null; limit: number; offset: number }) {
    const category = this.engine === 'postgresql' ? "(data::json -> 'cgHistory' ->> 'category')" : "json_extract(data, '$.cgHistory.category')";
    const rows = this.db.prepare(`SELECT * FROM entities
      WHERE collection = 'auditLogs' AND deleted = 0 AND json_extract(data, '$.actionType') = 'CG_COMMAND'
      AND json_extract(data, '$.stationId') = @stationId AND ${category} IS NOT NULL
      AND (CAST(@actor AS TEXT) IS NULL OR json_extract(data, '$.userId') = @actor
        OR (@stationActivity = 1 AND json_extract(data, '$.severity') <> 'SECURITY'))
      AND (CAST(@category AS TEXT) IS NULL OR ${category} = @category)
      AND (CAST(@from AS TEXT) IS NULL OR json_extract(data, '$.timestamp') >= @from)
      AND (CAST(@to AS TEXT) IS NULL OR json_extract(data, '$.timestamp') <= @to)
      ORDER BY json_extract(data, '$.timestamp') DESC, id DESC LIMIT @limit OFFSET @offset`).all(filter) as RawEntityRow[];
    return rows.map(this.decodeEntityRow);
  }

  listSessionAudit(userIds: readonly string[], limit: number, offset: number) {
    if (!userIds.length) return { items: [], total: 0 };
    const ids = this.engine === 'postgresql'
      ? 'SELECT value FROM jsonb_array_elements_text(CAST(@userIds AS jsonb))'
      : 'SELECT value FROM json_each(@userIds)';
    const actions = ADMIN_SESSION_ACTIONS.map(action => "'" + action + "'").join(', ');
    const rows = this.db.prepare(`
      WITH events AS (
        SELECT id, position, json_extract(data, '$.targetId') AS user_id,
          json_extract(data, '$.userId') AS actor_id, json_extract(data, '$.userName') AS actor_name,
          COALESCE(json_extract(data, '$.actionType'), json_extract(data, '$.action')) AS action,
          COALESCE(json_extract(data, '$.timestamp'), json_extract(data, '$.createdAt')) AS at
        FROM entities
        WHERE collection = 'auditLogs' AND deleted = 0 AND json_extract(data, '$.targetEntity') = 'USER'
          AND json_extract(data, '$.targetId') IN (${ids})
      ), matching AS (
        SELECT * FROM events WHERE action IN (${actions}) AND at IS NOT NULL
      ), page AS (
        SELECT * FROM matching ORDER BY at DESC, position, id LIMIT @limit OFFSET @offset
      )
      SELECT page.*, totals.total FROM (SELECT COUNT(*) AS total FROM matching) AS totals
      LEFT JOIN page ON 1 = 1 ORDER BY page.at DESC, page.position, page.id
    `).all({ userIds: JSON.stringify(userIds), limit, offset }) as {
      id: string | null; user_id: string; actor_id: string | null; actor_name: string | null;
      action: AdminSessionAction; at: string; total: number | string;
    }[];
    return {
      total: Number(rows[0]?.total ?? 0),
      items: rows.flatMap(row => row.id === null ? [] : [{
        id: row.id, userId: row.user_id, actorId: row.actor_id, actorName: row.actor_name, action: row.action, at: row.at,
      }]),
    };
  }

  listWorkLogEntriesWithField(departmentId: string, templateId: string, fieldId: string): EntityRow[] {
    const rows = this.db.prepare(`SELECT e.* FROM work_log_field_index f
      JOIN entities e ON e.collection = 'workLogEntries' AND e.id = f.entry_id AND e.deleted = 0
      WHERE f.department_id = ? AND f.template_id = ? AND f.field_id = ?
      ORDER BY e.position, e.id`).all(departmentId, templateId, fieldId) as RawEntityRow[];
    return rows.map(this.decodeEntityRow);
  }

  private static readonly JSON_FIELD_PREDICATES: Record<'categoryId' | 'sourceId' | 'typeId', {
    expr: string;
    index: string;
    indexedCollections: readonly CollectionName[];
    predicate: string;
  }> = {
    categoryId: {
      expr: "json_extract(data, '$.categoryId')",
      index: 'idx_entities_category_id',
      indexedCollections: ['news', 'stories'],
      predicate: "collection IN ('news', 'stories')",
    },
    sourceId: {
      expr: "json_extract(data, '$.sourceId')",
      index: 'idx_entities_source_id',
      indexedCollections: ['news', 'wires'],
      predicate: "collection IN ('news', 'wires')",
    },
    typeId: {
      expr: "json_extract(data, '$.typeId')",
      index: 'idx_entities_program_type_id',
      indexedCollections: ['programs'],
      predicate: "collection = 'programs'",
    },
  };

  /** Fetches live bookings for a single resource via idx_bookings_resource_window. */
  listBookingsForResource(resourceId: string, limit = -1): EntityRow[] {
    const rows = this.db.prepare(`SELECT * FROM entities INDEXED BY idx_bookings_resource_window
      WHERE collection = 'bookings' AND deleted = 0 AND json_extract(data, '$.resourceId') = ?
      ORDER BY position ASC, id ASC${limit < 0 ? '' : ' LIMIT ?'}`).all(...(limit < 0 ? [resourceId] : [resourceId, limit])) as RawEntityRow[];
    return rows.map(this.decodeEntityRow);
  }

  /** Restricts conflict candidates in SQL; timestamps may contain different UTC offsets. */
  listBookingConflicts(booking: { id: string; resourceId: string; start: string; end: string; status?: string; deletedAt?: string }, assigneeId?: string): EntityRow[] {
    if (booking.deletedAt || booking.status === 'CANCELLED') return [];
    const start = this.engine === 'postgresql' ? "CAST(json_extract(data, '$.start') AS timestamptz)" : "julianday(json_extract(data, '$.start'))";
    const end = this.engine === 'postgresql' ? "CAST(json_extract(data, '$.end') AS timestamptz)" : "julianday(json_extract(data, '$.end'))";
    const parameter = this.engine === 'postgresql' ? 'CAST(? AS timestamptz)' : 'julianday(?)';
    const key = assigneeId ? "json_extract(data, '$.assigneeId')" : "json_extract(data, '$.resourceId')";
    const rows = this.db.prepare(`SELECT * FROM entities ${assigneeId ? '' : 'INDEXED BY idx_bookings_resource_window'}
      WHERE collection = 'bookings' AND deleted = 0 AND ${key} = ?
        AND id <> ? AND NULLIF(json_extract(data, '$.deletedAt'), '') IS NULL
        AND COALESCE(json_extract(data, '$.status'), '') <> 'CANCELLED'
        AND ${start} < ${parameter} AND ${end} > ${parameter}
      ORDER BY position ASC, id ASC`).all(assigneeId || booking.resourceId, booking.id, booking.end, booking.start) as RawEntityRow[];
    return rows.map(this.decodeEntityRow);
  }

  /** Fetches live rows matching an allowlisted JSON foreign-key field without scanning the collection. */
  listByJsonField(collection: CollectionName, field: 'categoryId' | 'sourceId' | 'typeId', value: string): EntityRow[] {
    const spec = NewsroomDatabase.JSON_FIELD_PREDICATES[field];
    if (!spec) throw new Error(`Unsupported indexed JSON field: ${String(field)}`);
    const useIndex = spec.indexedCollections.includes(collection);
    const rows = (useIndex
      ? this.db.prepare(`SELECT * FROM entities INDEXED BY ${spec.index}
          WHERE ${spec.predicate} AND collection = ? AND deleted = 0 AND ${spec.expr} = ?`).all(collection, value)
      : this.db.prepare(`SELECT * FROM entities
          WHERE collection = ? AND deleted = 0 AND ${spec.expr} = ?`).all(collection, value)) as RawEntityRow[];
    return rows.map(this.decodeEntityRow);
  }

  /** Include restorable rows. Narrow the scan in SQL before inspecting embedded references. */
  hasTrashReference(collections: readonly CollectionName[], id: string, matches: (data: Record<string, unknown>) => boolean): boolean {
    if (!collections.length) return false;
    const query = this.db.prepare(`SELECT id, collection, data FROM entities WHERE collection IN (${collections.map(() => '?').join(',')})
      AND deleted = 0 AND instr(data, ?) > 0 AND (collection > ? OR (collection = ? AND id > ?))
      ORDER BY collection, id LIMIT 50`);
    let cursor = { collection: '', id: '' };
    for (;;) {
      const rows = query.all(...collections, JSON.stringify(id), cursor.collection, cursor.collection, cursor.id) as
        { id: string; collection: string; data: string }[];
      if (rows.some(row => matches(JSON.parse(row.data)))) return true;
      if (rows.length < 50) return false;
      cursor = rows[rows.length - 1];
    }
  }

  listTrashPageAfter(collections: readonly CollectionName[], after: TrashPagePosition | null, limit: number,
    order: 'newest' | 'oldest' = 'newest') {
    if (collections.length === 0) return [];
    const date = "deleted_at";
    const scope = collections.map(() => '?').join(', ');
    const comparison = order === 'oldest' ? '>' : '<';
    const cursor = after ? `AND (${date} ${comparison} ? OR (${date} = ? AND (collection > ? OR (collection = ? AND id > ?))))` : '';
    const values = after ? [after.deletedAt, after.deletedAt, after.collection, after.collection, after.id] : [];
    const rows = this.db.prepare(`SELECT *, ${date} AS trashed_at FROM entities
      WHERE collection IN (${scope}) AND deleted = 0 AND ${date} IS NOT NULL ${cursor}
      ORDER BY trashed_at ${order === 'oldest' ? 'ASC' : 'DESC'}, collection ASC, id ASC LIMIT ?`)
      .all(...collections, ...values, limit) as (RawEntityRow & { trashed_at: string })[];
    return rows.map(row => ({ row: this.decodeEntityRow(row), deletedAt: row.trashed_at }));
  }

  listScheduledNews(): EntityRow[] {
    const rows = this.db.prepare(`SELECT * FROM entities
      WHERE collection = 'news' AND deleted = 0 AND json_extract(data, '$.status') = 'SCHEDULED'
      ORDER BY position ASC, id ASC`).all() as RawEntityRow[];
    return rows.map(this.decodeEntityRow);
  }

  listDueBulletinMediaReviews(now: string): EntityRow[] {
    const postgres = this.db instanceof PostgresDatabase;
    const state = postgres ? "(data::json #>> '{mediaReview,state}')" : "json_extract(data, '$.mediaReview.state')";
    const deadline = postgres ? "(data::json #>> '{mediaReview,deadlineAt}')" : "json_extract(data, '$.mediaReview.deadlineAt')";
    const rows = this.db.prepare(`SELECT * FROM entities
      WHERE collection = 'bulletinStories' AND deleted = 0 AND json_extract(data, '$.deletedAt') IS NULL
        AND ${state} = 'PREVIEW' AND ${deadline} <= ? ORDER BY ${deadline}, id LIMIT 100`).all(now) as RawEntityRow[];
    return rows.map(this.decodeEntityRow);
  }

  /** A bounded keyset page that stays stable when newer rows are inserted. */
  listCollectionPageAfter(collection: CollectionName, after: CollectionPagePosition | null, limit: number): EntityRow[] {
    const where = after ? 'AND (position > ? OR (position = ? AND id > ?))' : '';
    const values = after
      ? [collection, after.position, after.position, after.id, limit]
      : [collection, limit];
    const rows = this.db.prepare(`SELECT * FROM entities WHERE collection = ? AND deleted = 0 ${where}
      ORDER BY position ASC, id ASC LIMIT ?`).all(...values) as RawEntityRow[];
    return rows.map(this.decodeEntityRow);
  }

  /** Bounded raw page candidates, collected in one PostgreSQL snapshot for a cold bootstrap. */
  async bootstrapPageCandidates(rev: number, collections: readonly CollectionName[], limit: number) {
    const raw = await this.readSnapshot(async session => {
      const [snapshot] = await session.all<{ value: string }>("SELECT value FROM meta WHERE key = 'rev'");
      if (Number(snapshot?.value) !== rev) return null;
      return session.all<RawEntityRow>(`
        SELECT page.*
        FROM unnest(CAST(@collections AS text[])) AS requested(collection)
        CROSS JOIN LATERAL (
          SELECT e.* FROM entities AS e
          WHERE e.collection = requested.collection AND e.deleted = 0
          ORDER BY e.position, e.id
          LIMIT @limit
        ) AS page
        ORDER BY page.collection, page.position, page.id
      `, { collections, limit });
    });
    // Names are resolved against current reference data. Discard a stale snapshot before decoding.
    if (!raw || this.currentRev() !== rev) return null;
    return raw.map(this.decodeEntityRow);
  }

  /** News still in the working set: unfinished work, or settled work touched since `sinceIso`. */
  listActiveNews(sinceIso: string): { rows: EntityRow[]; nextCutoff?: string } {
    const rows = this.db
      .prepare(
        `SELECT * FROM entities WHERE collection = 'news' AND deleted = 0
           AND (COALESCE(json_extract(data, '$.status'), '') NOT IN (${SETTLED_SQL}) OR updated_at >= ?)
         ORDER BY position ASC`
      )
      .all(sinceIso) as (RawEntityRow & { updated_at: string })[];
    let nextCutoff: string | undefined;
    const active = rows.map(raw => {
      const row = this.decodeEntityRow(raw);
      if (SETTLED_NEWS_STATUSES.some(status => status === row.d?.status) &&
          (!nextCutoff || raw.updated_at < nextCutoff)) nextCutoff = raw.updated_at;
      return row;
    });
    return { rows: active, nextCutoff };
  }

  /** Settled news untouched since `beforeIso`, newest first, optionally filtered by text. */
  searchNewsArchive(beforeIso: string, query: string, limit: number, offset: number, filters: NewsArchiveFilters = {}) {
    const q = query.trim();
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const textFilter = q
      ? `AND (json_extract(data, '$.title') LIKE @like ESCAPE '\\' OR json_extract(data, '$.summary') LIKE @like ESCAPE '\\' OR json_extract(data, '$.content') LIKE @like ESCAPE '\\')`
      : '';
    const where = `${ARCHIVE_FILTER} AND updated_at < @before ${textFilter} ${archiveScopeSql(filters)}`;
    const params = { before: beforeIso, like, limit, offset, ...filters, ...archiveScopeParameters(filters) };
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM entities AS e INDEXED BY idx_news_archive_updated WHERE ${where}`).get(params) as { n: number }).n;
    const rows = this.db
      .prepare(`SELECT id, data, updated_at FROM entities AS e INDEXED BY idx_news_archive_updated WHERE ${where} ORDER BY updated_at DESC, id LIMIT @limit OFFSET @offset`)
      .all(params) as { id: string; data: string; updated_at: string }[];
    const items = rows.map((r) => {
      const d = this.resolveCurrentNames('news', JSON.parse(r.data));
      return {
        id: r.id,
        title: d.title || '',
        summary: d.summary || '',
        status: d.status,
        categoryName: d.categoryName || '',
        authorName: d.authorName || '',
        publishDate: d.publishDate || null,
        updatedAt: r.updated_at,
      };
    });
    return { total, items };
  }

  private nativeTaskLauncherFixture?: NativeTaskLauncherFixture;

  private indexedTaskSearchPool() {
    const schema = this.postgresSchema;
    if (!this.readPool || !this.postgresUrl || !schema || this.maintenance.paused) return;
    // Keep the ordinary archive/report read pool available during search bursts.
    return this.indexedTaskPool ??= new PostgresReadPool(
      this.postgresUrl, schema, indexedTaskLauncherConcurrency + 1, indexedTaskLauncherConcurrency,
      { reuseSql: true, batchSetup: true, prepare: taskLauncherIdentityStatements },
    );
  }

  async attestProductionTaskSearch(config: AppConfig): Promise<ProductionTaskSearch | undefined> {
    const mode = config.indexedTaskSearchServing;
    const schema = this.postgresSchema;
    const reader = this.readPool;
    if (!config.isProduction || mode.mode === 'off' || this.engine !== 'postgresql' || !schema || !reader ||
        this.maintenance.paused || productionTaskSearchStopped(config.dataDir)) return;
    const generation = this.generation;
    const current = () => this.engine === 'postgresql' && this.postgresSchema === schema &&
      this.generation === generation && this.readPool === reader && !this.maintenance.paused;
    try {
      const rows = await this.readSnapshot(session => session.all<{
        schema: string; db_id: string; definition: string; relation: string;
      }>(`SELECT current_schema() AS schema,(SELECT value FROM meta WHERE key='db_id') AS db_id,
          pg_get_indexdef(i.indexrelid) AS definition, format('%I.%I', ns.nspname, t.relname) AS relation
        FROM pg_index i JOIN pg_class n ON n.oid=i.indexrelid JOIN pg_class t ON t.oid=i.indrelid
        JOIN pg_namespace ns ON ns.oid=t.relnamespace
        WHERE i.indrelid='entities'::regclass AND ns.nspname=current_schema() AND n.relname=?
          AND i.indisready AND i.indisvalid AND i.indislive AND NOT pg_is_in_recovery()
          AND current_setting('server_version_num')::integer / 10000=19`, assignedTaskSearchIndexName), 1200);
      const evidence = rows.length === 1 ? rows[0] : undefined;
      if (!evidence || evidence.schema !== schema || !evidence.db_id || !current() ||
          assignedTaskSearchIndexFingerprint(evidence.definition, evidence.relation) !== postgres19IndexDefinitionSha256) return;
      return createProductionTaskSearch(mode, evidence.db_id, generation, current, config.dataDir);
    } catch { return; } // No DDL or startup failure; retain the canonical service.
  }

  async authenticateIndexedTaskSearch(sessionId: string, userId: string, databaseId: string, admit?: () => Promise<boolean>, productionServing = false) {
    const pool = this.indexedTaskSearchPool();
    if (!pool) return null;
    const generation = this.generation;
    const isCurrentGeneration = () => this.indexedTaskPool === pool && this.generation === generation && !this.maintenance.paused;
    const admitted = await pool.read(session => readIndexedTaskLauncherAuth(session, {
      sessionId, userId, databaseId, isCurrentGeneration,
    }, productionServing), 1_200, admit);
    return admitted && isCurrentGeneration() ? { ...admitted, generation } : null;
  }

  indexedTaskLauncherSource(): NativeTaskLauncherFixture | undefined {
    const schema = this.postgresSchema;
    const generation = this.generation;
    const pool = this.indexedTaskSearchPool();
    if (!schema || !pool) return;
    return {
      schema, generation,
      isCurrent: () => this.indexedTaskPool === pool && this.generation === generation && !this.maintenance.paused,
      readBefore: (read, deadlineAt, admit) => pool.readBefore(read, deadlineAt, admit),
    };
  }

  async attestNativeTaskLauncherFixture(
    mode: Readonly<{ isTest: boolean; isProduction: boolean }>, url: string, attest: () => Promise<void>,
  ): Promise<NativeTaskLauncherFixture> {
    const source = this.readPool;
    const schema = this.postgresSchema;
    if (!mode.isTest || mode.isProduction || !source || !schema || !/^madar_test_[a-f0-9]{12}$/.test(schema) ||
        !url.startsWith('postgresql://agent@127.0.0.1:') || url !== this.postgresUrl)
      throw new Error('Native task launcher requires an owned test fixture');
    const generation = this.generation;
    await attest();
    const sameSource = () => this.generation === generation && this.readPool === source && !this.maintenance.paused;
    if (!sameSource()) throw new Error('Native task launcher fixture source changed');
    const current = (): boolean => sameSource() && this.nativeTaskLauncherFixture === fixture;
    const fixture: NativeTaskLauncherFixture = Object.freeze({
      schema, generation, isCurrent: current,
      readBefore: <T>(read: (session: AsyncReadSession) => Promise<T>, deadlineAt: number) => {
        if (!current()) return {
          result: Promise.reject<T>(new Error('Native task launcher fixture source changed')), drained: Promise.resolve(),
        };
        const work = source.readBefore(read, deadlineAt);
        return { ...work, result: work.result.then(value => {
          if (!current()) throw new Error('Native task launcher fixture source changed');
          return value;
        }) };
      },
    });
    this.nativeTaskLauncherFixture = fixture;
    return fixture;
  }

  ownsNativeTaskLauncherFixture(fixture: NativeTaskLauncherFixture): boolean {
    return this.nativeTaskLauncherFixture === fixture && fixture.isCurrent();
  }

  private async readSnapshot<T>(read: (session: AsyncReadSession) => Promise<T>, timeoutMs?: number): Promise<T> {
    const reader = this.readPool;
    const generation = this.generation;
    if (!reader) throw new Error('مجمع قراءة البيانات غير متاح');
    const result = await reader.read(read, timeoutMs);
    if (this.readPool !== reader || this.generation !== generation) throw new Error('تغيرت قاعدة البيانات أثناء القراءة؛ أعد تحميل النتائج');
    return result;
  }

  async searchNewsArchiveAsync(beforeIso: string, query: string, limit: number, offset: number, filters: NewsArchiveFilters = {}) {
    if (!this.readPool) return this.searchNewsArchive(beforeIso, query, limit, offset, filters);
    return this.readSnapshot(async session => {
    const q = query.trim();
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const textFilter = q
      ? `AND (json_extract(data, '$.title') LIKE @like ESCAPE '\\' OR json_extract(data, '$.summary') LIKE @like ESCAPE '\\' OR json_extract(data, '$.content') LIKE @like ESCAPE '\\')`
      : '';
    const where = `${ARCHIVE_FILTER} AND updated_at < @before ${textFilter} ${archiveScopeSql(filters)}`;
    const params = { before: beforeIso, like, limit, offset, ...filters, ...archiveScopeParameters(filters) };
    const total = (await session.all<{ n: number }>(`SELECT COUNT(*) AS n FROM entities AS e INDEXED BY idx_news_archive_updated WHERE ${where}`, params))[0].n;
    const rows = await session.all<{ id: string; data: string; updated_at: string }>(`SELECT id, data, updated_at FROM entities AS e INDEXED BY idx_news_archive_updated WHERE ${where} ORDER BY updated_at DESC, id LIMIT @limit OFFSET @offset`, params);
    const refRows = rows.length
      ? await session.all<{ collection: string; id: string; data: string }>(`SELECT collection, id, data FROM entities WHERE collection IN ('users', 'categories', 'sources') AND deleted = 0`)
      : [];
    const refMap = new Map<string, any>();
    for (const ref of refRows) refMap.set(`${ref.collection}:${ref.id}`, JSON.parse(ref.data));
    const items = rows.map((r) => {
      const d = resolveReferenceNames('news', JSON.parse(r.data), (target, id) => refMap.get(`${target}:${id}`));
      return {
        id: r.id,
        title: d.title || '',
        summary: d.summary || '',
        status: d.status,
        categoryName: d.categoryName || '',
        authorName: d.authorName || '',
        publishDate: d.publishDate || null,
        updatedAt: r.updated_at,
      };
    });
    return { total, items };
    });
  }


  async rankNewsArchiveAsync(before: string, query: string, match: string, limit: number, offset: number, filters: NewsArchiveFilters = {}) {
    if (!this.readPool) return this.rankNewsArchive(before, query, match, limit, offset, filters);
    return this.readSnapshot(session => rankPostgresArchiveAsync(session, query, archiveScopeSql(filters), { before, ...filters, ...archiveScopeParameters(filters) }, limit, offset));
  }

  async archiveVocabularyAsync(before: string): Promise<Vocabulary> {
    if (!this.readPool) return this.archiveVocabulary(before);
    return this.readSnapshot(async session => {
      const rows = await session.all<{ words: string }>(`SELECT json_array(json_extract(data, '$.title'), json_extract(data, '$.summary'), json_extract(data, '$.keywords')) AS words
        FROM entities INDEXED BY idx_news_archive_updated WHERE ${ARCHIVE_FILTER} AND updated_at < ?`, before);
      const words = rows.flatMap(({ words }) => (JSON.parse(words) as (string | string[] | null)[]).flat().filter((word): word is string => typeof word === 'string'));
      return buildVocabulary(words);
    });
  }

  rankNewsArchive(before: string, query: string, match: string, limit: number, offset: number, filters: NewsArchiveFilters = {}) {
    if (this.db instanceof PostgresDatabase) {
      return rankPostgresArchive(this.db, query, archiveScopeSql(filters), { before, ...filters, ...archiveScopeParameters(filters) }, limit, offset);
    }
    const from = match
      ? 'news_archive_fts JOIN news_archive_index AS a ON a.key = news_archive_fts.rowid'
      : 'news_archive_index AS a';
    const row = this.db.prepare(`
      WITH ranked AS MATERIALIZED (
        SELECT e.id, e.updated_at, nrcs_archive_rank(@query, a.prepared) AS score
        FROM ${from} JOIN entities AS e ON e.collection = 'news' AND e.id = a.id
        WHERE e.updated_at < @before ${match ? 'AND news_archive_fts MATCH @match' : ''} ${archiveScopeSql(filters)}
      )
      SELECT (SELECT COUNT(*) FROM ranked WHERE score IS NOT NULL) AS total,
        (SELECT json_group_array(json_object('id', page.id, 'data', e.data, 'updatedAt', page.updated_at)
                 ORDER BY page.score DESC, page.updated_at DESC, page.id)
         FROM (
           SELECT id, updated_at, score FROM ranked WHERE score IS NOT NULL
           ORDER BY score DESC, updated_at DESC, id LIMIT @limit OFFSET @offset
         ) AS page JOIN entities AS e ON e.collection = 'news' AND e.id = page.id) AS items
    `).get({ before, query, match, limit, offset, ...filters, ...archiveScopeParameters(filters) }) as { total: number; items: string };
    const items = JSON.parse(row.items) as { id: string; data: string; updatedAt: string }[];
    return { total: row.total, items: items.map(({ id, data, updatedAt }) => ({ id, d: JSON.parse(data), updatedAt })) };
  }

  archiveVocabulary(before: string): Vocabulary {
    const revision = this.currentRev();
    const cached = this.archiveVocabularyCache;
    if (cached?.revision === revision) {
      if (before === cached.before) return cached.vocabulary;
      const [from, to] = [before, cached.before].sort();
      const crossed = this.db.prepare(`
        SELECT 1 FROM entities INDEXED BY idx_news_archive_updated
        WHERE ${ARCHIVE_FILTER} AND updated_at >= ? AND updated_at < ? LIMIT 1
      `).get(from, to);
      if (!crossed) {
        cached.before = before;
        return cached.vocabulary;
      }
    }
    const rows = this.db.prepare(`
      SELECT json_array(json_extract(data, '$.title'), json_extract(data, '$.summary'), json_extract(data, '$.keywords')) AS words
      FROM entities INDEXED BY idx_news_archive_updated WHERE ${ARCHIVE_FILTER} AND updated_at < ?
    `).all(before) as { words: string }[];
    const words = rows.flatMap(({ words }) => (JSON.parse(words) as (string | string[] | null)[]).flat().filter((word): word is string => typeof word === 'string'));
    const vocabulary = buildVocabulary(words);
    this.archiveVocabularyCache = { revision, before, vocabulary };
    return vocabulary;
  }

  newsReportGroups(since?: string, until?: string) {
    const revision = this.currentRev();
    const cutoff = JSON.stringify([since, until]);
    const cache = this.newsReportCache;
    if (cache.revision !== revision) {
      cache.revision = revision;
      cache.periods.clear();
    }
    const cached = cache.periods.get(cutoff);
    if (cached) return cached;

    // Only the unfiltered groups are shared. The report service applies each reader's scope.
    const groups = this.db.prepare(`
      ${this.newsReportSource()}
      SELECT station_id AS "stationId", category_id AS "categoryId", status, COUNT(*) AS total,
        COUNT(CASE WHEN duration_ms >= 0 THEN 1 END) AS "approvalCount",
        COALESCE(SUM(CASE WHEN duration_ms >= 0 THEN duration_ms END), 0) AS "approvalMs"
      FROM report_news GROUP BY station_id, category_id, status
    `).all({ since: since ?? null, until: until ?? null }) as NewsReportGroup[];
    if (cache.periods.size >= 8) cache.periods.delete(cache.periods.keys().next().value!);
    cache.periods.set(cutoff, groups);
    return groups;
  }

  private newsReportSource() {
    const calendarDay = this.engine === 'postgresql' ? 'madar_julianday' : 'julianday';
    return `WITH report_news AS (
      SELECT n.id, json_extract(n.data, '$.title') AS title, json_extract(n.data, '$.summary') AS summary,
        COALESCE(NULLIF(json_extract(n.data, '$.updatedAt'), ''), json_extract(n.data, '$.createdAt')) AS report_updated_at,
        json_extract(u.data, '$.stationId') AS station_id,
        json_extract(n.data, '$.categoryId') AS category_id, json_extract(n.data, '$.status') AS status,
        ROUND((${calendarDay}(json_extract(n.data, '$.approvedAt')) - ${calendarDay}(json_extract(n.data, '$.createdAt'))) * 86400000) AS duration_ms
      FROM entities AS n
      LEFT JOIN entities AS u ON u.collection = 'users' AND u.deleted = 0 AND u.id = json_extract(n.data, '$.authorId')
      WHERE n.collection = 'news' AND n.deleted = 0 AND COALESCE(json_extract(n.data, '$.deletedAt'), '') = ''
        AND (CAST(@since AS TEXT) IS NULL OR ${calendarDay}(COALESCE(NULLIF(json_extract(n.data, '$.updatedAt'), ''), json_extract(n.data, '$.createdAt'))) >= ${calendarDay}(@since))
        AND (CAST(@until AS TEXT) IS NULL OR ${calendarDay}(COALESCE(NULLIF(json_extract(n.data, '$.updatedAt'), ''), json_extract(n.data, '$.createdAt'))) < ${calendarDay}(@until))
    )`;
  }

  newsReportRecords(filters: { since?: string; until?: string; stations: (string | null)[]; category: string; status: string; offset: number; limit: number }) {
    const postgres = this.engine === 'postgresql';
    const inScope = postgres ? 'jsonb_array_elements_text(CAST(@stations AS jsonb)) WHERE value IS NOT DISTINCT FROM station_id'
      : 'json_each(@stations) WHERE value IS station_id';
    const calendarDay = postgres ? 'madar_julianday' : 'julianday';
    return this.db.prepare(`${this.newsReportSource()}
      SELECT id, title, substr(summary, 1, 400) AS summary, report_updated_at AS "updatedAt", station_id AS "stationId", status
      FROM report_news
      WHERE EXISTS (SELECT 1 FROM ${inScope})
        AND (@category = 'ALL' OR category_id = @category)
        AND (@status = 'ALL' OR status = @status)
      ORDER BY ${calendarDay}(report_updated_at) DESC${postgres ? ' NULLS LAST' : ''}, id LIMIT @limit OFFSET @offset
    `).all({ ...filters, since: filters.since ?? null, until: filters.until ?? null, stations: JSON.stringify(filters.stations) });
  }

  countCollection(collection: CollectionName): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM entities WHERE collection = ? AND deleted = 0').get(collection) as { n: number }).n;
  }

  /** Smallest / largest position in a collection, used to place new rows at either end. */
  positionBounds(collection: CollectionName): { min: number; max: number } {
    const r = this.db
      .prepare('SELECT MIN(position) AS min, MAX(position) AS max FROM entities WHERE collection = ? AND deleted = 0')
      .get(collection) as { min: number | null; max: number | null };
    return { min: r.min ?? 0, max: r.max ?? 0 };
  }

  positionMin(collection: CollectionName): number {
    const r = this.db
      .prepare('SELECT position FROM entities WHERE collection = ? AND deleted = 0 ORDER BY position ASC LIMIT 1')
      .get(collection) as { position: number } | undefined;
    return r?.position ?? 0;
  }

  positionMax(collection: CollectionName): number {
    const r = this.db
      .prepare('SELECT position FROM entities WHERE collection = ? AND deleted = 0 ORDER BY position DESC LIMIT 1')
      .get(collection) as { position: number } | undefined;
    return r?.position ?? 0;
  }

  changesSince(sinceRev: number, limit: number, throughRev = Number.MAX_SAFE_INTEGER): { rows: EntityRow[]; truncated: boolean } {
    const raws = this.db
      .prepare('SELECT * FROM entities WHERE rev > ? AND rev <= ? ORDER BY rev ASC LIMIT ?')
      .all(sinceRev, throughRev, limit + 1) as RawEntityRow[];
    const truncated = raws.length > limit;
    return {
      rows: raws.slice(0, limit).filter((r) => isCollectionName(r.collection)).map(this.decodeEntityRow),
      truncated,
    };
  }

  rollbackEditorialRows(since: number, through: number) {
    return this.db.prepare(`SELECT collection, id, deleted, rev, updated_at AS changedAt FROM entities
      WHERE rev > ? AND rev <= ? AND collection IN ('news','programs','episodes','bulletins','bulletinStories')
      ORDER BY rev DESC, collection, id LIMIT 101`).all(since, through) as
      { collection: string; id: string; deleted: number; rev: number; changedAt: string }[];
  }

  rollbackImpact(since: number, through: number) {
    return this.db.prepare(`SELECT collection, COUNT(*) AS count, SUM(deleted) AS deleted FROM entities
      WHERE rev > ? AND rev <= ? GROUP BY collection ORDER BY collection`).all(since, through) as
      { collection: string; count: number; deleted: number }[];
  }

  /** Include tombstones. A notification through a known revision must match changesSince's upper bound. */
  changedCollectionsSince(revision: number, throughRev?: number): CollectionName[] {
    const sql = `SELECT DISTINCT collection FROM entities WHERE rev > ?${throughRev === undefined ? '' : ' AND rev <= ?'} ORDER BY collection`;
    const params = throughRev === undefined ? [revision] : [revision, throughRev];
    return (this.db.prepare(sql).all(...params) as { collection: string }[])
      .map(row => row.collection).filter(isCollectionName);
  }

  /** Only called under the writer's revision lock. The upper bound matters on
   * imported databases whose historical rows may have higher revision numbers. */
  indexedSyncChanges(before: number, options?: { includeDbId?: boolean; commit?: boolean }): { revision: number; collections: CollectionName[]; dbId?: string } {
    if (!this.experimentalTaskSync || !(this.db instanceof PostgresDatabase) || !this.transactionDepth) {
      throw new Error('Expected an active indexed sync transaction');
    }
    const includeDbId = options?.includeDbId === true;
    const shouldCommit = options?.commit === true && this.transactionDepth === 1;
    const lease = this.mode.businessWorker;
    if (lease) {
      const selectDbId = includeDbId ? ", (SELECT value FROM meta WHERE key = 'db_id') AS db_id" : '';
      const { rows } = this.db.query<{ rev: string; valid: boolean; db_id?: string | null; collection: string | null }>(`
        WITH head AS MATERIALIZED (
          SELECT
            value::bigint AS rev,
            (
              EXISTS (SELECT 1 FROM meta WHERE key = 'postgres.writer-epoch' AND value = $2)
              AND EXISTS (
                SELECT 1 FROM pg_catalog.pg_locks
                WHERE pid = $3 AND locktype = 'advisory' AND granted AND objsubid = 2 AND mode = 'ExclusiveLock'
                  AND database = (SELECT oid FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database())
                  AND classid = (pg_catalog.hashtext(pg_catalog.current_database())::bigint & 4294967295)::oid
                  AND objid = (pg_catalog.hashtext('madar-writer:' || $4::text)::bigint & 4294967295)::oid
              )
            ) AS valid${selectDbId}
          FROM meta WHERE key = 'rev'
        )
        SELECT head.rev::text AS rev, head.valid AS valid${includeDbId ? ', head.db_id AS db_id' : ''}, delta.collection
        FROM head
        LEFT JOIN (
          SELECT DISTINCT collection FROM entities WHERE rev > $1 AND rev <= (SELECT rev FROM head)
        ) AS delta ON TRUE
        ORDER BY delta.collection
      `, [before, lease.epoch, lease.pid, this.db.schema], undefined, false, shouldCommit ? { commitIfValid: true } : undefined);
      if (!rows.length) throw new Error('Missing database revision');
      if (!rows[0].valid) throw new BusinessWriteError(503, 'فقد الخادم ملكية الكتابة. حدّث حالة النظام قبل الحفظ.', 'DATABASE_LEASE_LOST');
      if (shouldCommit && !this.db.committedInTransaction) throw new Error('PostgreSQL rolled back the transaction');
      this.txLeaseVerified = true;
      const dbId = includeDbId && rows[0].db_id ? this.storedSecrets.decodeMeta('db_id', rows[0].db_id) : undefined;
      return {
        revision: Number(rows[0].rev),
        collections: rows.map(row => row.collection)
          .filter((value): value is CollectionName => value !== null && isCollectionName(value)),
        ...(dbId ? { dbId } : {}),
      };
    }
    const selectDbId = includeDbId ? ", (SELECT value FROM meta WHERE key = 'db_id') AS db_id" : '';
    const { rows } = this.db.query<{ rev: string; valid?: boolean; db_id?: string | null; collection: string | null }>(`
      WITH head AS MATERIALIZED (
        SELECT value::bigint AS rev${shouldCommit ? ', true AS valid' : ''}${selectDbId} FROM meta WHERE key = 'rev'
      )
      SELECT head.rev::text AS rev${shouldCommit ? ', head.valid AS valid' : ''}${includeDbId ? ', head.db_id AS db_id' : ''}, delta.collection
      FROM head LEFT JOIN (
        SELECT DISTINCT collection FROM entities WHERE rev > $1 AND rev <= (SELECT rev FROM head)
      ) AS delta ON TRUE ORDER BY delta.collection
    `, [before], undefined, false, shouldCommit ? { commitIfValid: true } : undefined);
    if (!rows.length) throw new Error('Missing database revision');
    if (shouldCommit && !this.db.committedInTransaction) throw new Error('PostgreSQL rolled back the transaction');
    const dbId = includeDbId && rows[0].db_id ? this.storedSecrets.decodeMeta('db_id', rows[0].db_id) : undefined;
    return {
      revision: Number(rows[0].rev),
      collections: rows.map(row => row.collection)
        .filter((value): value is CollectionName => value !== null && isCollectionName(value)),
      ...(dbId ? { dbId } : {}),
    };
  }

  collectionChangesSince(collection: CollectionName, sinceRev: number, limit: number): { rev: number; row: EntityRow }[] {
    return (
      this.db
        .prepare('SELECT * FROM entities WHERE collection = ? AND rev > ? AND deleted = 0 ORDER BY rev ASC LIMIT ?')
        .all(collection, sinceRev, limit) as RawEntityRow[]
    ).map((raw) => ({ rev: raw.rev, row: this.decodeEntityRow(raw) }));
  }

  private postgresWriteContext() {
    const connection = this.db;
    return connection instanceof PostgresDatabase && connection.open && this.writePool
      ? { schema: connection.schema, writer: this.writePool }
      : undefined;
  }

  /** Record an admission together with the caller's quota and idempotency receipt. */
  reserveAiUsageAttempt(attempt: AiUsageAttempt) {
    const fact = canonicalAiUsageAttempt(attempt);
    if (!this.transactionDepth || !fact || fact.outcome !== 'unknown' || fact.cost.kind !== 'unknown' ||
        fact.classification !== undefined || Object.keys(fact.usage).length) throw new Error('Invalid AI usage admission');
    this.db.prepare('INSERT INTO ai_usage_request_scopes (request_id, scope) VALUES (?, ?)')
      .run(fact.requestId, aiUsageRequestScope(fact));
    this.db.prepare('INSERT INTO ai_usage_attempt_facts (attempt_id, request_id, fact, state, occurred_at) VALUES (?, ?, ?, ?, ?)')
      .run(fact.attemptId, fact.requestId, JSON.stringify(fact), 'reserved', fact.at);
    return { dbId: this.dbId, floor: this.getMeta('tombstone_floor') ?? '0', generation: this.generation };
  }

  /** Record one observation. Timeouts or ambiguous sends retain their unresolved reservation. */
  async settleAiUsageAttempt(fence: AiUsageReservationFence, reserved: AiUsageAttempt,
    completed: Pick<AiUsageAttempt, 'outcome' | 'usage' | 'cost' | 'latencyMs' | 'classification'>,
    settleMonetary?: () => void,
  ) {
    const previous = canonicalAiUsageAttempt(reserved);
    const next = canonicalAiUsageAttempt({ ...reserved, ...completed });
    const state = next?.outcome === 'unknown' ? 'reserved' : 'settled';
    if (!previous || !next || previous.classification !== undefined ||
        (state === 'reserved' && (!next.classification || next.cost.kind !== 'unknown' || Object.keys(next.usage).length))) {
      throw new Error('Invalid AI usage outcome');
    }
    if (this.generation !== fence.generation || this.dbId !== fence.dbId) return false;
    const context = settleMonetary ? undefined : this.postgresWriteContext();
    const schema = context ? '"' + context.schema + '".' : '';
    const update = `UPDATE ${schema}ai_usage_attempt_facts SET fact = @next, state = @state
      WHERE attempt_id = @attemptId AND request_id = @requestId AND state = 'reserved' AND fact = @previous
        AND (SELECT value FROM ${schema}meta WHERE key = 'db_id') = @dbId
        AND COALESCE((SELECT value FROM ${schema}meta WHERE key = 'tombstone_floor'), '0') = @floor
      RETURNING attempt_id`;
    const args = { attemptId: reserved.attemptId, requestId: reserved.requestId, dbId: fence.dbId, floor: fence.floor,
      previous: JSON.stringify(previous), next: JSON.stringify(next), state };
    if (settleMonetary) return this.transaction(() => {
      const written = !!this.db.prepare(update).get(args);
      if (written && state === 'settled') settleMonetary();
      return written;
    });
    return context ? !!await context.writer.command(update, args) : !!this.db.prepare(update).get(args);
  }

  /** Compare the authorization snapshot and publish the revision and row in one PostgreSQL command. */
  async commitPersonalMutation(expectedRev: number, mutation: PersonalMutation, actorId: string, sessionId: string) {
    const context = this.postgresWriteContext();
    if (!context) throw new Error('PostgreSQL writer is unavailable');
    const { writer } = context;
    const schema = `"${context.schema}"`;
    const row = await writer.command<RawEntityRow>(`
      WITH revision AS (
        UPDATE ${schema}.meta SET value = ((value::bigint) + 1)::text
        WHERE key = 'rev' AND value = @revision AND EXISTS (
          SELECT 1 FROM ${schema}.sessions
          WHERE id = @sessionId AND user_id = @actorId AND expires_at > @now
        ) AND NOT EXISTS (
          SELECT 1 FROM ${schema}.user_credentials WHERE user_id = @actorId AND must_change_password <> 0
        )
        RETURNING value::bigint AS rev
      )
      INSERT INTO ${schema}.entities AS stored (collection, id, data, position, version, rev, deleted, created_at, updated_at, updated_by)
        SELECT @collection, @id, CAST(@data AS jsonb), CAST(@position AS double precision), 1, revision.rev, CAST(@deleted AS smallint), @now, @now, @actorId FROM revision WHERE true
        ON CONFLICT (collection, id) DO UPDATE SET
          data = CASE WHEN excluded.deleted = 1 THEN stored.data ELSE excluded.data END,
          position = excluded.position, version = stored.version + 1, rev = excluded.rev,
          deleted = excluded.deleted, updated_at = excluded.updated_at, updated_by = excluded.updated_by
        RETURNING collection, id, data::text, position, version, rev, deleted, updated_at
    `, { ...mutation, revision: String(expectedRev), actorId, sessionId, now: new Date().toISOString(),
      data: JSON.stringify(mutation.data), deleted: mutation.deleted ? 1 : 0 });
    if (!row) return null;
    return toEntityRow({ ...row, version: Number(row.version) });
  }

  /** Experimental receipt, immediately after the canonical task write in its transaction. */
  recordTaskBlockedTransition(row: EntityRow, stationId: string, actorId: string, occurredAt: string) {
    if (!this.transactionDepth || row.c !== 'tasks') throw new Error('Task blocked ledger requires a task write transaction');
    // The stored task revision, not the database's moving head, is the receipt identity.
    this.db.prepare(`
      INSERT INTO task_blocked_ledger(version, task_id, task_version, station_id, actor_id, occurred_at)
      SELECT rev, id, version, ?, ?, ? FROM entities
      WHERE collection = 'tasks' AND id = ? AND version = ? AND deleted = 0
      ON CONFLICT(version) DO NOTHING
    `).run(stationId, actorId, occurredAt, row.id, row.v);
    // Keep the latest transition evidence. The automation queue has its own durable copy.
    this.db.prepare(`DELETE FROM task_blocked_ledger WHERE version <
      (SELECT version FROM task_blocked_ledger ORDER BY version DESC LIMIT 1 OFFSET 1023)`).run();
  }

  /** Exact internal transition read; the transaction caller owns authorization. */
  getTaskBlockedTransition(eventId: number) {
    const row = this.db.prepare(
      'SELECT version, task_id, task_version, station_id, actor_id, occurred_at FROM task_blocked_ledger WHERE version = ?',
    ).get(eventId) as { version: number; task_id: string; task_version: number; station_id: string; actor_id: string; occurred_at: string } | undefined;
    return row ? { eventId: Number(row.version), taskId: row.task_id, taskVersion: Number(row.task_version),
      stationId: row.station_id, actorId: row.actor_id, occurredAt: row.occurred_at } : null;
  }

  /** Insert or replace a row, bumping its version. Caller handles concurrency checks. */
  writeRow(collection: CollectionName, id: string, data: unknown, position: number, userId: string | null): EntityRow {
    this.referenceRows.delete(collection);
    this.txLeaseVerified = false;
    this.stagedSyncMetadata = undefined;
    if (collection === 'settings') this.txSettingsRaw = undefined;
    else if (collection === 'roles') this.txRolesRaw = undefined;
    if (collection === 'users' || collection === 'settings' || collection === 'roles') {
      this.prefetchedSyncAccess = undefined;
      this.prefetchedBusinessActor = undefined;
    }
    if (collection === 'tasks' && data && typeof data === 'object' && !Array.isArray(data)) {
      data = canonicalTaskPayload(data as Partial<EditorialTask>);
    }
    if (this.engine === 'postgresql' && !this.transactionDepth) {
      return this.transaction(() => this.writeEntity(collection, id, data, position, userId));
    }
    return this.writeEntity(collection, id, data, position, userId);
  }

  /** Insert or replace a row at either collection end, merging position lookup into one CTE under compact sync. */
  writeRowAtEnd(collection: CollectionName, id: string, data: unknown, end: 'min' | 'max', userId: string | null): EntityRow {
    this.referenceRows.delete(collection);
    this.txLeaseVerified = false;
    this.stagedSyncMetadata = undefined;
    if (collection === 'settings') this.txSettingsRaw = undefined;
    else if (collection === 'roles') this.txRolesRaw = undefined;
    if (collection === 'users' || collection === 'settings' || collection === 'roles') {
      this.prefetchedSyncAccess = undefined;
      this.prefetchedBusinessActor = undefined;
    }
    if (collection === 'tasks' && data && typeof data === 'object' && !Array.isArray(data)) {
      data = canonicalTaskPayload(data as Partial<EditorialTask>);
    }
    const database = this.db;
    if (this.experimentalTaskSync && database instanceof PostgresDatabase && (collection === 'tasks' || collection === 'auditLogs')) {
      const execute = () => {
        const now = new Date().toISOString();
        const order = end === 'max' ? 'DESC' : 'ASC';
        const delta = end === 'max' ? '+ 1' : '- 1';
        const { rows } = database.query<RawEntityRow>(`
          WITH revision AS (
            UPDATE meta SET value = (value::bigint + 1)::text WHERE key = 'rev'
            RETURNING value::bigint AS rev
          ),
          pos AS (
            SELECT COALESCE((SELECT position FROM entities WHERE collection = $1 AND deleted = 0 ORDER BY position ${order} LIMIT 1), 0) ${delta} AS position
          )
          INSERT INTO entities AS stored (collection, id, data, position, version, rev, deleted, created_at, updated_at, updated_by)
            SELECT $1, $2, $3, pos.position, 1, revision.rev, 0, $4, $4, $5 FROM revision CROSS JOIN pos
            ON CONFLICT (collection, id) DO UPDATE SET
              data = excluded.data, position = excluded.position, version = stored.version + 1,
              rev = excluded.rev, deleted = 0, updated_at = excluded.updated_at, updated_by = excluded.updated_by
            RETURNING collection, id, data, position, version, rev, deleted
        `, [collection, id, JSON.stringify(data), now, userId]);
        if (!rows[0]) throw new Error('Missing database revision');
        return this.decodeEntityRow(rows[0]);
      };
      return this.transactionDepth ? execute() : this.transaction(execute);
    }
    const position = end === 'max' ? this.positionMax(collection) + 1 : this.positionMin(collection) - 1;
    return this.writeRow(collection, id, data, position, userId);
  }

  private writeEntity(collection: CollectionName, id: string, data: unknown, position: number, userId: string | null): EntityRow {
    const now = new Date().toISOString();
    // The outer transaction already holds the revision row lock. Allocate the
    // revision, persist the row and return its canonical database version in
    // one round trip, including when reviving a tombstone.
    if (this.experimentalTaskSync && this.db instanceof PostgresDatabase && (collection === 'tasks' || collection === 'auditLogs')) {
      const { rows } = this.db.query<RawEntityRow>(`
        WITH revision AS (
          UPDATE meta SET value = (value::bigint + 1)::text WHERE key = 'rev'
          RETURNING value::bigint AS rev
        )
        INSERT INTO entities AS stored (collection, id, data, position, version, rev, deleted, created_at, updated_at, updated_by)
          SELECT $1, $2, $3, $4, 1, revision.rev, 0, $5, $5, $6 FROM revision
          ON CONFLICT (collection, id) DO UPDATE SET
            data = excluded.data, position = excluded.position, version = stored.version + 1,
            rev = excluded.rev, deleted = 0, updated_at = excluded.updated_at, updated_by = excluded.updated_by
          RETURNING collection, id, data, position, version, rev, deleted
      `, [collection, id, JSON.stringify(data), position, now, userId]);
      if (!rows[0]) throw new Error('Missing database revision');
      return this.decodeEntityRow(rows[0]);
    }
    const rev = this.nextRev();
    const json = JSON.stringify(data);
    const existing = this.db.prepare('SELECT version FROM entities WHERE collection = ? AND id = ?').get(collection, id) as
      | { version: number }
      | undefined;
    if (existing) {
      this.db
        .prepare(
          `UPDATE entities SET data = ?, position = ?, version = version + 1, rev = ?, deleted = 0, updated_at = ?, updated_by = ?
           WHERE collection = ? AND id = ?`
        )
        .run(json, position, rev, now, userId, collection, id);
    } else {
      this.db
        .prepare(
          `INSERT INTO entities (collection, id, data, position, version, rev, deleted, created_at, updated_at, updated_by)
           VALUES (?, ?, ?, ?, 1, ?, 0, ?, ?, ?)`
        )
        .run(collection, id, json, position, rev, now, now, userId);
    }
    if (this.db instanceof PostgresDatabase && collection === 'news') updatePostgresArchiveEntry(this.db, id, data);
    return this.getRow(collection, id)!;
  }

  /**
   * Ids of live rows eligible for a retention rule (oldest first, bounded per run).
   * - `updated`: last written before the cutoff (logs are append-only, so this is their age)
   * - `trashed`: soft-deleted (data.deletedAt) before the cutoff and on or after the optional policy start
   * - `readNotification`: marked read and untouched since the cutoff
   * - `expiredLock`: an edit lock that expired before the cutoff
   */
  retentionCandidates(
    collection: CollectionName,
    rule: 'updated' | 'trashed' | 'readNotification' | 'expiredLock',
    cutoffIso: string,
    limit = 1000,
    trashActiveSince?: string
  ): string[] {
    const condition = {
      updated: 'updated_at < ?',
      trashed: "deleted_at IS NOT NULL AND deleted_at < ?",
      readNotification: "json_extract(data, '$.isRead') = 1 AND updated_at < ?",
      expiredLock: "json_extract(data, '$.expiresAt') < ?",
    }[rule];
    const boundedTrash = rule === 'trashed' && trashActiveSince !== undefined;
    const eligible = boundedTrash ? "AND deleted_at >= ?" : '';
    const preserveBookedStationResources = collection === 'resources' && rule === 'trashed'
      ? `AND (COALESCE(json_extract(entities.data, '$.stationId'), '') = '' OR NOT EXISTS (
          SELECT 1 FROM entities AS booking
          WHERE booking.collection = 'bookings' AND booking.deleted = 0
            AND json_extract(booking.data, '$.resourceId') = entities.id
        ))`
      : '';
    const values = boundedTrash ? [collection, cutoffIso, trashActiveSince, limit] : [collection, cutoffIso, limit];
    const rows = this.db
      .prepare(`SELECT id FROM entities WHERE collection = ? AND deleted = 0 AND ${condition} ${eligible} ${preserveBookedStationResources} ORDER BY updated_at ASC LIMIT ?`)
      .all(...values) as { id: string }[];
    return rows.map((r) => r.id);
  }

  /** Revision history of rows that no longer exist. */
  purgeOrphanHistory(): number {
    return this.db
      .prepare(
        `DELETE FROM entity_history WHERE NOT EXISTS (
           SELECT 1 FROM entities e WHERE e.collection = entity_history.collection AND e.id = entity_history.entity_id AND e.deleted = 0)`
      )
      .run().changes;
  }

  /** Soft-delete (tombstone) so other browsers learn about the removal via the change feed. */
  /** Ownership survives deletion, but private tombstone payloads never leave the server. */
  privateRecordOwner(collection: PrivateRecordCollection, id: string): string | null {
    const data = this.storedEntityData(collection, id);
    return typeof data?.ownerId === 'string' ? data.ownerId : null;
  }

  notificationTombstoneRecipient(id: string): string | null {
    const data = this.storedEntityData('notifications', id);
    return typeof data?.userId === 'string' ? data.userId : null;
  }

  chatPinTombstone(id: string): ChatPin | null {
    return this.storedEntityData('chatPins', id);
  }

  /** Read server-side ownership metadata even after the public payload becomes a tombstone. */
  private storedEntityData(collection: CollectionName, id: string) {
    const row = this.db.prepare('SELECT data FROM entities WHERE collection = ? AND id = ?').get(collection, id) as { data: string } | undefined;
    return row ? JSON.parse(row.data) : null;
  }

  /** Null is shared. Undefined means the station of a deleted record could not be established. */
  stationTombstoneScope(collection: 'stories' | 'resources' | 'bookings', id: string): string | null | undefined {
    const data = this.storedEntityData(collection, id);
    if (!data) return undefined;
    let binding: unknown = data.stationId;
    if (collection === 'bookings') {
      if (Object.hasOwn(data, 'stationAtDeletion')) {
        binding = data.stationAtDeletion;
      } else {
        const resource = typeof data.resourceId === 'string' ? this.storedEntityData('resources', data.resourceId) : null;
        if (!resource) return undefined;
        binding = resource.stationId;
      }
    }
    if (binding == null || binding === '') return null;
    return typeof binding === 'string' ? binding : undefined;
  }

  listPrivateRecords(collection: PrivateRecordCollection, ownerId: string): EntityRow[] {
    if (collection === 'workspacePrefs') {
      const row = this.getRow(collection, ownerId);
      return row ? [row] : [];
    }
    const rows = this.db.prepare(`SELECT * FROM entities WHERE collection = ? AND deleted = 0
      AND json_extract(data, '$.ownerId') = ? ORDER BY position, id`).all(collection, ownerId) as RawEntityRow[];
    return rows.map(this.decodeEntityRow);
  }

  duePersonalTaskReminders(now: string, limit = 100): EntityRow[] {
    const rows = this.db.prepare(`SELECT * FROM entities
      WHERE ${PENDING_PERSONAL_REMINDER} AND json_extract(data, '$.reminderAt') <= ?
        AND json_extract(data, '$.deletedAt') IS NULL
        AND EXISTS (
          SELECT 1 FROM entities AS owner
          WHERE owner.collection = 'users' AND owner.deleted = 0
            AND owner.id = json_extract(entities.data, '$.ownerId')
            AND COALESCE(json_extract(owner.data, '$.isActive'), 1) = 1
            AND json_extract(owner.data, '$.deletedAt') IS NULL
        )
      ORDER BY json_extract(data, '$.reminderAt'), id LIMIT ?`).all(now, limit) as RawEntityRow[];
    return rows.map(this.decodeEntityRow);
  }

  replaceWorkReminders(collection: WorkReminderCollection, entityId: string, jobs: WorkReminder[]) {
    const previous = this.db.prepare('SELECT slot, kind FROM work_reminders WHERE collection = ? AND entity_id = ?')
      .all(collection, entityId) as Pick<WorkReminder, 'slot' | 'kind'>[];
    const keys = new Set(jobs.map(job => `${job.slot}/${job.kind}`));
    const remove = this.db.prepare('DELETE FROM work_reminders WHERE collection = ? AND entity_id = ? AND slot = ? AND kind = ?');
    for (const job of previous) if (!keys.has(`${job.slot}/${job.kind}`)) remove.run(collection, entityId, job.slot, job.kind);
    if (!jobs.length) return;
    const save = this.db.prepare(`
      INSERT INTO work_reminders(collection, entity_id, slot, kind, user_id, fire_at, enabled)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(collection, entity_id, slot, kind) DO UPDATE SET
        sent_at = CASE WHEN work_reminders.user_id = excluded.user_id AND work_reminders.fire_at = excluded.fire_at
          THEN work_reminders.sent_at ELSE NULL END,
        user_id = excluded.user_id, fire_at = excluded.fire_at, enabled = excluded.enabled
    `);
    for (const job of jobs) save.run(collection, entityId, job.slot, job.kind, job.userId, job.fireAt, job.enabled);
  }

  dueWorkReminders(now: string, limit = 100) {
    return this.db.prepare(`
      SELECT reminder.collection, entity_id AS entityId, slot, kind, user_id AS userId
      FROM work_reminders AS reminder
      JOIN entities AS owner ON owner.collection = 'users' AND owner.id = reminder.user_id AND owner.deleted = 0
      WHERE enabled = 1 AND sent_at IS NULL AND fire_at <= ?
        AND COALESCE(json_extract(owner.data, '$.isActive'), 1) = 1
        AND json_extract(owner.data, '$.deletedAt') IS NULL
      ORDER BY fire_at, entity_id, slot, kind LIMIT ?
    `).all(now, limit) as (Pick<WorkReminder, 'slot' | 'kind' | 'userId'> & { collection: WorkReminderCollection; entityId: string })[];
  }

  markWorkReminderSent(job: Pick<WorkReminder, 'slot' | 'kind'> & { collection: WorkReminderCollection; entityId: string }, at: string) {
    this.db.prepare('UPDATE work_reminders SET sent_at = ? WHERE collection = ? AND entity_id = ? AND slot = ? AND kind = ?')
      .run(at, job.collection, job.entityId, job.slot, job.kind);
  }

  assignedWorkIds(userId: string): string[] {
    if (this.db instanceof PostgresDatabase) {
      const { rows } = this.db.query(`SELECT collection || ':' || id AS key FROM entities AS item
        WHERE deleted = 0 AND collection = 'tasks' AND NULLIF(item.data::jsonb ->> 'deletedAt', '') IS NULL
          AND item.data::jsonb ->> 'assigneeId' = $1
        UNION ALL
        SELECT collection || ':' || id AS key FROM entities AS item
        WHERE deleted = 0 AND collection = 'productionCards' AND NULLIF(item.data::jsonb ->> 'deletedAt', '') IS NULL AND (item.data::jsonb ->> 'ownerId' = $1 OR EXISTS (
          SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(item.data::jsonb -> 'steps') = 'array'
            THEN item.data::jsonb -> 'steps' ELSE '[]'::jsonb END) AS step
          WHERE step.value ->> 'assigneeId' = $1 AND COALESCE(step.value ->> 'status', '') <> 'SKIPPED'
        )) ORDER BY key`, [userId]);
      return rows.map(row => String(row.key));
    }
    const rows = this.db.prepare(`SELECT collection || ':' || id AS key FROM entities AS item
      WHERE deleted = 0 AND collection = 'tasks' AND NULLIF(json_extract(data, '$.deletedAt'), '') IS NULL
          AND json_extract(data, '$.assigneeId') = @user
        UNION ALL
        SELECT collection || ':' || id AS key FROM entities AS item
        WHERE deleted = 0 AND collection = 'productionCards' AND NULLIF(json_extract(data, '$.deletedAt'), '') IS NULL AND (json_extract(data, '$.ownerId') = @user OR EXISTS (
          SELECT 1 FROM json_each(item.data, '$.steps') AS step WHERE step.type = 'object'
            AND json_extract(item.data, step.fullkey || '.assigneeId') = @user
            AND COALESCE(json_extract(item.data, step.fullkey || '.status'), '') <> 'SKIPPED'
        )) ORDER BY key`).all({ user: userId }) as { key: string }[];
    return rows.map(({ key }) => key);
  }

  deleteRow(collection: CollectionName, id: string, userId: string | null): EntityRow | null {
    this.referenceRows.delete(collection);
    this.txLeaseVerified = false;
    this.stagedSyncMetadata = undefined;
    if (collection === 'settings') this.txSettingsRaw = undefined;
    else if (collection === 'roles') this.txRolesRaw = undefined;
    if (collection === 'users' || collection === 'settings' || collection === 'roles') {
      this.prefetchedSyncAccess = undefined;
      this.prefetchedBusinessActor = undefined;
    }
    if (this.engine === 'postgresql' && !this.transactionDepth) {
      return this.transaction(() => this.tombstoneEntity(collection, id, userId));
    }
    return this.tombstoneEntity(collection, id, userId);
  }

  private tombstoneEntity(collection: CollectionName, id: string, userId: string | null): EntityRow | null {
    const booking = collection === 'bookings' ? this.storedEntityData(collection, id) : null;
    const resource = typeof booking?.resourceId === 'string' ? this.storedEntityData('resources', booking.resourceId) : null;
    // A later resource move or removal must not change the audience of an earlier deletion.
    const tombstoneData = booking ? JSON.stringify({ ...booking, stationAtDeletion: resource ? resource.stationId || null : false }) : null;
    const rev = this.nextRev();
    const res = this.db
      .prepare(
        `UPDATE entities SET deleted = 1, version = version + 1, rev = ?, updated_at = ?, updated_by = ?, data = COALESCE(?, data)
         WHERE collection = ? AND id = ? AND deleted = 0`
      )
      .run(rev, new Date().toISOString(), userId, tombstoneData, collection, id);
    if (res.changes === 0) return null;
    if (this.db instanceof PostgresDatabase && collection === 'news') updatePostgresArchiveEntry(this.db, id);
    return this.getRow(collection, id, true);
  }

  /** Drop tombstones older than `olderThanMs`; clients behind the new floor must re-bootstrap. */
  purgeTombstones(olderThanMs: number) {
    const cutoff = new Date(Date.now() - olderThanMs).toISOString();
    this.transaction(() => {
      const maxRev = this.db
        .prepare('SELECT MAX(rev) AS r FROM entities WHERE deleted = 1 AND updated_at < ?')
        .get(cutoff) as { r: number | null };
      if (maxRev.r === null) return;
      this.db.prepare('DELETE FROM entities WHERE deleted = 1 AND updated_at < ?').run(cutoff);
      this.db.prepare(`UPDATE meta SET value = ? WHERE key = 'tombstone_floor' AND CAST(value AS INTEGER) < ?`).run(String(maxRev.r), maxRev.r);
    });
  }

  deleteCollections(collections: CollectionName[]) {
    this.referenceRows.clear();
    this.txLeaseVerified = false;
    this.txSettingsRaw = undefined;
    this.txRolesRaw = undefined;
    this.prefetchedSyncAccess = undefined;
    this.prefetchedBusinessActor = undefined;
    this.stagedSyncMetadata = undefined;
    const stmt = this.db.prepare('DELETE FROM entities WHERE collection = ?');
    this.transaction(() => {
      collections.forEach((c) => stmt.run(c));
      if (this.db instanceof PostgresDatabase && collections.includes('news')) this.db.prepare('DELETE FROM news_archive_index').run();
      // Force every connected browser to re-bootstrap.
      const rev = this.nextRev();
      this.db.prepare(`UPDATE meta SET value = ? WHERE key = 'tombstone_floor'`).run(String(rev));
    });
  }

  findUserIdByEmail(email: string): string | null {
    const row = this.db
      .prepare(
        `SELECT id FROM entities WHERE collection = 'users' AND deleted = 0 AND lower(json_extract(data, '$.email')) = lower(?)`
      )
      .get(email) as { id: string } | undefined;
    return row?.id ?? null;
  }

  // --- Revision history ------------------------------------------------------

  /** Keeps the state before an update. One slot protects the last signed copy during a long rewrite. */
  recordHistory(collection: CollectionName, id: string, version: number, data: unknown, userId: string | null, userName: string | null, keep = 100) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO entity_history (collection, entity_id, version, data, changed_by, changed_by_name, changed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(collection, id, version, JSON.stringify(data), userId, userName, new Date().toISOString());
    if ((collection === 'news' || collection === 'bulletinStories') && version > keep) {
      this.db.prepare(
        `DELETE FROM entity_history WHERE collection = ? AND entity_id = ? AND version NOT IN (
           SELECT version FROM entity_history WHERE collection = ? AND entity_id = ?
           ORDER BY CASE WHEN version = (
             SELECT version FROM entity_history WHERE collection = ? AND entity_id = ?
               AND json_extract(data, '$.status') IN ('APPROVED', 'SCHEDULED', 'PUBLISHED')
             ORDER BY version DESC LIMIT 1
           ) THEN 0 ELSE 1 END, version DESC LIMIT ?)`
      ).run(collection, id, collection, id, collection, id, keep);
      return;
    }
    this.db
      .prepare(
        `DELETE FROM entity_history WHERE collection = ? AND entity_id = ? AND version NOT IN (
           SELECT version FROM entity_history WHERE collection = ? AND entity_id = ? ORDER BY version DESC LIMIT ?)`
      )
      .run(collection, id, collection, id, keep);
  }

  /** The state a row had at one earlier version, when it is still kept. */
  getHistoryVersion(collection: CollectionName, id: string, version: number): any | null {
    const row = this.db.prepare('SELECT data FROM entity_history WHERE collection = ? AND entity_id = ? AND version = ?').get(collection, id, version) as { data: string } | undefined;
    return row ? JSON.parse(row.data) : null;
  }

  listHistory(collection: CollectionName, id: string) {
    return (
      this.db
        .prepare(
          `SELECT version, data, changed_by AS changedBy, changed_by_name AS changedByName, changed_at AS changedAt
           FROM entity_history WHERE collection = ? AND entity_id = ? ORDER BY version DESC`
        )
        .all(collection, id) as { version: number; data: string; changedBy: string | null; changedByName: string | null; changedAt: string }[]
    ).map((r) => ({ ...r, data: JSON.parse(r.data) }));
  }

  // --- Credentials ---------------------------------------------------------

  private mapCredential(r: any): CredentialRecord {
    return {
      userId: r.user_id,
      email: r.email,
      passwordHash: r.password_hash,
      mustChangePassword: !!r.must_change_password,
      failedAttempts: r.failed_attempts,
      lockedUntil: r.locked_until,
      totpSecret: this.storedSecrets.decodeTotp(r.user_id, r.totp_secret ?? null),
      totpEnabled: !!r.totp_enabled,
      totpLastCounter: r.totp_last_counter ?? 0,
    };
  }

  /** Stores a pending (not yet enabled) or active TOTP secret; null clears 2FA. */
  setTotp(userId: string, secret: string | null, enabled: boolean, counter = 0) {
    this.db
      .prepare('UPDATE user_credentials SET totp_secret = ?, totp_enabled = ?, totp_last_counter = ? WHERE user_id = ?')
      .run(this.storedSecrets.encodeTotp(userId, secret), enabled ? 1 : 0, counter, userId);
  }

  /** Compare and consume the verified step against the same password and secret, even during native login. */
  consumeTotp(credential: CredentialRecord, counter: number, disable = false) {
    const raw = this.db.prepare('SELECT totp_secret FROM user_credentials WHERE user_id = ?').get(credential.userId) as { totp_secret: string | null } | undefined;
    if (!raw?.totp_secret || this.storedSecrets.decodeTotp(credential.userId, raw.totp_secret) !== credential.totpSecret) return false;
    const update = disable ? 'totp_secret = NULL, totp_enabled = 0, totp_last_counter = 0' : 'totp_last_counter = @counter';
    return this.db.prepare(`UPDATE user_credentials SET ${update}
      WHERE user_id = @id AND totp_enabled = 1 AND totp_secret = @secret
        AND password_hash = @passwordHash AND totp_last_counter < @counter`).run({
      id: credential.userId, secret: raw.totp_secret, passwordHash: credential.passwordHash, counter,
    }).changes === 1;
  }

  // --- Uploads -------------------------------------------------------------

  insertUpload(u: UploadRecord) {
    this.db
      .prepare(
        'INSERT INTO uploads (id, stored_name, original_name, mime_type, size_bytes, uploaded_by, created_at, local_evicted, scope, remote_primary) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(u.id, u.storedName, u.originalName, u.mimeType, u.sizeBytes, u.uploadedBy, u.createdAt, u.localEvicted ? 1 : 0, u.scope ?? 'media', u.remotePrimary ? 1 : 0);
  }

  getUpload(id: string): UploadRecord | null {
    const r = this.db.prepare('SELECT * FROM uploads WHERE id = ?').get(id) as any;
    if (!r) return null;
    return {
      id: r.id,
      storedName: r.stored_name,
      originalName: r.original_name,
      mimeType: r.mime_type,
      sizeBytes: r.size_bytes,
      uploadedBy: r.uploaded_by,
      createdAt: r.created_at,
      localEvicted: r.local_evicted === 1,
      ...(r.remote_primary === 1 && { remotePrimary: true }),
      scope: r.scope,
    };
  }

  insertWorkUpload(u: WorkUploadRecord) {
    this.db
      .prepare('INSERT INTO work_uploads (id, stored_name, original_name, mime_type, size_bytes, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(u.id, u.storedName, u.originalName, u.mimeType, u.sizeBytes, u.uploadedBy, u.createdAt);
  }

  getWorkUpload(id: string): WorkUploadRecord | null {
    const r = this.db.prepare('SELECT * FROM work_uploads WHERE id = ?').get(id) as any;
    if (!r) return null;
    return {
      id: r.id,
      storedName: r.stored_name,
      originalName: r.original_name,
      mimeType: r.mime_type,
      sizeBytes: Number(r.size_bytes),
      uploadedBy: r.uploaded_by,
      createdAt: r.created_at,
    };
  }

  deleteWorkUpload(id: string) {
    this.db.prepare('DELETE FROM work_uploads WHERE id = ?').run(id);
  }

  /**
   * Returns true if any non-permanently-deleted task or productionCard (including trashed/soft-deleted ones
   * that can still be restored) references this work upload in its `deliverables`.
   */
  isWorkUploadReferenced(uploadId: string): boolean {
    const rows = this.db
      .prepare(`SELECT data FROM entities WHERE collection IN ('tasks', 'productionCards') AND deleted = 0 AND instr(data, ?) > 0`)
      .all(uploadId) as { data: string }[];
    const expectedUrl = `/api/v1/work/files/${uploadId}`;
    return rows.some(({ data }) => {
      const parsed = JSON.parse(data);
      if (!Array.isArray(parsed?.deliverables)) return false;
      return parsed.deliverables.some((item: any) => item && (
        item.uploadId === uploadId ||
        (typeof item.url === 'string' && item.url.split(/[?#]/, 1)[0] === expectedUrl)
      ));
    });
  }

  /**
   * Returns all `work_uploads` IDs referenced by any non-permanently-deleted task or productionCard
   * (including trashed/soft-deleted ones that can still be restored) in a single pass.
   */
  referencedWorkUploadIds(): Set<string> {
    const rows = this.db
      .prepare(`SELECT data FROM entities WHERE collection IN ('tasks', 'productionCards') AND deleted = 0`)
      .all() as { data: string }[];
    const prefix = '/api/v1/work/files/';
    const referenced = new Set<string>();
    for (const { data } of rows) {
      const parsed = JSON.parse(data);
      if (!Array.isArray(parsed?.deliverables)) continue;
      for (const item of parsed.deliverables) {
        if (!item || typeof item !== 'object') continue;
        if (typeof item.uploadId === 'string' && item.uploadId) referenced.add(item.uploadId);
        if (typeof item.url === 'string' && item.url.startsWith(prefix)) {
          const id = item.url.slice(prefix.length).split(/[?#]/, 1)[0];
          if (id) referenced.add(id);
        }
      }
    }
    return referenced;
  }

  listWorkUploadsBefore(
    cutoffIso: string,
    limit = 1000,
    after?: { createdAt: string; id: string },
  ): WorkUploadRecord[] {
    const rows = after
      ? (this.db
          .prepare(
            'SELECT * FROM work_uploads WHERE created_at < ? AND (created_at > ? OR (created_at = ? AND id > ?)) ORDER BY created_at ASC, id ASC LIMIT ?',
          )
          .all(cutoffIso, after.createdAt, after.createdAt, after.id, limit) as any[])
      : (this.db
          .prepare('SELECT * FROM work_uploads WHERE created_at < ? ORDER BY created_at ASC, id ASC LIMIT ?')
          .all(cutoffIso, limit) as any[]);
    return rows.map((r) => ({
      id: r.id,
      storedName: r.stored_name,
      originalName: r.original_name,
      mimeType: r.mime_type,
      sizeBytes: Number(r.size_bytes),
      uploadedBy: r.uploaded_by,
      createdAt: r.created_at,
    }));
  }

  workEntitiesWithDeliverable(uploadId: string): { c: 'tasks' | 'productionCards'; d: any }[] {
    const rows = this.db
      .prepare(`SELECT collection, data FROM entities WHERE collection IN ('tasks', 'productionCards') AND deleted = 0 AND instr(data, ?) > 0`)
      .all(uploadId) as { collection: 'tasks' | 'productionCards'; data: string }[];
    const expectedUrl = `/api/v1/work/files/${uploadId}`;
    return rows.flatMap(({ collection, data }) => {
      const parsed = JSON.parse(data);
      if (parsed?.deletedAt || !Array.isArray(parsed?.deliverables)) return [];
      const references = parsed.deliverables.some((item: any) => item && (
        item.uploadId === uploadId ||
        (typeof item.url === 'string' && item.url.split(/[?#]/, 1)[0] === expectedUrl)
      ));
      return references ? [{ c: collection, d: parsed }] : [];
    });
  }

  /** Public library references, including recoverable rows and sync tombstones. */
  mediaUploadReferences(fileUrl: string): { deleted: boolean; trashed: boolean; media: import('../types').MediaAsset }[] {
    const rows = this.db.prepare(`SELECT data, deleted FROM entities WHERE collection = 'media' AND instr(data, ?) > 0`)
      .all(fileUrl) as { data: string; deleted: number }[];
    return rows.flatMap(({ data, deleted }) => {
      const media = JSON.parse(data);
      const matches = [media.url, media.fileUrl].some(url => typeof url === 'string' && url.split(/[?#]/, 1)[0] === fileUrl);
      return matches && !media.privateMessageMedia ? [{ deleted: !!deleted, trashed: !!media.deletedAt, media }] : [];
    });
  }

  publishLegacyUpload(id: string, uploaderId: string) {
    this.db.prepare("UPDATE uploads SET scope = 'media' WHERE id = ? AND scope = 'legacy' AND uploaded_by = ?").run(id, uploaderId);
  }

  /** The server holds the file again (fetched from the shared folder). */
  updateUploadStorage(id: string, storedName: string, sizeBytes: number) {
    this.db.prepare('UPDATE uploads SET stored_name = ?, size_bytes = ? WHERE id = ?').run(storedName, sizeBytes, id);
  }

  setUploadEvicted(id: string, evicted: boolean) {
    this.db.prepare('UPDATE uploads SET local_evicted = ? WHERE id = ?').run(evicted ? 1 : 0, id);
  }

  // --- Copies elsewhere (Dropbox, shared folder) ----------------------------

  private mapCopy(r: any): UploadCopyRow {
    return {
      uploadId: r.upload_id,
      target: r.target,
      state: r.state,
      remotePath: r.remote_path || undefined,
      error: r.error || undefined,
      attempts: r.attempts,
      nextAttemptAt: r.next_attempt_at || undefined,
      updatedAt: r.updated_at,
    };
  }

  queueCopy(uploadId: string, target: UploadCopyRow['target'], state: UploadCopyRow['state'] = 'PENDING', remotePath?: string) {
    this.db
      .prepare(
        `INSERT INTO upload_copies (upload_id, target, state, remote_path, attempts, updated_at) VALUES (?, ?, ?, ?, 0, ?)
         ON CONFLICT(upload_id, target) DO UPDATE SET state = excluded.state, remote_path = COALESCE(excluded.remote_path, remote_path), error = NULL, attempts = 0, next_attempt_at = NULL, updated_at = excluded.updated_at`
      )
      .run(uploadId, target, state, remotePath ?? null, new Date().toISOString());
  }

  /** Resolve only the current directory page, including records the viewer cannot open. */
  managedCopyPaths(target: UploadCopyRow['target'], paths: string[]) {
    const known = new Set<string>();
    const column = target === 'dropbox' ? 'LOWER(remote_path)' : 'remote_path';
    for (let i = 0; i < paths.length; i += 400) {
      const slice = paths.slice(i, i + 400);
      const rows = this.db.prepare(
        `SELECT ${column} AS p FROM upload_copies WHERE target = ? AND ${column} IN (${slice.map(() => '?').join(',')})`,
      ).all(target, ...slice) as { p: string }[];
      for (const row of rows) known.add(row.p);
    }
    return known;
  }

  copiesOf(uploadId: string): UploadCopyRow[] {
    return (this.db.prepare('SELECT * FROM upload_copies WHERE upload_id = ? ORDER BY target').all(uploadId) as any[]).map((r) => this.mapCopy(r));
  }

  copiesFor(uploadIds: string[]): Map<string, UploadCopyRow[]> {
    const out = new Map<string, UploadCopyRow[]>();
    for (let i = 0; i < uploadIds.length; i += 400) {
      const slice = uploadIds.slice(i, i + 400);
      const rows = this.db.prepare(`SELECT * FROM upload_copies WHERE upload_id IN (${slice.map(() => '?').join(',')})`).all(...slice) as any[];
      for (const r of rows) {
        const copy = this.mapCopy(r);
        out.set(copy.uploadId, [...(out.get(copy.uploadId) || []), copy]);
      }
    }
    return out;
  }

  /**
   * Copies due now, oldest first. Only files something points to (a library item or a message)
   * are copied: a file left behind by an abandoned form is never sent anywhere.
   */
  dueCopies(target: UploadCopyRow['target'], limit: number, nowIso = new Date().toISOString()): UploadCopyRow[] {
    const messageReference = this.engine === 'postgresql'
      ? "e.data @> jsonb_build_object('attachments', jsonb_build_array(jsonb_build_object('id', c.upload_id)))"
      : "EXISTS (SELECT 1 FROM json_each(e.data, '$.attachments') AS attachment WHERE CASE WHEN attachment.type = 'object' THEN json_extract(attachment.value, '$.id') END = c.upload_id)";
    return (
      this.db
        .prepare(
          `SELECT c.* FROM upload_copies c
           WHERE c.target = ? AND c.state = 'PENDING' AND (c.next_attempt_at IS NULL OR c.next_attempt_at <= ?)
             AND (
               EXISTS (SELECT 1 FROM entities e WHERE e.collection = 'media' AND e.deleted = 0 AND json_extract(e.data, '$.deletedAt') IS NULL AND instr(e.data, '/api/v1/media/files/' || c.upload_id) > 0)
               OR EXISTS (SELECT 1 FROM entities e WHERE e.collection = 'messages' AND e.deleted = 0 AND ${messageReference})
             )
           ORDER BY c.updated_at ASC LIMIT ?`
        )
        .all(target, nowIso, limit) as any[]
    ).map((r) => this.mapCopy(r));
  }

  finishCopy(uploadId: string, target: string, remotePath: string) {
    this.db
      .prepare(`UPDATE upload_copies SET state = 'DONE', remote_path = ?, error = NULL, next_attempt_at = NULL, updated_at = ? WHERE upload_id = ? AND target = ?`)
      .run(remotePath, new Date().toISOString(), uploadId, target);
  }

  /** A failed attempt: retried later with a growing delay, given up after `maxAttempts`. */
  failCopy(uploadId: string, target: string, error: string, maxAttempts = 8) {
    const row = this.db.prepare('SELECT attempts FROM upload_copies WHERE upload_id = ? AND target = ?').get(uploadId, target) as { attempts: number } | undefined;
    const attempts = (row?.attempts || 0) + 1;
    const delayMs = Math.min(6 * 3600_000, 30_000 * 2 ** (attempts - 1));
    this.db
      .prepare('UPDATE upload_copies SET state = ?, error = ?, attempts = ?, next_attempt_at = ?, updated_at = ? WHERE upload_id = ? AND target = ?')
      .run(attempts >= maxAttempts ? 'FAILED' : 'PENDING', error.slice(0, 300), attempts, new Date(Date.now() + delayMs).toISOString(), new Date().toISOString(), uploadId, target);
  }

  /** Puts every failed copy back in the queue (the administrator's «إعادة المحاولة»). */
  retryFailedCopies(): number {
    return this.db
      .prepare(`UPDATE upload_copies SET state = 'PENDING', attempts = 0, next_attempt_at = NULL, error = NULL, updated_at = ? WHERE state = 'FAILED'`)
      .run(new Date().toISOString()).changes;
  }

  lastStorageCopies(): Record<string, { state: string; at: string }> {
    const rows = this.db.prepare('SELECT target, state, MAX(updated_at) AS at FROM upload_copies GROUP BY target, state ORDER BY at').all() as { target: string; state: string; at: string }[];
    return Object.fromEntries(rows.map(({ target, state, at }) => [target, { state, at }]));
  }

  copyQueueSummary(): { pending: number; failed: number; done: number; lastErrors: { uploadId: string; target: string; error: string; updatedAt: string }[] } {
    const counts = this.db.prepare(`SELECT state, COUNT(*) AS n FROM upload_copies GROUP BY state`).all() as { state: string; n: number }[];
    const n = (s: string) => counts.find((c) => c.state === s)?.n || 0;
    const lastErrors = (
      this.db.prepare(`SELECT upload_id, target, error, updated_at FROM upload_copies WHERE error IS NOT NULL ORDER BY updated_at DESC LIMIT 5`).all() as any[]
    ).map((r) => ({ uploadId: r.upload_id, target: r.target, error: r.error, updatedAt: r.updated_at }));
    return { pending: n('PENDING'), failed: n('FAILED'), done: n('DONE'), lastErrors };
  }

  deleteCopies(uploadId: string) {
    this.db.prepare('DELETE FROM upload_copies WHERE upload_id = ?').run(uploadId);
    this.db.prepare('DELETE FROM share_fetches WHERE upload_id = ?').run(uploadId);
  }

  // --- Shared-folder index and fetches --------------------------------------

  /** Replaces (reset) or extends the index the bridge reports; a finished scan drops files no longer seen. */
  indexShareFiles(files: ShareIndexRow[], scanStartedAt: string, finished: boolean) {
    const now = new Date().toISOString();
    const put = this.db.prepare(
      `INSERT INTO share_index (path, name, size_bytes, modified_at, seen_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(path) DO UPDATE SET name = excluded.name, size_bytes = excluded.size_bytes, modified_at = excluded.modified_at, seen_at = excluded.seen_at`
    );
    this.transaction(() => {
      for (const f of files) put.run(f.path, f.name, f.sizeBytes, f.modifiedAt ?? null, now);
      if (finished) {
        this.db.prepare('DELETE FROM share_index WHERE seen_at < ?').run(scanStartedAt);
        this.setMeta('storage.share.indexedAt', now);
      }
    });
  }

  shareChildren(prefix: string, limit: number) {
    const offset = Array.from(prefix).length + 1;
    const pattern = prefix.replace(/[\\%_]/g, c => '\\' + c) + '%';
    const slash = this.engine === 'postgresql' ? 'strpos' : 'instr';
    return this.db.prepare(`
      WITH relatives AS (SELECT substr(path, ?) AS rel, size_bytes, modified_at FROM share_index
        WHERE path LIKE ? ESCAPE '\\' AND substr(path, 1, ?) = ?),
      children AS (SELECT CASE WHEN ${slash}(rel, '/') > 0 THEN substr(rel, 1, ${slash}(rel, '/') - 1)
        ELSE rel END AS name, CASE WHEN ${slash}(rel, '/') > 0 THEN 1 ELSE 0 END AS dir,
        size_bytes, modified_at FROM relatives)
      SELECT name, dir, MAX(size_bytes) AS bytes, MAX(modified_at) AS modified
      FROM children GROUP BY name, dir ORDER BY dir DESC, name LIMIT ?
    `).all(offset, pattern, offset - 1, prefix, limit) as { name: string; dir: number; bytes: number; modified: string }[];
  }

  searchShareIndex(query: string, limit = 50): ShareIndexRow[] {
    const words = query.trim().split(/\s+/).filter(Boolean).slice(0, 5);
    if (!words.length) return [];
    const where = words.map(() => `path LIKE ? ESCAPE '\\'`).join(' AND ');
    const args = words.map((w) => `%${w.replace(/[\\%_]/g, (c) => '\\' + c)}%`);
    return (this.db.prepare(`SELECT * FROM share_index WHERE ${where} ORDER BY modified_at DESC LIMIT ?`).all(...args, limit) as any[]).map((r) => ({
      path: r.path,
      name: r.name,
      sizeBytes: r.size_bytes,
      modifiedAt: r.modified_at || undefined,
    }));
  }

  getShareIndexEntry(p: string): ShareIndexRow | null {
    const r = this.db.prepare('SELECT * FROM share_index WHERE path = ?').get(p) as any;
    return r ? { path: r.path, name: r.name, sizeBytes: r.size_bytes, modifiedAt: r.modified_at || undefined } : null;
  }

  shareIndexCount(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM share_index').get() as { n: number }).n;
  }

  requestShareFetch(uploadId: string) {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO share_fetches (upload_id, state, requested_at, updated_at) VALUES (?, 'PENDING', ?, ?)
         ON CONFLICT(upload_id) DO UPDATE SET state = CASE WHEN state = 'DONE' THEN state ELSE 'PENDING' END, error = NULL, updated_at = excluded.updated_at`
      )
      .run(uploadId, now, now);
  }

  pendingShareFetches(limit = 10): { uploadId: string; path: string }[] {
    return (
      this.db
        .prepare(
          `SELECT f.upload_id, c.remote_path FROM share_fetches f JOIN upload_copies c ON c.upload_id = f.upload_id AND c.target = 'share'
           WHERE f.state = 'PENDING' ORDER BY f.requested_at ASC LIMIT ?`
        )
        .all(limit) as any[]
    ).map((r) => ({ uploadId: r.upload_id, path: r.remote_path }));
  }

  finishShareFetch(uploadId: string, error?: string) {
    this.db.prepare('UPDATE share_fetches SET state = ?, error = ?, updated_at = ? WHERE upload_id = ?').run(error ? 'FAILED' : 'DONE', error ?? null, new Date().toISOString(), uploadId);
  }

  shareFetchState(uploadId: string): { state: string; error?: string } | null {
    const r = this.db.prepare('SELECT state, error FROM share_fetches WHERE upload_id = ?').get(uploadId) as any;
    return r ? { state: r.state, error: r.error || undefined } : null;
  }

  deleteUpload(id: string) {
    this.db.prepare('DELETE FROM uploads WHERE id = ?').run(id);
    this.deleteCopies(id);
    this.db.prepare('DELETE FROM meta WHERE key = ?').run('storage.upload.destination.' + id);
  }

  uploadsSummary(): { files: number; bytes: number } {
    const row = this.db.prepare('SELECT COUNT(*) AS files, COALESCE(SUM(size_bytes), 0) AS bytes FROM uploads').get() as { files: number; bytes: number };
    return { files: row.files, bytes: row.bytes };
  }

  messageSummary(): { count: number; oldestAt?: string } {
    const row = this.db.prepare(`SELECT COUNT(*) AS count, MIN(json_extract(data, '$.timestamp')) AS oldest FROM entities WHERE collection = 'messages' AND deleted = 0`).get() as { count: number; oldest: string | null };
    return { count: row.count, oldestAt: row.oldest || undefined };
  }

  /** Messages that carry an uploaded file (to decide who may download it). */
  messagesWithUpload(uploadId: string): any[] {
    const rows = this.db
      .prepare(this.engine === 'postgresql'
        ? `SELECT data FROM entities WHERE collection = 'messages' AND deleted = 0 AND data @> jsonb_build_object('attachments', jsonb_build_array(jsonb_build_object('id', CAST(? AS TEXT)))) LIMIT 20`
        : `SELECT data FROM entities WHERE collection = 'messages' AND deleted = 0 AND EXISTS (SELECT 1 FROM json_each(data, '$.attachments') AS attachment WHERE CASE WHEN attachment.type = 'object' THEN json_extract(attachment.value, '$.id') END = ?) LIMIT 20`)
      .all(uploadId) as { data: string }[];
    return rows.map((r) => JSON.parse(r.data)).filter((m) => (m.attachments || []).some((a: any) => a.id === uploadId));
  }

  /** Restrict workflow settlement to the exact target, including the story query string. */
  openActionNotices(link: string): EntityRow[] {
    // SQLite otherwise favours the general collection index until ANALYZE has run.
    const rows = this.db.prepare("SELECT * FROM entities INDEXED BY idx_notification_action_link WHERE collection = 'notifications' AND deleted = 0 " +
      "AND json_extract(data, '$.actionKind') <> 'task-completed' AND json_extract(data, '$.resolvedAt') IS NULL " +
      "AND json_extract(data, '$.linkUrl') = ?").all(link) as RawEntityRow[];
    return rows.map(this.decodeEntityRow);
  }

  chatEntryNotifications(links: string[]): EntityRow[] {
    if (!links.length) return [];
    const placeholders = links.map(() => '?').join(', ');
    const rows = this.db.prepare("SELECT * FROM entities WHERE collection = 'notifications' AND deleted = 0 " +
      "AND json_extract(data, '$.category') IN ('message', 'channel-message') " +
      "AND json_extract(data, '$.linkUrl') IN (" + placeholders + ")").all(...links) as RawEntityRow[];
    return rows.map(this.decodeEntityRow);
  }

  /** Bounded, permission-scoped history scan for Arabic matching and attachments. */
  chatSearchRows(channels: string[] | { reader: string }, cursor: ChatSearchCursor, limit: number, groupMemberId?: string,
    direction: 'before' | 'after' = 'before'): ChatMessage[] {
    const comparison = direction === 'after' ? '>' : '<';
    const order = direction === 'after' ? 'ASC' : 'DESC';
    const audience = groupMemberId ? this.engine === 'postgresql'
      ? "AND data @> jsonb_build_object('to', jsonb_build_array(CAST(? AS TEXT)))"
      : "AND EXISTS (SELECT 1 FROM json_each(data, '$.to') member WHERE member.type = 'text' AND member.value = ?)"
      : '';
    const channel = "json_extract(data, '$.channel')";
    const membership = this.engine === 'postgresql'
      ? "data @> jsonb_build_object('to', jsonb_build_array(CAST(? AS TEXT)))"
      : "EXISTS (SELECT 1 FROM json_each(data, '$.to') member WHERE member.type = 'text' AND member.value = ?)";
    const scope = Array.isArray(channels)
      ? channel + " IN (" + channels.map(() => '?').join(', ') + ")"
      : `((${channel} NOT LIKE 'dm:%' AND ${channel} NOT LIKE 'grp:%')
          OR (substr(${channel}, 1, ?) = ? OR (${channel} LIKE 'dm:%' AND substr(${channel}, length(${channel}) - ? + 1) = ?))
          OR (${channel} LIKE 'grp:%' AND ${membership}))`;
    const bindings = Array.isArray(channels) ? channels : [
      channels.reader.length + 4, 'dm:' + channels.reader + ':', channels.reader.length + 1, ':' + channels.reader, channels.reader,
    ];
    const params = [...bindings, cursor.timestamp, cursor.timestamp, cursor.id, ...(groupMemberId ? [groupMemberId] : []), limit];
    const rows = this.db.prepare(
      "SELECT data FROM entities WHERE collection = 'messages' AND deleted = 0 " +
      "AND " + scope + " " +
      `AND (json_extract(data, '$.timestamp') ${comparison} ? OR (json_extract(data, '$.timestamp') = ? AND id ${comparison} ?)) ` +
      audience + ` ORDER BY json_extract(data, '$.timestamp') ${order}, id ${order} LIMIT ?`
    ).all(...params) as { data: string }[];
    return rows.map(row => JSON.parse(row.data));
  }

  chatRowsByIds(ids: string[]): Map<string, ChatMessage> {
    if (!ids.length) return new Map();
    const params = ids.map(() => '?').join(', ');
    const rows = this.db.prepare("SELECT id, data FROM entities WHERE collection = 'messages' AND deleted = 0 AND id IN (" + params + ")")
      .all(...ids) as { id: string; data: string }[];
    return new Map(rows.map(row => [row.id, JSON.parse(row.data)]));
  }

  touchChatPresence(userId: string, now = Date.now()) {
    const key = 'chat_presence:' + userId;
    const recorded = new Date(now).toISOString();
    const minimum = new Date(now - CHAT_PRESENCE_HEARTBEAT_MS / 2).toISOString();
    this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE meta.value <= ?')
      .run(key, recorded, minimum);
  }

  chatPresence(userIds: string[], now = Date.now()): Record<string, ChatPresence> {
    if (!userIds.length) return {};
    const keys = userIds.map(() => '?').join(', ');
    const rows = this.db.prepare(
      "SELECT users.id, users.data, presence.value AS last_seen_at, prefs.data AS preferences, " +
      "EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = users.id AND s.expires_at > ? AND s.last_seen_at > ?) AS active_session " +
      "FROM entities users LEFT JOIN meta presence ON presence.key = 'chat_presence:' || users.id " +
      "LEFT JOIN entities prefs ON prefs.collection = 'workspacePrefs' AND prefs.id = users.id AND prefs.deleted = 0 " +
      "WHERE users.collection = 'users' AND users.deleted = 0 AND users.id IN (" + keys + ")"
    ).all(new Date(now).toISOString(), new Date(now - CHAT_PRESENCE_ONLINE_MS).toISOString(), ...userIds) as {
      id: string; data: string; last_seen_at: string | null; preferences: string | null; active_session: boolean | number;
    }[];
    return Object.fromEntries(rows.flatMap(row => {
      const user = JSON.parse(row.data);
      const preferences = row.preferences ? JSON.parse(row.preferences) : undefined;
      if (user.isActive === false || user.deletedAt || preferences?.chatInbox?.sharePresence === false) return [];
      const lastSeenAt = row.last_seen_at ?? undefined;
      const last = Date.parse(lastSeenAt ?? '');
      const online = !!row.active_session && Number.isFinite(last) && now - last < CHAT_PRESENCE_ONLINE_MS;
      return [[row.id, { online, ...(lastSeenAt ? { lastSeenAt } : {}) }]];
    }));
  }

  /** Uploads older than `olderThanMs` that no live media record or message points to. */
  findOrphanUploads(olderThanMs: number, limit = 1000): UploadRecord[] {
    const cutoff = new Date(Date.now() - olderThanMs).toISOString();
    const messageReference = this.engine === 'postgresql'
      ? "e.data @> jsonb_build_object('attachments', jsonb_build_array(jsonb_build_object('id', u.id)))"
      : "EXISTS (SELECT 1 FROM json_each(e.data, '$.attachments') AS attachment WHERE CASE WHEN attachment.type = 'object' THEN json_extract(attachment.value, '$.id') END = u.id)";
    const rows = this.db
      .prepare(
        `SELECT u.* FROM uploads u
         WHERE u.created_at < ?
           AND NOT EXISTS (
             SELECT 1 FROM entities e
             WHERE e.collection = 'media' AND e.deleted = 0 AND instr(e.data, '/api/v1/media/files/' || u.id) > 0
           )
           AND NOT EXISTS (
             SELECT 1 FROM entities e
             WHERE e.collection = 'messages' AND e.deleted = 0 AND ${messageReference}
           ) ORDER BY u.created_at, u.id LIMIT ?`
      )
      .all(cutoff, limit) as any[];
    return rows.map((r) => ({
      id: r.id,
      storedName: r.stored_name,
      originalName: r.original_name,
      mimeType: r.mime_type,
      sizeBytes: r.size_bytes,
      uploadedBy: r.uploaded_by,
      createdAt: r.created_at,
      localEvicted: r.local_evicted === 1,
      ...(r.remote_primary === 1 && { remotePrimary: true }),
      scope: r.scope,
    }));
  }

  getCredentialsByEmail(email: string): CredentialRecord | null {
    const r = this.db.prepare('SELECT * FROM user_credentials WHERE email = ?').get(email);
    return r ? this.mapCredential(r) : null;
  }

  getCredentials(userId: string): CredentialRecord | null {
    const r = this.db.prepare('SELECT * FROM user_credentials WHERE user_id = ?').get(userId);
    return r ? this.mapCredential(r) : null;
  }

  countCredentials(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM user_credentials').get() as { n: number }).n;
  }

  setPassword(userId: string, email: string, passwordHash: string, mustChange: boolean) {
    this.db
      .prepare(
        `INSERT INTO user_credentials (user_id, email, password_hash, must_change_password, failed_attempts, locked_until, password_changed_at)
         VALUES (?, ?, ?, ?, 0, NULL, ?)
         ON CONFLICT(user_id) DO UPDATE SET email = excluded.email, password_hash = excluded.password_hash,
           must_change_password = excluded.must_change_password, failed_attempts = 0, locked_until = NULL,
           password_changed_at = excluded.password_changed_at`
      )
      .run(userId, email, passwordHash, mustChange ? 1 : 0, new Date().toISOString());
  }

  updateCredentialEmail(userId: string, email: string) {
    try {
      this.db.prepare('UPDATE user_credentials SET email = ? WHERE user_id = ?').run(email, userId);
    } catch (error) {
      const code = (error as { code?: string }).code;
      // Updating only email can violate the unique email index on either engine.
      if (code === '23505' || code === 'SQLITE_CONSTRAINT_UNIQUE') {
        throw Object.assign(new Error('Credential email already in use'), { code: 'CREDENTIAL_EMAIL_IN_USE' });
      }
      throw error;
    }
  }

  deleteCredentials(userId: string) {
    this.db.prepare('DELETE FROM user_credentials WHERE user_id = ?').run(userId);
  }

  async recordFailedLogin(credential: CredentialRecord, maxAttempts: number, lockMs: number) {
    const now = Date.now();
    const context = this.postgresWriteContext();
    const schema = context ? `"${context.schema}".` : '';
    const sql = `UPDATE ${schema}user_credentials SET
      locked_until = CASE WHEN failed_attempts + 1 >= @max THEN @lockedUntil ELSE NULL END,
      failed_attempts = CASE WHEN failed_attempts + 1 >= @max THEN 0 ELSE failed_attempts + 1 END
      WHERE user_id = @userId AND password_hash = @passwordHash AND (locked_until IS NULL OR locked_until <= @cutoff)`;
    const args = {
      max: maxAttempts, lockedUntil: new Date(now + lockMs).toISOString(), userId: credential.userId,
      passwordHash: credential.passwordHash, cutoff: new Date(now).toISOString(),
    };
    if (context) await context.writer.command(sql, args);
    else this.db.prepare(sql).run(args);
  }

  resetFailedLogins(userId: string) {
    this.db.prepare('UPDATE user_credentials SET failed_attempts = 0, locked_until = NULL WHERE user_id = ?').run(userId);
  }

  // --- Sessions ------------------------------------------------------------

  private newSessionRecord(id: string, userId: string, ttlMs: number): SessionRecord {
    const now = new Date();
    return { id, userId, createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + ttlMs).toISOString(), lastSeenAt: now.toISOString() };
  }

  async finishPostgresLogin(credential: CredentialRecord, actor: Pick<EntityRow, 'v' | 'id'>, counter: number | null,
    id: string, ttl: number, maxSessions: number, audit: AuditLog, ip?: string, userAgent?: string): Promise<{ session: SessionRecord; user: User } | null> {
    const context = this.postgresWriteContext();
    if (!context) throw new Error('PostgreSQL writer is unavailable');
    const raw = this.db.prepare('SELECT totp_secret FROM user_credentials WHERE user_id = ?').get(actor.id) as { totp_secret: string | null } | undefined;
    if (!raw || this.storedSecrets.decodeTotp(actor.id, raw.totp_secret) !== credential.totpSecret) return null;
    const session = this.newSessionRecord(id, actor.id, ttl);
    const user = await commitPostgresLogin(context.writer, context.schema, {
      credential, profileVersion: actor.v, storedTotp: raw.totp_secret, counter, session, audit, maxSessions, ip, userAgent,
    });
    return user ? { session, user } : null;
  }

  createSession(id: string, userId: string, ttlMs: number, ip: string | undefined, userAgent: string | undefined): SessionRecord {
    const record = this.newSessionRecord(id, userId, ttlMs);
    this.db
      .prepare('INSERT INTO sessions (id, user_id, created_at, expires_at, last_seen_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, userId, record.createdAt, record.expiresAt, record.lastSeenAt, ip ?? null, (userAgent ?? '').slice(0, 300));
    return record;
  }

  getSession(id: string, holdForWrite = false): SessionRecord | null {
    const lock = holdForWrite && this.engine === 'postgresql' ? ' FOR SHARE' : '';
    const r = this.db.prepare('SELECT * FROM sessions WHERE id = ?' + lock).get(id) as any;
    if (!r) return null;
    return { id: r.id, userId: r.user_id, createdAt: r.created_at, expiresAt: r.expires_at, lastSeenAt: r.last_seen_at };
  }

  touchSession(id: string) {
    this.db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(new Date().toISOString(), id);
  }

  deleteSession(id: string) {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  }

  /** Sessions that have not expired, newest activity first. */
  listSessions(nowIso: string): { id: string; userId: string; lastSeenAt: string; ip?: string; userAgent?: string }[] {
    return (this.db.prepare('SELECT id, user_id, last_seen_at, ip, user_agent FROM sessions WHERE expires_at > ? ORDER BY last_seen_at DESC').all(nowIso) as any[]).map((r) => ({
      id: r.id,
      userId: r.user_id,
      lastSeenAt: r.last_seen_at,
      ip: r.ip || undefined,
      userAgent: r.user_agent || undefined,
    }));
  }

  deleteUserSessions(userId: string, exceptSessionId?: string) {
    if (exceptSessionId) this.db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(userId, exceptSessionId);
    else this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }

  // --- Web Push subscriptions ------------------------------------------------

  deferQuietPush(userId: string, noticeId: string, expiresAt: string) {
    this.db.prepare(`INSERT INTO push_digest_queue (user_id, notice_id, expires_at) VALUES (?, ?, ?)
      ON CONFLICT (user_id, notice_id) DO NOTHING`).run(userId, noticeId, expiresAt);
  }

  cleanupQuietPush(now: string) {
    this.db.prepare('DELETE FROM push_digest_queue WHERE expires_at <= ?').run(now);
  }

  pendingQuietPushUsers(now: string): string[] {
    return (this.db.prepare(`SELECT DISTINCT user_id FROM push_digest_queue
      WHERE claimed_at IS NULL AND expires_at > ? ORDER BY user_id`).all(now) as { user_id: string }[]).map(row => row.user_id);
  }

  /** Commit a claim before the external request. A crash or unknown provider response must not replay it. */
  claimQuietPush(userId: string, now: string): string[] {
    return (this.db.prepare(`UPDATE push_digest_queue SET claimed_at = ?
      WHERE user_id = ? AND claimed_at IS NULL AND expires_at > ? RETURNING notice_id`).all(now, userId, now) as { notice_id: string }[])
      .map(row => row.notice_id);
  }

  savePushSubscription(userId: string, sub: { endpoint: string; p256dh: string; auth: string }, userAgent: string | undefined) {
    this.db
      .prepare(
        `INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, user_agent, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent`
      )
      .run(sub.endpoint, userId, sub.p256dh, sub.auth, (userAgent ?? '').slice(0, 300), new Date().toISOString());
  }

  listPushSubscriptions(userId: string): PushSubscriptionRecord[] {
    return (this.db.prepare('SELECT * FROM push_subscriptions WHERE user_id = ? ORDER BY created_at').all(userId) as any[]).map((r) => ({
      endpoint: r.endpoint,
      userId: r.user_id,
      p256dh: r.p256dh,
      auth: r.auth,
      userAgent: r.user_agent || undefined,
      createdAt: r.created_at,
    }));
  }

  deletePushSubscription(endpoint: string, userId?: string, keys?: { p256dh: string; auth: string }) {
    if (userId && keys) return this.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ? AND p256dh = ? AND auth = ?')
      .run(endpoint, userId, keys.p256dh, keys.auth).changes;
    if (userId) return this.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').run(endpoint, userId).changes;
    return this.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint).changes;
  }

  deleteUserPushSubscriptions(userId: string) {
    this.db.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').run(userId);
    this.db.prepare('DELETE FROM push_digest_queue WHERE user_id = ?').run(userId);
  }

  purgeExpiredSessions() {
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(new Date().toISOString());
  }

  // --- Administration ------------------------------------------------------

  stats() {
    if (this.db instanceof PostgresDatabase) {
      const stats = postgresStorageStats(this.db);
      return { ...stats, filePath: this.target.engine === 'postgresql' ? this.target.schema : '',
        fileSizeFormatted: formatSize(stats.fileSizeBytes), totalTables: stats.tables.length,
        totalRows: stats.tables.reduce((sum, table) => sum + table.rowCount, 0),
        lastSyncAt: new Date().toISOString(), isHealthy: this.isHealthy() };
    }
    const tableNames = (
      this.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as {
        name: string;
      }[]
    ).map((t) => t.name);

    const tables = tableNames.map((name) => {
      const rowCount = (this.db.prepare(`SELECT COUNT(*) AS n FROM "${name.replace(/"/g, '""')}"`).get() as { n: number }).n;
      const columns = (this.db.prepare(`PRAGMA table_info("${name.replace(/"/g, '""')}")`).all() as { name: string }[]).map((c) => c.name);
      return { name, rowCount, columns };
    });

    const collections = this.db
      .prepare('SELECT collection AS name, COUNT(*) AS rowCount FROM entities WHERE deleted = 0 GROUP BY collection ORDER BY collection')
      .all() as { name: string; rowCount: number }[];

    let fileSizeBytes = 0;
    for (const suffix of ['', '-wal']) {
      try {
        fileSizeBytes += fs.statSync(this.filePath + suffix).size;
      } catch {
        // file may not exist (e.g. no WAL yet)
      }
    }

    return {
      engine: `SQLite ${(this.db.prepare('SELECT sqlite_version() AS v').get() as { v: string }).v} (better-sqlite3, WAL)`,
      filePath: path.basename(this.filePath),
      fileSizeBytes,
      fileSizeFormatted: formatSize(fileSizeBytes),
      totalTables: tables.length,
      totalRows: tables.reduce((sum, t) => sum + t.rowCount, 0),
      tables,
      collections,
      lastSyncAt: new Date().toISOString(),
      isHealthy: this.isHealthy(),
    };
  }

  /** Write a portable, consistent SQLite snapshot. The caller publishes or removes the staged file. */
  async writeSnapshotFile(file: string) {
    const connection = this.db;
    const handle = await fs.promises.open(file, 'wx', 0o600);
    try {
      if (this.db !== connection) throw new Error('Database changed before the snapshot could start');
      if (!(connection instanceof PostgresDatabase)) {
        await connection.backup(file);
      } else {
        const destination = openSqliteDatabase(file, false);
        try {
          // The snapshot file is private until validation succeeds, so durability is needed at publication.
          destination.pragma('journal_mode = DELETE');
          destination.pragma('synchronous = OFF');
          await this.readSnapshot(session => streamPostgresSnapshot(session, destination));
        } finally { destination.close(); }
      }
      if (this.db !== connection) throw new Error('Database changed while taking the snapshot');
      await handle.sync();
    } catch (error) {
      await handle.close();
      await fs.promises.unlink(file);
      throw error;
    }
    await handle.close();
  }

  /**
   * Run an ad-hoc query on a separate read-only connection. Only single, read-only,
   * row-returning statements are allowed; credential/session tables are off limits.
   */
  async runReadOnlyQuery(sql: string, maxRows = 1000) {
    const connection = this.db;
    return withPrimaryBackupStaging(this.dataDir, directory => readConsoleQuery(path.join(directory, 'console.sqlite'), sql, maxRows,
      connection instanceof PostgresDatabase ? copy => this.readSnapshot(copy, 20_000) : connection.name));
  }

  async createBackup(kind?: 'auto' | 'prerestore', retention = 20, outputDirectory = this.backupsDir): Promise<DbBackupFileInfo> {
    const now = new Date();
    const stamp = now.toISOString().replace(/[:.]/g, '-');
    const fileName = `newsroom_backup_${stamp}${kind ? `_${kind}` : ''}.sqlite`;
    const target = path.join(outputDirectory, fileName);
    try {
      const pending = `${target}.${crypto.randomBytes(6).toString('hex')}.tmp`;
      await this.writeSnapshotFile(pending);
      try { await fs.promises.rename(pending, target); }
      catch (error) {
        await fs.promises.unlink(pending);
        throw error;
      }
      this.setMeta('backup_last_attempt', JSON.stringify({ at: now.toISOString(), status: 'ok' }));
    } catch (error) {
      this.setMeta('backup_last_attempt', JSON.stringify({ at: now.toISOString(), status: 'failed' }));
      throw error;
    }
    if (outputDirectory === this.backupsDir) this.pruneBackups(retention);
    const stat = fs.statSync(target);
    return { fileName, sizeBytes: stat.size, sizeFormatted: formatSize(stat.size), createdAt: now.toISOString() };
  }

  private pruneBackups(retention: number) {
    const files = fs
      .readdirSync(this.backupsDir)
      .filter((f) => BACKUP_NAME_PATTERN.test(f))
      .sort();
    files.slice(0, Math.max(0, files.length - retention)).forEach((f) => {
      try {
        fs.unlinkSync(path.join(this.backupsDir, f));
      } catch (err) {
        logger.warn('failed to prune backup', { file: f, error: String(err) });
      }
    });
  }

  listBackups(): DbBackupFileInfo[] {
    return fs
      .readdirSync(this.backupsDir)
      .filter((f) => BACKUP_NAME_PATTERN.test(f))
      .sort()
      .reverse()
      .map((f) => {
        const stat = fs.statSync(path.join(this.backupsDir, f));
        return { fileName: f, sizeBytes: stat.size, sizeFormatted: formatSize(stat.size), createdAt: stat.mtime.toISOString() };
      });
  }

  backupFilePath(fileName: string) {
    if (!BACKUP_NAME_PATTERN.test(fileName)) throw new Error('اسم ملف النسخة الاحتياطية غير صالح');
    const source = path.join(this.backupsDir, fileName);
    if (!fs.existsSync(source)) throw new Error('ملف النسخة الاحتياطية غير موجود');
    if (!fs.lstatSync(source).isFile() || fs.lstatSync(source).isSymbolicLink()) throw new Error('ملف النسخة الاحتياطية غير صالح');
    return source;
  }

  async verifyBackup(fileName: string) {
    return withBackupSource(this, fileName, async source => {
      const probe = new Database(source, { readonly: true, fileMustExist: true });
      try {
        const integrity = probe.pragma('integrity_check', { simple: true });
        if (integrity !== 'ok') throw new Error('النسخة الاحتياطية تالفة ولا يمكن استعادتها');
        const hasEntities = probe.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'entities'`).get();
        if (!hasEntities) throw new Error('النسخة الاحتياطية لا تنتمي إلى هذا الإصدار من النظام');
      } finally {
        probe.close();
      }
      const hash = crypto.createHash('sha256');
      for await (const chunk of fs.createReadStream(source)) hash.update(chunk);
      return { valid: true as const, fileName, checkedAt: new Date().toISOString(), sha256: hash.digest('hex') };
    });
  }

  isKnownCollection(value: string) { return isCollectionName(value); }

  checkBackupSchema(probe: Database.Database) {
    const versions = (probe.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: number }[]).map(row => row.version);
    if (versions.length < 5 || versions.length > MIGRATIONS.length || versions.some((version, i) => version !== MIGRATIONS[i].version)) {
      throw new Error('Incompatible snapshot');
    }
    if (versions.length < MIGRATIONS.length) {
      // The caller owns a temporary copy. Keep all migrated pages in the file we may publish.
      probe.pragma('journal_mode = DELETE');
      applySqliteMigrations(probe);
    }
    const expected = this.db instanceof PostgresDatabase ? openSqliteDatabase(':memory:', false) : this.db;
    try {
      const tables = expected.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[];
      for (const { name } of tables) {
        const escaped = name.replace(/"/g, '""');
        const required = expected.prepare(`PRAGMA table_info("${escaped}")`).all() as { name: string; type: string; pk: number }[];
        const actual = probe.prepare(`PRAGMA table_info("${escaped}")`).all() as typeof required;
        if (!required.every(column => actual.some(c => c.name === column.name && c.type === column.type && c.pk === column.pk))) throw new Error('Incompatible snapshot');
      }
    } finally { if (expected !== this.db) expected.close(); }
    this.storedSecrets.migrate(probe, true);
  }

  /** Replace the live database with a validated backup (a safety backup is taken first). */
  async restoreBackup(fileName: string, retention = 20, expectedHash?: string, beforeReplace?: () => void, backupCurrent?: () => Promise<unknown>) {
    await withStableBackup(this, fileName, path.join(this.dataDir, 'rehearsals'), async (source, sha256) => {
      if (expectedHash && expectedHash !== sha256) throw new Error('Snapshot changed');
      const probe = new Database(source, { fileMustExist: true });
      try {
        if (probe.pragma('integrity_check', { simple: true }) !== 'ok') throw new Error('Invalid snapshot');
        this.checkBackupSchema(probe);
        // Job history in a backup can predate a delivery that already reached the provider.
        // Restore the inbox, not the journal of outbound attempts.
        probe.prepare('DELETE FROM push_digest_queue').run();
        // Protect legacy snapshots and check existing ciphertext before replacing the active database.
        probe.pragma('journal_mode = DELETE');
        probe.pragma('secure_delete = ON');
        this.storedSecrets.migrate(probe);
      } finally { probe.close(); }
      await (backupCurrent ? backupCurrent() : this.createBackup('prerestore', retention));
      beforeReplace?.();
      const revision = this.currentRev();
      const identity = this.dbId;
      const refresh = () => {
        const nextRevision = Math.max(revision, this.currentRev()) + 1;
        this.setMeta('db_id', identity);
        this.setMeta('rev', String(nextRevision));
        this.setMeta('tombstone_floor', String(nextRevision));
        this.setMeta('notify_delivery_rev', String(nextRevision));
      };
      const target = this.db;
      if (target instanceof PostgresDatabase) {
        const snapshot = new Database(source, { readonly: true, fileMustExist: true });
        try {
          this.transaction(() => {
            transferDatabase(snapshot, 'sqlite', target, 'postgresql');
            this.restoreWriterEpoch();
            rebuildPostgresArchive(target);
            refresh();
          });
          this.closeDispatchers();
          this.generation++;
          this.archiveVocabularyCache = undefined;
          this.newsReportCache = { revision: -1, periods: new Map() };
        } finally { snapshot.close(); }
        return;
      }
      const finalized = new Database(source, { fileMustExist: true });
      try {
        finalized.pragma('journal_mode = DELETE');
        finalized.pragma('synchronous = FULL');
        const value = finalized.prepare("SELECT value FROM meta WHERE key = 'rev'").get() as { value: string };
        const nextRevision = String(Math.max(revision, Number(value.value)) + 1);
        finalized.transaction(() => {
          const put = finalized.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
          put.run('db_id', identity);
          put.run('rev', nextRevision);
          put.run('tombstone_floor', nextRevision);
          put.run('notify_delivery_rev', nextRevision);
        })();
      } finally { finalized.close(); }
      target.close();
      try {
        for (const suffix of ['-wal', '-shm']) {
          if (fs.existsSync(this.filePath + suffix)) fs.unlinkSync(this.filePath + suffix);
        }
        fs.renameSync(source, this.filePath);
      } finally { this.open(); }
    });
  }
}

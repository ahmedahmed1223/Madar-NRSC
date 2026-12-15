import { PUSH_DIGEST_SCHEMA } from './pushDigestSchema';
import { AI_USAGE_RETENTION_SQLITE_SCHEMA, AI_USAGE_SCHEMA } from './aiUsageSchema';
import { SQLITE_WORK_LOG_FIELDS } from './dbWorkLogFields';
import { SQLITE_PERFORMANCE_MIGRATION } from './dbPerformanceMigration';
import { SETTLED_NEWS_STATUSES } from '../shared/collections';

/** Prototype tables no longer serve as authoritative data. */
const LEGACY_TABLES = ['news', 'programs', 'episodes', 'rundown_segments', 'guests', 'tasks', 'media_assets', 'audit_logs', 'system_settings'];

export const SETTLED_SQL = SETTLED_NEWS_STATUSES.map((s) => `'${s}'`).join(', ');
export const ARCHIVE_FILTER = `collection = 'news' AND deleted = 0 AND json_extract(data, '$.status') IN (${SETTLED_SQL})
  AND json_extract(data, '$.deletedAt') IS NULL`;
export const PENDING_PERSONAL_REMINDER = `collection = 'personalTasks' AND deleted = 0
  AND json_extract(data, '$.completed') = 0
  AND json_extract(data, '$.reminderAt') IS NOT NULL
  AND json_extract(data, '$.reminderSentFor') IS NULL`;
const NEW_ARCHIVE = `NEW.collection = 'news' AND NEW.deleted = 0
  AND json_extract(NEW.data, '$.status') IN (${SETTLED_SQL}) AND json_extract(NEW.data, '$.deletedAt') IS NULL`;

export const MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
      ${LEGACY_TABLES.map((t) => `DROP TABLE IF EXISTS ${t};`).join('\n')}

      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      INSERT OR IGNORE INTO meta (key, value) VALUES ('rev', '0');
      INSERT OR IGNORE INTO meta (key, value) VALUES ('tombstone_floor', '0');

      CREATE TABLE IF NOT EXISTS entities (
        collection TEXT NOT NULL,
        id TEXT NOT NULL,
        data TEXT NOT NULL,
        position REAL NOT NULL DEFAULT 0,
        version INTEGER NOT NULL DEFAULT 1,
        rev INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        updated_by TEXT,
        PRIMARY KEY (collection, id)
      );
      CREATE INDEX IF NOT EXISTS idx_entities_rev ON entities (rev);
      CREATE INDEX IF NOT EXISTS idx_entities_collection ON entities (collection, deleted, position);

      CREATE TABLE IF NOT EXISTS user_credentials (
        user_id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        must_change_password INTEGER NOT NULL DEFAULT 0,
        failed_attempts INTEGER NOT NULL DEFAULT 0,
        locked_until TEXT,
        password_changed_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        ip TEXT,
        user_agent TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at);
    `,
  },
  {
    version: 2,
    sql: `
      ALTER TABLE user_credentials ADD COLUMN totp_secret TEXT;
      ALTER TABLE user_credentials ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE user_credentials ADD COLUMN totp_last_counter INTEGER NOT NULL DEFAULT 0;

      CREATE TABLE IF NOT EXISTS uploads (
        id TEXT PRIMARY KEY,
        stored_name TEXT NOT NULL,
        original_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        uploaded_by TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 3,
    sql: `
      CREATE TABLE IF NOT EXISTS entity_history (
        collection TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        data TEXT NOT NULL,
        changed_by TEXT,
        changed_by_name TEXT,
        changed_at TEXT NOT NULL,
        PRIMARY KEY (collection, entity_id, version)
      );
    `,
  },
  {
    version: 4,
    sql: `
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        endpoint TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        user_agent TEXT,
        created_at TEXT NOT NULL,
        last_ok_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions (user_id);
    `,
  },
  {
    version: 5,
    sql: `
      -- 1 once the server's own copy was removed (the file lives in Dropbox or the shared folder).
      ALTER TABLE uploads ADD COLUMN local_evicted INTEGER NOT NULL DEFAULT 0;
      -- Copies of an upload kept elsewhere (Dropbox, the station's shared folder) and their state.
      CREATE TABLE IF NOT EXISTS upload_copies (
        upload_id TEXT NOT NULL,
        target TEXT NOT NULL,
        state TEXT NOT NULL,
        remote_path TEXT,
        error TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (upload_id, target)
      );
      CREATE INDEX IF NOT EXISTS idx_upload_copies_state ON upload_copies (target, state);
      -- Files the bridge found in the shared folder (searchable from the library).
      CREATE TABLE IF NOT EXISTS share_index (
        path TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        modified_at TEXT,
        seen_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_share_index_name ON share_index (name);
      -- Files requested from the shared folder through the bridge.
      CREATE TABLE IF NOT EXISTS share_fetches (
        upload_id TEXT PRIMARY KEY,
        state TEXT NOT NULL,
        error TEXT,
        requested_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 6,
    sql: `
      CREATE INDEX IF NOT EXISTS idx_news_archive_updated ON entities (updated_at DESC, id)
        WHERE ${ARCHIVE_FILTER};
      CREATE INDEX IF NOT EXISTS idx_message_channel_timestamp ON entities
        (json_extract(data, '$.channel'), json_extract(data, '$.timestamp') DESC)
        WHERE collection = 'messages' AND deleted = 0;

      ALTER TABLE uploads ADD COLUMN scope TEXT NOT NULL DEFAULT 'legacy'
        CHECK (scope IN ('media', 'chat', 'legacy'));
      WITH media_urls(url) AS (
        SELECT json_extract(data, '$.url') FROM entities WHERE collection = 'media' AND deleted = 0
        UNION ALL
        SELECT json_extract(data, '$.fileUrl') FROM entities WHERE collection = 'media' AND deleted = 0
      ), paths(path) AS (
        SELECT substr(url, length('/api/v1/media/files/') + 1) FROM media_urls
        WHERE url LIKE '/api/v1/media/files/%'
      ), linked_uploads(id) AS (
        SELECT substr(path, 1, instr(replace(path, '#', '?') || '?', '?') - 1) FROM paths
        UNION ALL SELECT upload_id FROM upload_copies
      )
      UPDATE uploads SET scope = 'media' WHERE id IN (SELECT id FROM linked_uploads);

      UPDATE uploads SET scope = 'chat' WHERE id IN (
        SELECT CASE WHEN attachment.type = 'object' THEN json_extract(attachment.value, '$.id') END
        FROM entities AS message, json_each(message.data, '$.attachments') AS attachment
        WHERE message.collection = 'messages' AND message.deleted = 0
      );
    `,
  },
  {
    version: 7,
    sql: `
      CREATE TABLE news_archive_index (
        key INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        prepared BLOB NOT NULL
      );
      CREATE VIRTUAL TABLE news_archive_fts USING fts5(
        terms, content='', tokenize='trigram'
      );
      CREATE TRIGGER news_archive_index_insert AFTER INSERT ON news_archive_index BEGIN
        INSERT INTO news_archive_fts(rowid, terms) VALUES (NEW.key, nrcs_archive_terms(NEW.prepared));
      END;
      CREATE TRIGGER news_archive_index_delete AFTER DELETE ON news_archive_index BEGIN
        INSERT INTO news_archive_fts(news_archive_fts, rowid, terms) VALUES ('delete', OLD.key, nrcs_archive_terms(OLD.prepared));
      END;
      INSERT INTO news_archive_index(id, prepared)
        SELECT id, nrcs_archive_prepare(data) FROM entities WHERE ${ARCHIVE_FILTER};
      CREATE TRIGGER news_archive_entity_insert AFTER INSERT ON entities
      WHEN ${NEW_ARCHIVE} BEGIN
        INSERT INTO news_archive_index(id, prepared) VALUES (NEW.id, nrcs_archive_prepare(NEW.data));
      END;
      CREATE TRIGGER news_archive_entity_update AFTER UPDATE OF data, deleted, collection, id ON entities
      WHEN OLD.collection = 'news' OR NEW.collection = 'news' BEGIN
        DELETE FROM news_archive_index WHERE OLD.collection = 'news' AND id = OLD.id;
        INSERT INTO news_archive_index(id, prepared)
          SELECT NEW.id, nrcs_archive_prepare(NEW.data) WHERE ${NEW_ARCHIVE};
      END;
      CREATE TRIGGER news_archive_entity_delete AFTER DELETE ON entities
      WHEN OLD.collection = 'news' BEGIN
        DELETE FROM news_archive_index WHERE id = OLD.id;
      END;
    `,
  },
  {
    version: 8,
    sql: `
      CREATE INDEX IF NOT EXISTS idx_personal_tasks_owner ON entities (json_extract(data, '$.ownerId'))
        WHERE collection = 'personalTasks' AND deleted = 0;
      CREATE INDEX IF NOT EXISTS idx_personal_tasks_reminder ON entities (json_extract(data, '$.reminderAt'))
        WHERE ${PENDING_PERSONAL_REMINDER};
    `,
  },
  {
    version: 9,
    sql: `
      CREATE TABLE work_reminders (
        collection TEXT NOT NULL CHECK (collection IN ('tasks', 'productionCards')),
        entity_id TEXT NOT NULL,
        slot TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('deadline', 'overdue')),
        user_id TEXT NOT NULL,
        fire_at TEXT NOT NULL,
        enabled INTEGER NOT NULL,
        sent_at TEXT,
        PRIMARY KEY (collection, entity_id, slot, kind)
      );
      CREATE INDEX idx_work_reminders_pending ON work_reminders(fire_at)
        WHERE enabled = 1 AND sent_at IS NULL;
      CREATE TRIGGER work_reminders_tombstone AFTER UPDATE OF deleted ON entities
        WHEN NEW.deleted = 1 AND NEW.collection IN ('tasks', 'productionCards') BEGIN
          DELETE FROM work_reminders WHERE collection = NEW.collection AND entity_id = NEW.id;
        END;
      CREATE TRIGGER work_reminders_delete AFTER DELETE ON entities
        WHEN OLD.collection IN ('tasks', 'productionCards') BEGIN
          DELETE FROM work_reminders WHERE collection = OLD.collection AND entity_id = OLD.id;
        END;
    `,
  },
  {
    version: 10,
    sql: `
      CREATE INDEX idx_news_scheduled ON entities(position, id)
        WHERE collection = 'news' AND deleted = 0 AND json_extract(data, '$.status') = 'SCHEDULED';
    `,
  },
  {
    version: 11,
    sql: `
      ALTER TABLE uploads ADD COLUMN remote_primary INTEGER NOT NULL DEFAULT 0
        CHECK (remote_primary IN (0, 1));
    `,
  },
  {
    version: 12,
    sql: `
      CREATE INDEX IF NOT EXISTS idx_bookings_resource_window ON entities
        (json_extract(data, '$.resourceId'), json_extract(data, '$.start'), json_extract(data, '$.end'))
        WHERE collection = 'bookings' AND deleted = 0;
      CREATE INDEX IF NOT EXISTS idx_entities_category_id ON entities
        (collection, json_extract(data, '$.categoryId'))
        WHERE collection IN ('news', 'stories') AND deleted = 0;
      CREATE INDEX IF NOT EXISTS idx_entities_source_id ON entities
        (collection, json_extract(data, '$.sourceId'))
        WHERE collection IN ('news', 'wires') AND deleted = 0;
      CREATE INDEX IF NOT EXISTS idx_entities_program_type_id ON entities
        (json_extract(data, '$.typeId'))
        WHERE collection = 'programs' AND deleted = 0;
    `,
  },
  {
    version: 13,
    sql: `
      CREATE TABLE IF NOT EXISTS work_uploads (
        id TEXT PRIMARY KEY,
        stored_name TEXT NOT NULL,
        original_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        uploaded_by TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 14,
    sql: `
      -- Quiet storage normalization: do not touch entity revisions, metadata or historical versions.
      UPDATE entities SET data = json_set(data, '$.assigneeId', json_extract(data, '$.assignedToId'))
        WHERE collection = 'tasks' AND deleted = 0
          AND COALESCE(json_extract(data, '$.assigneeId'), '') = ''
          AND json_type(data, '$.assignedToId') = 'text' AND json_extract(data, '$.assignedToId') <> '';
      UPDATE entities SET data = json_set(data, '$.assigneeName', json_extract(data, '$.assignedToName'))
        WHERE collection = 'tasks' AND deleted = 0
          AND COALESCE(json_extract(data, '$.assigneeName'), '') = ''
          AND json_type(data, '$.assignedToName') = 'text' AND json_extract(data, '$.assignedToName') <> '';
      UPDATE entities SET data = json_remove(data, '$.assignedToId', '$.assignedToName')
        WHERE collection = 'tasks' AND deleted = 0
          AND (json_type(data, '$.assignedToId') IS NOT NULL OR json_type(data, '$.assignedToName') IS NOT NULL);
      UPDATE entities SET data = json_set(data, '$.status', 'COMPLETED')
        WHERE collection = 'tasks' AND deleted = 0 AND json_extract(data, '$.status') = 'DONE';
      CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON entities (json_extract(data, '$.assigneeId'), id)
        WHERE collection = 'tasks' AND deleted = 0 AND NULLIF(json_extract(data, '$.deletedAt'), '') IS NULL;
    `,
  },
  {
    version: 15,
    sql: `
      -- Preserve the entity version/revision, timestamps, tombstones and history rows.
      UPDATE entities
      SET data = json_remove(json_set(data, '$.url', COALESCE(NULLIF(json_extract(data, '$.url'), ''), json_extract(data, '$.fileUrl'))), '$.fileUrl')
      WHERE collection = 'media' AND deleted = 0 AND json_type(data, '$.fileUrl') = 'text'
        AND json_extract(data, '$.fileUrl') <> '';
      UPDATE entities SET data = json_remove(data, '$.fileUrl')
      WHERE collection = 'media' AND deleted = 0 AND json_type(data, '$.fileUrl') IS NOT NULL;
      UPDATE entities
      SET data = json_remove(json_set(data, '$.videos', json_array(json_object(
        'id', 'vid-legacy', 'title', 'المقطع', 'kind', 'link', 'url', json_extract(data, '$.videoUrl')
      ))), '$.videoUrl')
      WHERE collection = 'news' AND deleted = 0 AND json_type(data, '$.videoUrl') = 'text'
        AND json_extract(data, '$.videoUrl') <> '' AND COALESCE(json_type(data, '$.videos'), 'null') = 'null';
      UPDATE entities SET data = json_remove(data, '$.videoUrl')
      WHERE collection = 'news' AND deleted = 0 AND json_type(data, '$.videoUrl') IS NOT NULL;
    `,
  },
  { version: 16, sql: SQLITE_PERFORMANCE_MIGRATION },
  { version: 17, sql: SQLITE_WORK_LOG_FIELDS },
  { version: 18, sql: `
    CREATE INDEX idx_bulletin_story_context ON entities (json_extract(data, '$.bulletinId'), position, id)
      WHERE collection = 'bulletinStories' AND deleted = 0;
    CREATE INDEX idx_audit_target_activity ON entities
      (json_extract(data, '$.targetEntity'), json_extract(data, '$.targetId'), position, id)
      WHERE collection = 'auditLogs' AND deleted = 0;
  ` },
  { version: 19, sql: `
    CREATE INDEX idx_work_log_focus_field ON entities (position, id)
      WHERE collection = 'workLogEntries' AND deleted = 0 AND json_type(data, '$.workFocusIds') = 'array';
  ` },
  { version: 20, sql: `
    CREATE TABLE task_blocked_ledger (
      version INTEGER PRIMARY KEY,
      task_id TEXT NOT NULL,
      task_version INTEGER NOT NULL,
      station_id TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      occurred_at TEXT NOT NULL
    );
  ` },
  { version: 21, sql: PUSH_DIGEST_SCHEMA },
  { version: 22, sql: AI_USAGE_SCHEMA },
  { version: 23, sql: AI_USAGE_RETENTION_SQLITE_SCHEMA },
  { version: 24, sql: `
    CREATE INDEX IF NOT EXISTS idx_notification_action_link ON entities (json_extract(data, '$.linkUrl'))
      WHERE collection = 'notifications' AND deleted = 0
      AND json_extract(data, '$.actionKind') <> 'task-completed' AND json_extract(data, '$.resolvedAt') IS NULL;
  ` },
];

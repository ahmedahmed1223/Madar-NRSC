import { PUSH_DIGEST_SCHEMA } from '../pushDigestSchema';
import { AI_USAGE_RETENTION_POSTGRES_SCHEMA, AI_USAGE_SCHEMA } from '../aiUsageSchema';
import { POSTGRES_WORK_LOG_FIELDS } from '../dbWorkLogFields';
import { POSTGRES_PERFORMANCE_MIGRATION } from '../dbPerformanceMigration';
import { SETTLED_NEWS_STATUSES } from '../../shared/collections';
import type { PostgresDatabase } from './driver';

// Keep raw payloads and timestamps reversible. SQLite BINARY and PostgreSQL C
// both compare UTF-8 byte order, which also keeps transfer pagination stable.
const baseline = `
  CREATE TABLE meta (
    key TEXT COLLATE "C" PRIMARY KEY,
    value TEXT COLLATE "C" NOT NULL
  );
  INSERT INTO meta (key, value) VALUES ('rev', '0'), ('tombstone_floor', '0');

  CREATE TABLE entities (
    collection TEXT COLLATE "C" NOT NULL,
    id TEXT COLLATE "C" NOT NULL,
    data TEXT COLLATE "C" NOT NULL,
    position DOUBLE PRECISION NOT NULL DEFAULT 0,
    version BIGINT NOT NULL DEFAULT 1,
    rev BIGINT NOT NULL,
    deleted SMALLINT NOT NULL DEFAULT 0,
    created_at TEXT COLLATE "C" NOT NULL,
    updated_at TEXT COLLATE "C" NOT NULL,
    updated_by TEXT COLLATE "C",
    PRIMARY KEY (collection, id)
  );
  CREATE INDEX idx_entities_rev ON entities (rev);
  CREATE INDEX idx_entities_collection ON entities (collection, deleted, position);

  CREATE TABLE user_credentials (
    user_id TEXT COLLATE "C" PRIMARY KEY,
    email TEXT COLLATE "C" NOT NULL,
    password_hash TEXT NOT NULL,
    must_change_password SMALLINT NOT NULL DEFAULT 0,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until TEXT COLLATE "C",
    password_changed_at TEXT COLLATE "C" NOT NULL,
    totp_secret TEXT,
    totp_enabled SMALLINT NOT NULL DEFAULT 0,
    totp_last_counter BIGINT NOT NULL DEFAULT 0
  );
  CREATE UNIQUE INDEX idx_credentials_email ON user_credentials (lower(email));

  CREATE TABLE sessions (
    id TEXT COLLATE "C" PRIMARY KEY,
    user_id TEXT COLLATE "C" NOT NULL,
    created_at TEXT COLLATE "C" NOT NULL,
    expires_at TEXT COLLATE "C" NOT NULL,
    last_seen_at TEXT COLLATE "C" NOT NULL,
    ip TEXT,
    user_agent TEXT
  );
  CREATE INDEX idx_sessions_user ON sessions (user_id);
  CREATE INDEX idx_sessions_expires ON sessions (expires_at);

  CREATE TABLE uploads (
    id TEXT COLLATE "C" PRIMARY KEY,
    stored_name TEXT COLLATE "C" NOT NULL,
    original_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes BIGINT NOT NULL,
    uploaded_by TEXT COLLATE "C" NOT NULL,
    created_at TEXT COLLATE "C" NOT NULL,
    local_evicted SMALLINT NOT NULL DEFAULT 0,
    scope TEXT COLLATE "C" NOT NULL DEFAULT 'legacy' CHECK (scope IN ('media', 'chat', 'legacy'))
  );
  CREATE TABLE entity_history (
    collection TEXT COLLATE "C" NOT NULL,
    entity_id TEXT COLLATE "C" NOT NULL,
    version BIGINT NOT NULL,
    data TEXT COLLATE "C" NOT NULL,
    changed_by TEXT COLLATE "C",
    changed_by_name TEXT,
    changed_at TEXT COLLATE "C" NOT NULL,
    PRIMARY KEY (collection, entity_id, version)
  );
  CREATE TABLE push_subscriptions (
    endpoint TEXT COLLATE "C" PRIMARY KEY,
    user_id TEXT COLLATE "C" NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    user_agent TEXT,
    created_at TEXT COLLATE "C" NOT NULL,
    last_ok_at TEXT COLLATE "C"
  );
  CREATE INDEX idx_push_user ON push_subscriptions (user_id);

  CREATE TABLE upload_copies (
    upload_id TEXT COLLATE "C" NOT NULL,
    target TEXT COLLATE "C" NOT NULL,
    state TEXT COLLATE "C" NOT NULL,
    remote_path TEXT COLLATE "C",
    error TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT COLLATE "C",
    updated_at TEXT COLLATE "C" NOT NULL,
    PRIMARY KEY (upload_id, target)
  );
  CREATE INDEX idx_upload_copies_state ON upload_copies (target, state);
  CREATE TABLE share_index (
    path TEXT COLLATE "C" PRIMARY KEY,
    name TEXT COLLATE "C" NOT NULL,
    size_bytes BIGINT NOT NULL DEFAULT 0,
    modified_at TEXT COLLATE "C",
    seen_at TEXT COLLATE "C" NOT NULL
  );
  CREATE INDEX idx_share_index_name ON share_index (name);
  CREATE TABLE share_fetches (
    upload_id TEXT COLLATE "C" PRIMARY KEY,
    state TEXT COLLATE "C" NOT NULL,
    error TEXT,
    requested_at TEXT COLLATE "C" NOT NULL,
    updated_at TEXT COLLATE "C" NOT NULL
  );
  CREATE TABLE work_reminders (
    collection TEXT COLLATE "C" NOT NULL CHECK (collection IN ('tasks', 'productionCards')),
    entity_id TEXT COLLATE "C" NOT NULL,
    slot TEXT COLLATE "C" NOT NULL,
    kind TEXT COLLATE "C" NOT NULL CHECK (kind IN ('deadline', 'overdue')),
    user_id TEXT COLLATE "C" NOT NULL,
    fire_at TEXT COLLATE "C" NOT NULL,
    enabled SMALLINT NOT NULL,
    sent_at TEXT COLLATE "C",
    PRIMARY KEY (collection, entity_id, slot, kind)
  );
  CREATE INDEX idx_work_reminders_pending ON work_reminders (fire_at)
    WHERE enabled = 1 AND sent_at IS NULL;

  CREATE FUNCTION madar_json_flag(payload TEXT, field TEXT) RETURNS NUMERIC
    LANGUAGE SQL IMMUTABLE STRICT PARALLEL SAFE
    SET search_path = pg_catalog
    AS $$
      SELECT CASE
        WHEN flag IS NULL OR json_typeof(flag) = 'null' THEN NULL
        WHEN json_typeof(flag) = 'boolean' THEN CASE WHEN flag::text = 'true' THEN 1 ELSE 0 END
        WHEN json_typeof(flag) = 'number' THEN flag::text::numeric
        ELSE -1
      END
      FROM (SELECT payload::json -> field AS flag) AS input;
    $$;
  CREATE INDEX idx_news_archive_updated ON entities (updated_at DESC, id)
    WHERE collection = 'news' AND deleted = 0
      AND (data::json ->> 'status') IN (${SETTLED_NEWS_STATUSES.map(status => "'" + status + "'").join(', ')})
      AND (data::json ->> 'deletedAt') IS NULL;
  CREATE INDEX idx_message_channel_timestamp ON entities
    ((data::json ->> 'channel'), (data::json ->> 'timestamp') DESC)
    WHERE collection = 'messages' AND deleted = 0;
  CREATE INDEX idx_personal_tasks_owner ON entities ((data::json ->> 'ownerId'))
    WHERE collection = 'personalTasks' AND deleted = 0;
  CREATE INDEX idx_personal_tasks_reminder ON entities ((data::json ->> 'reminderAt'))
    WHERE collection = 'personalTasks' AND deleted = 0 AND madar_json_flag(data, 'completed') = 0
      AND (data::json ->> 'reminderAt') IS NOT NULL AND (data::json ->> 'reminderSentFor') IS NULL;

  CREATE FUNCTION madar_julianday(value TEXT) RETURNS DOUBLE PRECISION
    LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE
    SET search_path = pg_catalog
    SET timezone = 'UTC'
    AS $$
    BEGIN
      IF value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}([ T][0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]+)?)?([zZ]|[+-][0-9]{2}:[0-9]{2})?)?$' THEN
        RETURN NULL;
      END IF;
      RETURN extract(epoch FROM value::timestamptz)::double precision / 86400 + 2440587.5;
    EXCEPTION
      WHEN invalid_datetime_format OR datetime_field_overflow OR invalid_time_zone_displacement_value THEN
        RETURN NULL;
    END;
  $$;

  CREATE TABLE news_archive_index (
    id TEXT COLLATE "C" PRIMARY KEY,
    prepared BYTEA NOT NULL,
    terms TEXT COLLATE "C" NOT NULL
  );

  CREATE FUNCTION madar_delete_work_reminders() RETURNS TRIGGER
    LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        DELETE FROM work_reminders WHERE collection = OLD.collection AND entity_id = OLD.id;
      ELSE
        DELETE FROM work_reminders WHERE collection = NEW.collection AND entity_id = NEW.id;
      END IF;
      RETURN NULL;
    END;
  $$;
  CREATE TRIGGER work_reminders_tombstone AFTER UPDATE OF deleted ON entities
    FOR EACH ROW WHEN (NEW.deleted = 1 AND NEW.collection IN ('tasks', 'productionCards'))
    EXECUTE FUNCTION madar_delete_work_reminders();
  CREATE TRIGGER work_reminders_delete AFTER DELETE ON entities
    FOR EACH ROW WHEN (OLD.collection IN ('tasks', 'productionCards'))
    EXECUTE FUNCTION madar_delete_work_reminders();
`;

export const POSTGRES_MIGRATIONS = [
  baseline,
  `CREATE INDEX idx_news_scheduled ON entities(position, id)
    WHERE collection = 'news' AND deleted = 0 AND (data::json ->> 'status') = 'SCHEDULED';`,
  `ALTER TABLE uploads ADD COLUMN remote_primary SMALLINT NOT NULL DEFAULT 0
    CHECK (remote_primary IN (0, 1));`,
  `CREATE INDEX IF NOT EXISTS idx_bookings_resource_window ON entities
    ((data::json ->> 'resourceId'), (data::json ->> 'start'), (data::json ->> 'end'))
    WHERE collection = 'bookings' AND deleted = 0;
  CREATE INDEX IF NOT EXISTS idx_entities_category_id ON entities
    (collection, (data::json ->> 'categoryId'))
    WHERE collection IN ('news', 'stories') AND deleted = 0;
  CREATE INDEX IF NOT EXISTS idx_entities_source_id ON entities
    (collection, (data::json ->> 'sourceId'))
    WHERE collection IN ('news', 'wires') AND deleted = 0;
  CREATE INDEX IF NOT EXISTS idx_entities_program_type_id ON entities
    ((data::json ->> 'typeId'))
    WHERE collection = 'programs' AND deleted = 0;`,
  `CREATE TABLE IF NOT EXISTS work_uploads (
    id TEXT COLLATE "C" PRIMARY KEY,
    stored_name TEXT COLLATE "C" NOT NULL,
    original_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes BIGINT NOT NULL,
    uploaded_by TEXT COLLATE "C" NOT NULL,
    created_at TEXT COLLATE "C" NOT NULL
  );`,
  `UPDATE entities SET data = jsonb_set(data::jsonb, '{assigneeId}', data::jsonb -> 'assignedToId')::text
    WHERE collection = 'tasks' AND deleted = 0 AND COALESCE(data::jsonb ->> 'assigneeId', '') = ''
      AND jsonb_typeof(data::jsonb -> 'assignedToId') = 'string' AND data::jsonb ->> 'assignedToId' <> '';
  UPDATE entities SET data = jsonb_set(data::jsonb, '{assigneeName}', data::jsonb -> 'assignedToName')::text
    WHERE collection = 'tasks' AND deleted = 0 AND COALESCE(data::jsonb ->> 'assigneeName', '') = ''
      AND jsonb_typeof(data::jsonb -> 'assignedToName') = 'string' AND data::jsonb ->> 'assignedToName' <> '';
  UPDATE entities SET data = (data::jsonb - 'assignedToId' - 'assignedToName')::text
    WHERE collection = 'tasks' AND deleted = 0 AND (data::jsonb ? 'assignedToId' OR data::jsonb ? 'assignedToName');
  UPDATE entities SET data = jsonb_set(data::jsonb, '{status}', '"COMPLETED"'::jsonb)::text
    WHERE collection = 'tasks' AND deleted = 0 AND data::jsonb ->> 'status' = 'DONE';
  CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON entities ((data::jsonb ->> 'assigneeId'), id)
    WHERE collection = 'tasks' AND deleted = 0 AND NULLIF(data::jsonb ->> 'deletedAt', '') IS NULL;`,
  `-- Preserve revisions, timestamps, tombstones and history rows while normalizing live payloads.
  UPDATE entities SET data = jsonb_set(data::jsonb - 'fileUrl', '{url}', to_jsonb(COALESCE(NULLIF(data::jsonb ->> 'url', ''), data::jsonb ->> 'fileUrl')))::text
    WHERE collection = 'media' AND deleted = 0 AND jsonb_typeof(data::jsonb -> 'fileUrl') = 'string' AND data::jsonb ->> 'fileUrl' <> '';
  UPDATE entities SET data = (data::jsonb - 'fileUrl')::text
    WHERE collection = 'media' AND deleted = 0 AND data::jsonb ? 'fileUrl';
  UPDATE entities SET data = jsonb_set(data::jsonb - 'videoUrl', '{videos}', jsonb_build_array(jsonb_build_object(
      'id', 'vid-legacy', 'title', 'المقطع', 'kind', 'link', 'url', data::jsonb ->> 'videoUrl')))::text
    WHERE collection = 'news' AND deleted = 0 AND jsonb_typeof(data::jsonb -> 'videoUrl') = 'string'
      AND data::jsonb ->> 'videoUrl' <> '' AND (NOT (data::jsonb ? 'videos') OR data::jsonb -> 'videos' = 'null'::jsonb);
  UPDATE entities SET data = (data::jsonb - 'videoUrl')::text
    WHERE collection = 'news' AND deleted = 0 AND data::jsonb ? 'videoUrl';`,
  POSTGRES_PERFORMANCE_MIGRATION,
  POSTGRES_WORK_LOG_FIELDS,
  `CREATE INDEX idx_bulletin_story_context ON entities ((data::json ->> 'bulletinId'), position, id)
    WHERE collection = 'bulletinStories' AND deleted = 0;
  CREATE INDEX idx_audit_target_activity ON entities
    ((data::json ->> 'targetEntity'), (data::json ->> 'targetId'), position, id)
    WHERE collection = 'auditLogs' AND deleted = 0;`,
  `CREATE INDEX idx_work_log_focus_field ON entities USING gin ((data::jsonb -> 'workFocusIds') jsonb_path_ops)
    WHERE collection = 'workLogEntries' AND deleted = 0;`,
  `CREATE TABLE task_blocked_ledger (
    version BIGINT PRIMARY KEY,
    task_id TEXT NOT NULL,
    task_version BIGINT NOT NULL,
    station_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    occurred_at TEXT NOT NULL
  );`,
  PUSH_DIGEST_SCHEMA,
  AI_USAGE_SCHEMA,
  AI_USAGE_RETENTION_POSTGRES_SCHEMA,
];

export const POSTGRES_SCHEMA_VERSION = POSTGRES_MIGRATIONS.length;

export function initializePostgresSchema(db: PostgresDatabase): void {
  db.migrateSchema(() => {
    // Existing schemas can be used by roles without CREATE on the database.
    const exists = db.query('SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = $1', [db.schema]).rows.length > 0;
    if (!exists) db.exec(`CREATE SCHEMA "${db.schema}"`);
    db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    const { rows } = db.query<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version');
    if (rows.length > POSTGRES_SCHEMA_VERSION || rows.some(({ version }, index) => version !== index + 1)) {
      throw new Error('Incompatible PostgreSQL schema version');
    }
    for (let index = rows.length; index < POSTGRES_SCHEMA_VERSION; index++) {
      db.exec(POSTGRES_MIGRATIONS[index]);
      db.query('INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)', [index + 1, new Date().toISOString()]);
    }
    // An additive, rebuildable optimization. Keep the migration history compatible with 7.11.0.
    db.exec(`CREATE INDEX IF NOT EXISTS idx_notification_action_link ON entities ((data::json ->> 'linkUrl'))
      WHERE collection = 'notifications' AND deleted = 0
      AND (data::json ->> 'actionKind') <> 'task-completed' AND (data::json ->> 'resolvedAt') IS NULL`);
    const operator = db.query<{ operator_class: string }>(`
      SELECT pg_catalog.format('%I.gin_trgm_ops', n.nspname) AS operator_class
      FROM pg_catalog.pg_extension AS e JOIN pg_catalog.pg_namespace AS n ON n.oid = e.extnamespace
      WHERE e.extname = 'pg_trgm'
    `).rows[0]?.operator_class;
    if (operator) db.exec(`CREATE INDEX IF NOT EXISTS idx_news_archive_terms ON news_archive_index USING gin (terms ${operator})`);
    else console.warn('[postgres] pg_trgm extension not installed; archive search will fall back to sequential scan.');
  });
}

/** Derived deletion marker keeps legacy payloads and tombstones reversible. */
export const SQLITE_PERFORMANCE_MIGRATION = `
  ALTER TABLE entities ADD COLUMN deleted_at TEXT GENERATED ALWAYS AS (
    CASE WHEN deleted <> 0 THEN updated_at ELSE NULLIF(json_extract(data, '$.deletedAt'), '') END
  ) VIRTUAL;
  CREATE INDEX idx_entities_deleted_at ON entities(collection, deleted_at, id) WHERE deleted_at IS NOT NULL;
  CREATE INDEX idx_entities_status_station ON entities(collection, json_extract(data, '$.status'), json_extract(data, '$.stationId'), id) WHERE deleted = 0;
  CREATE INDEX idx_entities_station ON entities(collection, json_extract(data, '$.stationId'), id) WHERE deleted = 0;
`;

export const POSTGRES_PERFORMANCE_MIGRATION = `
  CREATE FUNCTION madar_json_flag(payload JSONB, field TEXT) RETURNS NUMERIC
    LANGUAGE SQL IMMUTABLE STRICT PARALLEL SAFE SET search_path = pg_catalog
    AS $$ SELECT CASE
      WHEN flag IS NULL OR jsonb_typeof(flag) = 'null' THEN NULL
      WHEN jsonb_typeof(flag) = 'boolean' THEN CASE WHEN flag::text = 'true' THEN 1 ELSE 0 END
      WHEN jsonb_typeof(flag) = 'number' THEN flag::text::numeric ELSE -1 END
      FROM (SELECT payload -> field AS flag) AS input $$;
  ALTER TABLE entities ALTER COLUMN data TYPE JSONB USING data::jsonb;
  ALTER TABLE entities ADD COLUMN deleted_at TEXT GENERATED ALWAYS AS (
    CASE WHEN deleted <> 0 THEN updated_at ELSE NULLIF(data ->> 'deletedAt', '') END
  ) STORED;
  CREATE INDEX idx_entities_deleted_at ON entities(collection, deleted_at, id) WHERE deleted_at IS NOT NULL;
  CREATE INDEX idx_entities_status_station ON entities(collection, (data::json ->> 'status'), (data::json ->> 'stationId'), id) WHERE deleted = 0;
  CREATE INDEX idx_entities_station ON entities(collection, (data::json ->> 'stationId'), id) WHERE deleted = 0;
`;

/** Portable metering tables. A reserved fact has unknown usage and cost until it settles once. */
export const AI_USAGE_SCHEMA = `
  CREATE TABLE ai_usage_request_scopes (
    request_id TEXT PRIMARY KEY,
    scope TEXT NOT NULL
  );
  CREATE INDEX idx_ai_usage_request_scope ON ai_usage_request_scopes (scope, request_id);

  CREATE TABLE ai_usage_attempt_facts (
    attempt_id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL REFERENCES ai_usage_request_scopes(request_id),
    fact TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'settled' CHECK (state IN ('reserved', 'settled'))
  );
  CREATE INDEX idx_ai_usage_attempt_request ON ai_usage_attempt_facts (request_id);
`;

/** Additive retention index. Existing facts are backfilled from the canonical timestamp only. */
export const AI_USAGE_RETENTION_SQLITE_SCHEMA = `
  ALTER TABLE ai_usage_attempt_facts ADD COLUMN occurred_at INTEGER;
  UPDATE ai_usage_attempt_facts SET occurred_at = CASE
    WHEN length(fact) <= 2048 AND json_valid(fact) THEN CASE
      WHEN json_type(fact, '$.at') = 'integer' AND json_extract(fact, '$.at') BETWEEN 0 AND 8640000000000000
      THEN json_extract(fact, '$.at') END
  END;
  CREATE INDEX idx_ai_usage_attempt_retention ON ai_usage_attempt_facts (state, occurred_at, attempt_id);
`;

export const AI_USAGE_RETENTION_POSTGRES_SCHEMA = `
  ALTER TABLE ai_usage_attempt_facts ADD COLUMN occurred_at BIGINT;
  UPDATE ai_usage_attempt_facts SET occurred_at = CASE
    WHEN length(fact) <= 2048 AND pg_catalog.pg_input_is_valid(fact, 'jsonb') THEN CASE
      WHEN pg_catalog.jsonb_typeof(fact::jsonb -> 'at') = 'number' AND
        (fact::jsonb ->> 'at') ~ '^[0-9]{1,16}$' AND (fact::jsonb ->> 'at')::numeric <= 8640000000000000
      THEN (fact::jsonb ->> 'at')::bigint END
  END;
  CREATE INDEX idx_ai_usage_attempt_retention ON ai_usage_attempt_facts (state, occurred_at, attempt_id);
`;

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

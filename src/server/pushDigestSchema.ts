/** Only notification references are journaled, never message bodies or subscription secrets. */
export const PUSH_DIGEST_SCHEMA = `
  CREATE TABLE push_digest_queue (
    user_id TEXT NOT NULL,
    notice_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    claimed_at TEXT,
    PRIMARY KEY (user_id, notice_id)
  );
  CREATE INDEX idx_push_digest_expiry ON push_digest_queue(expires_at);
  CREATE INDEX idx_push_digest_pending ON push_digest_queue(user_id, expires_at) WHERE claimed_at IS NULL;
`;

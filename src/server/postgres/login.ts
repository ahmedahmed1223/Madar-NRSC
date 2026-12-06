import type { AuditLog, User } from '../../types';
import type { CredentialRecord, SessionRecord } from '../db';
import type { PostgresWritePool } from './writePool';

type LoginCommit = {
  credential: CredentialRecord;
  storedTotp: string | null;
  profileVersion: number;
  counter: number | null;
  session: SessionRecord;
  ip?: string;
  userAgent?: string;
  maxSessions: number;
  audit: AuditLog;
};

/** One server-side transaction covers the code, session cap, profile revision and audit event. */
export async function commitPostgresLogin(writer: PostgresWritePool, schema: string, input: LoginCommit): Promise<User | null> {
  const { credential, session, audit } = input;
  const stored = `"${schema}"`;
  const row = await writer.command<{ data: string }>(`
    WITH revision AS (
      UPDATE ${stored}.meta SET value = ((value::bigint) + 2)::text
        WHERE key = 'rev' AND EXISTS (
          SELECT 1 FROM ${stored}.entities WHERE collection = 'users' AND id = @userId AND deleted = 0
            AND version = CAST(@profileVersion AS bigint) AND data ->> 'isActive' IS DISTINCT FROM 'false'
            AND NULLIF(data ->> 'deletedAt', '') IS NULL
        )
        RETURNING value::bigint AS rev
    ),
    credential AS (
      UPDATE ${stored}.user_credentials AS account SET
        failed_attempts = 0, locked_until = NULL, totp_last_counter = COALESCE(CAST(@counter AS bigint), account.totp_last_counter)
      FROM revision WHERE account.user_id = @userId AND account.password_hash = @passwordHash AND lower(account.email) = @email
        AND (account.locked_until IS NULL OR account.locked_until <= @now)
        AND account.must_change_password = CAST(@mustChange AS smallint)
        AND account.totp_enabled = CAST(@totpEnabled AS smallint)
        AND account.totp_secret IS NOT DISTINCT FROM CAST(@totpSecret AS text)
        AND (account.totp_enabled = 0 OR account.totp_last_counter < CAST(@counter AS bigint))
      RETURNING account.user_id, revision.rev
    ),
    profile AS (
      UPDATE ${stored}.entities AS account SET data = jsonb_set(account.data, '{lastLogin}', to_jsonb(CAST(@now AS text))),
        version = account.version + 1, rev = credential.rev - 1, updated_at = @now, updated_by = @userId
      FROM credential WHERE account.collection = 'users' AND account.id = credential.user_id AND account.deleted = 0
        AND account.version = CAST(@profileVersion AS bigint)
      RETURNING account.data::text, credential.rev
    ),
    issued AS (
      INSERT INTO ${stored}.sessions (id, user_id, created_at, expires_at, last_seen_at, ip, user_agent)
        SELECT @sessionId, @userId, @now, @expiresAt, @now, @ip, @agent FROM profile
        RETURNING id
    ),
    trimmed AS (
      DELETE FROM ${stored}.sessions WHERE id IN (
        SELECT id FROM ${stored}.sessions WHERE user_id = @userId AND expires_at > @now AND id <> @sessionId
          ORDER BY last_seen_at DESC, created_at DESC, id DESC OFFSET @retainedSessions
      ) AND EXISTS (SELECT 1 FROM issued)
    ),
    audit AS (
      INSERT INTO ${stored}.entities (collection, id, data, position, version, rev, deleted, created_at, updated_at, updated_by)
        SELECT 'auditLogs', @auditId, CAST(@audit AS jsonb),
          (SELECT COALESCE(MIN(position), 0) - 1 FROM ${stored}.entities WHERE collection = 'auditLogs' AND deleted = 0),
          1, profile.rev, 0, @now, @now, @userId FROM profile, issued
    )
    SELECT profile.data FROM profile, issued
  `, {
    passwordHash: credential.passwordHash, email: credential.email.toLowerCase(), userId: credential.userId,
    mustChange: Number(credential.mustChangePassword), totpEnabled: Number(credential.totpEnabled), totpSecret: input.storedTotp,
    profileVersion: input.profileVersion, counter: input.counter, now: session.createdAt, expiresAt: session.expiresAt,
    sessionId: session.id, ip: input.ip ?? null, agent: (input.userAgent ?? '').slice(0, 300),
    retainedSessions: Math.max(0, input.maxSessions - 1), auditId: audit.id, audit: JSON.stringify(audit),
  });
  return row ? JSON.parse(row.data) as User : null;
}

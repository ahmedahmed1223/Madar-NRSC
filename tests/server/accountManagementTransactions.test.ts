import { expect, it } from 'vitest';
import { executeAccountManagement, readAccountPasswordReset } from '../../src/server/accountManagement';
import { buildAuthContext, hashPassword } from '../../src/server/auth';
import { createTestServer } from '../helpers';

it('rejects a stale password reset and revokes sessions only after a fresh reset', async () => {
  const { db, config, close } = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  const actor = { userId: 'usr-1', sessionId: 'account-manager' };
  try {
    db.createSession(actor.sessionId, actor.userId, 60_000, undefined, undefined);
    db.createSession('managed-user', 'usr-2', 60_000, undefined, undefined);
    const auth = buildAuthContext(db, db.getRow('users', actor.userId)!.d, actor.sessionId);
    const check = () => readAccountPasswordReset(db, auth, 'usr-2', config);
    const original = check();
    db.setPassword('usr-2', 'editor@akhbar.tv', await hashPassword('ConcurrentChange2026'), false);
    const hash = await hashPassword('ManagementReset2026');
    const execute = (snapshot: ReturnType<typeof check>) => db.transaction(() => executeAccountManagement(db, auth, {
      kind: 'accountPasswordReset',
      input: {
        targetId: 'usr-2', hash, tempPasswordHours: config.tempPasswordHours,
        expectedPolicyVersion: snapshot.policyVersion, expectedTargetVersion: snapshot.targetVersion,
      },
    }));
    expect(() => execute(original)).toThrow(expect.objectContaining({ status: 409 }));
    expect(db.getSession('managed-user')).not.toBeNull();
    expect(execute(check())).toMatchObject({ success: true, expiresAt: expect.any(String) });
    expect(db.getCredentials('usr-2')).toMatchObject({ passwordHash: hash, mustChangePassword: true });
    expect(db.getSession('managed-user')).toBeNull();
    expect(db.listCollection('auditLogs').filter(row => row.d.actionType === 'PASSWORD_RESET')).toHaveLength(1);
  } finally { close(); }
});

it('revokes other devices while keeping the administrator’s requesting session', async () => {
  const { db, close } = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  try {
    db.createSession('account-manager', 'usr-1', 60_000, undefined, undefined);
    db.createSession('other-admin-device', 'usr-1', 60_000, undefined, undefined);
    db.createSession('other-user-device', 'usr-2', 60_000, undefined, undefined);
    const auth = buildAuthContext(db, db.getRow('users', 'usr-1')!.d, 'account-manager');
    db.transaction(() => executeAccountManagement(db, auth, {
      kind: 'accountRevokeSessions',
      input: { targetId: 'usr-1' },
    }));
    expect(db.getSession('account-manager')).not.toBeNull();
    expect(db.getSession('other-admin-device')).toBeNull();
    expect(db.getSession('other-user-device')).not.toBeNull();
    expect(db.listCollection('auditLogs').find(row => row.d.actionType === 'SESSIONS_REVOKED')?.d)
      .toMatchObject({ userId: 'usr-1', targetId: 'usr-1', severity: 'SECURITY' });
  } finally { close(); }
});

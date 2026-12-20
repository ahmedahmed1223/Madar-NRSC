import { expect, it } from 'vitest';
import request from 'supertest';
import { createTestServer, DEMO_PASSWORD, loginAgent } from '../helpers';
import { generateTotpSecret, totpCounter } from '../../src/server/totp';
import { buildAuthContext } from '../../src/server/auth';
import { privilegedPermissions } from '../../src/server/privilegedTotp';

const H = { 'X-NRCS-Client': 'web' };
const endpoint = '/api/v1/admin/account-security/policy';

it('requires verified enrollment and two usable administrators before opt-in, then prevents downgrades and unenrolled promotions', async () => {
  const server = await createTestServer();
  const { db, app } = server;
  try {
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const initial = (await admin.get(endpoint).expect(200)).body;
    const save = (required: boolean, policyVersion = initial.version) => admin.put(endpoint).set(H).send({
      ...initial.policy, requirePrivilegedTotp: required, policyVersion,
    });
    expect(initial.policy.requirePrivilegedTotp).toBeFalsy();
    expect(initial.totp.canEnable).toBe(false);
    expect(initial.totp.missing).toBeGreaterThan(0);
    expect(Object.keys(initial.totp).sort()).toEqual(['canEnable', 'covered', 'missing', 'recoveryAdmins']);
    await save(true).expect(403);
    const primary = db.getCredentialsByEmail('admin@akhbar.tv')!.userId;
    const editor = db.getCredentialsByEmail('editor@akhbar.tv')!.userId;
    const backup = db.getCredentialsByEmail('director@akhbar.tv')!.userId;
    const enroll = (id: string) => db.setTotp(id, generateTotpSecret(), true, totpCounter());
    enroll(primary);
    await save(true).expect(409);
    for (const row of db.listCollection('users')) {
      if (row.id === backup || row.id === primary) continue;
      const actor = buildAuthContext(db, row.d, '');
      if (privilegedPermissions.some(actor.can)) enroll(row.id);
    }
    const director = db.getRow('users', backup)!;
    enroll(backup);
    expect((await admin.get(endpoint)).body.totp).toMatchObject({ missing: 0, recoveryAdmins: 1, canEnable: false });
    await save(true).expect(409);
    db.writeRow('users', backup, { ...director.d, role: 'SUPER_ADMIN' }, director.p, null);
    enroll(backup);
    const managerCredentials = db.getCredentials(backup)!;
    db.setPassword(backup, managerCredentials.email, managerCredentials.passwordHash, true);
    expect((await admin.get(endpoint)).body.totp.canEnable).toBe(false);
    await save(true).expect(409);
    db.setPassword(backup, managerCredentials.email, managerCredentials.passwordHash, false);
    enroll(backup);
    expect((await admin.get(endpoint)).body.totp.canEnable).toBe(true);
    const saved = (await save(true).expect(200)).body;
    expect(saved.policy.requirePrivilegedTotp).toBe(true);
    await save(false).expect(409);
    // A legacy password-policy form lacks the new switch and must preserve it.
    expect((await admin.put(endpoint).set(H).send(initial.policy)).body.policy.requirePrivilegedTotp).toBe(true);
    const login = (email: string) => request(app).post('/api/v1/auth/login').set(H).send({ email, password: DEMO_PASSWORD });
    expect((await login('admin@akhbar.tv')).body.code).toBe('TOTP_REQUIRED');
    await login('reporter@akhbar.tv').expect(200);
    await admin.post('/api/v1/auth/2fa/disable').set(H).send({ password: DEMO_PASSWORD, code: '000000' }).expect(409);
    await admin.post('/api/v1/users/' + editor + '/2fa/reset').set(H).expect(409);
    expect(db.getCredentials(editor)?.totpEnabled).toBe(true);
    const newEmail = 'totp-hire@example.test';
    const creation = await admin.post('/api/v1/users').set(H).send({
      user: { fullName: 'موظف اختبار', role: 'EDITOR', email: newEmail }, password: 'Temporary-8877-Fresh',
    });
    expect(creation.status).toBe(403);
    expect(creation.body.error).toContain('التحقق بخطوتين');
    expect(db.getCredentialsByEmail(newEmail)).toBeNull();
    const reporter = db.getRow('users', db.getCredentialsByEmail('reporter@akhbar.tv')!.userId)!;
    const grant = () => admin.post('/api/v1/data/sync').set(H).send({ ops: [{
      c: 'users', id: reporter.id, op: 'upsert', baseV: reporter.v,
      d: { ...reporter.d, customPermissions: ['news.approve'], twoFactorEnabled: true },
    }] });
    expect((await grant()).body.results[0]).toMatchObject({ ok: false, message: expect.stringContaining('التحقق بخطوتين') });
    expect(db.getRow('users', reporter.id)?.v).toBe(reporter.v);
    enroll(reporter.id);
    expect((await grant()).body.results[0]).toMatchObject({ ok: true });
    await save(false, saved.version).expect(200);
    expect(db.getCredentials(editor)?.totpEnabled).toBe(true);
  } finally { server.close(); }
});

import { expect, it } from 'vitest';
import request from 'supertest';
import { temporaryPasswordExpired, tempPasswordKey } from '../../src/server/auth';
import { validatePasswordStrength } from '../../src/shared/passwords';
import { createTestServer, DEMO_PASSWORD, loginAgent } from '../helpers';

it('enforces the saved login policy, unlocks an account and expires issued temporary credentials', async () => {
  const server = await createTestServer();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const colleague = await loginAgent(server.app, 'editor@akhbar.tv');
    const account = server.db.getCredentialsByEmail('reporter@akhbar.tv')!;
    const path = '/api/v1/users/' + account.userId;
    const policyRoute = '/api/v1/admin/account-security/policy';
    const settings = { maxAttempts: 3, lockMinutes: 2, minLength: 16, temporaryHours: 4, complexity: 'letters-digits-symbol' } as const;
    const headers = { 'X-NRCS-Client': 'web' };

    expect((await colleague.put(policyRoute).set(headers).send(settings)).status).toBe(403);
    expect((await colleague.post(path + '/unlock').set(headers)).status).toBe(403);
    expect((await admin.put(policyRoute).set(headers).send({ ...settings, maxAttempts: 0 })).status).toBe(400);
    expect((await admin.put(policyRoute).set(headers).send(settings)).body.policy).toEqual(settings);
    expect((await admin.get(policyRoute)).body.policy).toEqual(settings);

    const signIn = (password: string) => request(server.app).post('/api/v1/auth/login').set(headers)
      .send({ email: account.email, password });
    for (let attempt = 0; attempt < settings.maxAttempts; attempt++) expect((await signIn('incorrect test password')).status).toBe(401);
    const denied = await signIn(DEMO_PASSWORD);
    expect(denied.status).toBe(423);
    expect(Number(denied.headers['retry-after'])).toBeGreaterThan(85);
    const status = await admin.get(path + '/security');
    expect(status.body.lockedUntil).toBeTruthy();
    expect(status.body).not.toHaveProperty('passwordHash');
    expect((await admin.post(path + '/unlock').set(headers)).status).toBe(200);
    expect((await admin.get(path + '/security')).body).toMatchObject({ lockedUntil: null, failedAttempts: 0 });
    expect((await signIn(DEMO_PASSWORD)).status).toBe(200);

    expect((await admin.post(path + '/password').set(headers).send({ password: 'LettersAndDigits1234' })).status).toBe(400);
    const issued = await admin.post(path + '/password').set(headers).send({ generate: true });
    expect(issued.status).toBe(200);
    expect(issued.headers['cache-control']).toBe('no-store');
    expect(validatePasswordStrength(issued.body.password, settings)).toBeNull();
    expect(Date.parse(issued.body.expiresAt) - Date.now()).toBeGreaterThan(3.9 * 3600000);
    expect((await admin.get(path + '/security')).body).toMatchObject({ mustChangePassword: true, temporaryExpiresAt: issued.body.expiresAt });
    expect((await signIn(issued.body.password)).body.mustChangePassword).toBe(true);

    expect((await admin.put(policyRoute).set(headers).send({ ...settings, temporaryHours: 8, complexity: 'length' })).status).toBe(200);
    expect((await admin.get(path + '/security')).body.temporaryExpiresAt).toBe(issued.body.expiresAt);
    server.db.setMeta(tempPasswordKey(account.userId), new Date(Date.now() - 60_000).toISOString());
    expect(temporaryPasswordExpired(server.db, account.userId)).toBe(true);
    expect((await signIn(issued.body.password)).body.code).toBe('TEMP_PASSWORD_EXPIRED');
  } finally { server.close(); }
});

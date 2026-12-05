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

it('applies independent character and word rules to account creation, changes and temporary credentials', async () => {
  const server = await createTestServer();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const path = '/api/v1/admin/account-security/policy';
    const headers = { 'X-NRCS-Client': 'web' };
    const settings = {
      maxAttempts: 5, lockMinutes: 15, minLength: 10, temporaryHours: 12, complexity: 'custom',
      requiredClasses: ['uppercase', 'lowercase', 'digit', 'symbol'], minWords: 3,
    } as const;
    expect((await admin.put(path).set(headers).send({ ...settings, requiredClasses: [] })).status).toBe(400);
    expect((await admin.put(path).set(headers).send({ ...settings, requiredClasses: ['unsupported'] })).status).toBe(400);
    expect((await admin.put(path).set(headers).send({ ...settings, minWords: 21 })).status).toBe(400);
    expect((await admin.put(path).set(headers).send(settings)).status).toBe(200);
    expect((await admin.get(path)).body.policy).toMatchObject(settings);

    const staff = await loginAgent(server.app, 'reporter@akhbar.tv');
    const info = await staff.get('/api/v1/auth/me');
    expect(info.body.passwordRules).toEqual({
      minLength: 10, complexity: 'custom', requiredClasses: settings.requiredClasses, minWords: 3,
    });
    const user = { fullName: 'حساب اختبار السياسة', email: 'policy-test@akhbar.tv', role: 'JOURNALIST' };
    expect((await admin.post('/api/v1/users').set(headers).send({ user, password: 'Ab!MissingWords99' })).status).toBe(400);
    const acceptedPassword = 'Qx! مادة مقطع ٩';
    expect((await admin.post('/api/v1/users').set(headers).send({ user, password: acceptedPassword })).status).toBe(201);
    const change = (newPassword: string) => staff.post('/api/v1/auth/change-password').set(headers).send({
      currentPassword: DEMO_PASSWORD, newPassword,
    });
    expect((await change('نص عربي طويل ٩ !')).status).toBe(400);
    expect((await change(acceptedPassword)).status).toBe(200);
    const issued = await admin.post('/api/v1/users/' + info.body.user.id + '/password').set(headers).send({ generate: true });
    expect(issued.status).toBe(200);
    expect(issued.body.password.trim().split(/\s+/u)).toHaveLength(3);
    expect(issued.body.password).toMatch(/[A-Z]/);
    expect(issued.body.password).toMatch(/[a-z]/);
    expect(issued.body.password).toMatch(/[0-9]/);
    expect(issued.body.password).toMatch(/[!@#%+=?]/);
  } finally { server.close(); }
});

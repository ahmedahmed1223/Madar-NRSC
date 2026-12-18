import { expect, it } from 'vitest';
import request from 'supertest';
import { tempPasswordKey } from '../../src/server/auth';
import { createTestServer, loginAgent } from '../helpers';

// Reported field case: temporary password changed by the employee, then the new password stopped working later.
it('keeps the employee-chosen password valid after the temporary password window has passed', async () => {
  const server = await createTestServer();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const account = server.db.getCredentialsByEmail('reporter@akhbar.tv')!;
    const headers = { 'X-NRCS-Client': 'web' };
    const issued = await admin.post('/api/v1/users/' + account.userId + '/password').set(headers).send({ generate: true });
    expect(issued.status).toBe(200);

    const user = request.agent(server.app);
    const first = await user.post('/api/v1/auth/login').set(headers).send({ email: account.email, password: issued.body.password });
    expect(first.body.mustChangePassword).toBe(true);
    const chosen = 'Chosen-Pass-2026-Madar';
    const changed = await user.post('/api/v1/auth/change-password').set(headers)
      .send({ currentPassword: issued.body.password, newPassword: chosen });
    expect(changed.status).toBe(200);
    expect(server.db.getMeta(tempPasswordKey(account.userId)) || '').toBe('');

    // Even if a stale expiry marker survived, the account no longer carries a temporary password.
    server.db.setMeta(tempPasswordKey(account.userId), new Date(Date.now() - 3_600_000).toISOString());
    const later = await request(server.app).post('/api/v1/auth/login').set(headers).send({ email: account.email, password: chosen });
    expect(later.status).toBe(200);
    expect(later.body.mustChangePassword).toBeFalsy();
    const old = await request(server.app).post('/api/v1/auth/login').set(headers).send({ email: account.email, password: issued.body.password });
    expect(old.status).toBe(401);
  } finally { server.close(); }
});

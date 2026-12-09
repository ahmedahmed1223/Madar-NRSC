import request from 'supertest';
import { expect, it } from 'vitest';
import { seedDatabase } from '../../src/server/seed';
import { createTestServer, DEMO_PASSWORD } from '../helpers';

const accounts = ['admin', 'editor', 'journalist', 'producer', 'presenter', 'reporter', 'media', 'director', 'trainee', 'crew'];
const login = (app: Awaited<ReturnType<typeof createTestServer>>['app'], email: string) =>
  request(app).post('/api/v1/auth/login').set('X-NRCS-Client', 'web').send({ email, password: DEMO_PASSWORD });

it('seeds and advertises only the new addresses while preserving an existing stored demo login', async () => {
  const { app, db, config, close } = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  try {
    const advertised = (await request(app).get('/api/v1/auth/demo-accounts').expect(200)).body.data.accounts;
    expect(advertised.map((account: { email: string }) => account.email).sort()).toEqual(
      accounts.map(name => name + '@madar.tv').sort(),
    );
    await login(app, 'reporter@madar.tv').expect(200);
    await login(app, 'reporter@akhbar.tv').expect(401);

    // Simulate a pre-existing installation before restart. This is not a migration.
    const id = 'usr-6';
    const existing = db.getRow('users', id)!;
    const credentials = db.getCredentials(id)!;
    const prior = 'reporter@akhbar.tv';
    db.writeRow('users', id, { ...existing.d, email: prior }, existing.p, null);
    db.setPassword(id, prior, credentials.passwordHash, false);
    await seedDatabase(db, config);
    expect(db.getRow('users', id)?.d.email).toBe(prior);
    expect(db.getCredentials(id)?.email).toBe(prior);
    expect(db.getCredentialsByEmail('reporter@madar.tv')).toBeNull();
    await login(app, prior).expect(200);
  } finally { close(); }
});

it('does not seed or advertise these accounts when demo data is disabled', async () => {
  const { app, db, close } = await createTestServer({ DATABASE_ENGINE: 'sqlite', SEED_DEMO_DATA: 'false' });
  try {
    expect(db.listCollection('users').some(user => accounts.some(name => user.d.email === name + '@madar.tv'))).toBe(false);
    expect((await request(app).get('/api/v1/auth/demo-accounts').expect(200)).body.data).toEqual({ accounts: [] });
  } finally { close(); }
});

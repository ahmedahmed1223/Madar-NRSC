import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

it('rejects malformed guest contact email on create and change while allowing it to be cleared', async () => {
  const server = await createTestServer();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const id = 'guest-email-regression';
    const write = async (email: string | undefined, baseV?: number) => {
      const response = await admin.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
        .send({ ops: [{ c: 'guests', id, op: 'upsert', baseV, d: {
          id, fullName: 'ضيف اختبار البريد', organization: 'مؤسسة', jobTitle: 'باحث', specialty: 'سياسة', email,
        } }] }).expect(200);
      return response.body.results[0];
    };

    expect(await write('missing-at.example.org')).toMatchObject({ ok: false, message: expect.stringMatching(/البريد الإلكتروني/) });
    expect(server.db.getRow('guests', id)).toBeNull();

    const saved = await write('guest@example.org');
    expect(saved).toMatchObject({ ok: true });
    expect(await write('wrong email', saved.row.v)).toMatchObject({ ok: false, message: expect.stringMatching(/البريد الإلكتروني/) });
    expect(server.db.getRow('guests', id)?.d.email).toBe('guest@example.org');
    expect(await write(undefined, saved.row.v)).toMatchObject({ ok: true });
    expect(server.db.getRow('guests', id)?.d.email).toBeUndefined();
  } finally {
    server.close();
  }
});

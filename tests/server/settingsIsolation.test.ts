import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { departmentsOf } from '../../src/shared/departments';

it('keeps legacy department routing isolated between interleaved database instances', async () => {
  const first = await createTestServer();
  const second = await createTestServer();
  try {
    const configure = (server: typeof first, id: string) => {
      const settings = server.db.getRow('settings', 'singleton')!;
      server.db.writeRow('settings', settings.id, { ...settings.d, departments: [...departmentsOf(settings.d), { id, name: 'القسم المشترك' }] }, settings.p, null);
      const person = server.db.getRow('users', 'usr-3')!;
      const { departmentId: _old, ...user } = person.d;
      server.db.writeRow('users', person.id, { ...user, department: 'القسم المشترك', stationId: 'gaza' }, person.p, null);
    };
    configure(first, 'department-first'); configure(second, 'department-second');
    const firstAdmin = await loginAgent(first.app, 'admin@akhbar.tv');
    const secondAdmin = await loginAgent(second.app, 'admin@akhbar.tv');
    const firstReader = await loginAgent(first.app, 'journalist@akhbar.tv');
    const secondReader = await loginAgent(second.app, 'journalist@akhbar.tv');
    for (const [admin, departmentId, id] of [[firstAdmin, 'department-first', 'request-first'], [secondAdmin, 'department-second', 'request-second']] as const) {
      const created = await admin.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [{ c: 'requests', id, op: 'upsert', d: { id, title: 'طلب مخصص', type: 'GENERAL', departmentId, stationId: 'gaza', addressedToId: 'usr-3', details: 'تفاصيل التنفيذ', status: 'OPEN', priority: 'NORMAL' } }] });
      expect(created.body.results[0]).toMatchObject({ ok: true });
    }
    for (const [reader, id, other] of [[secondReader, 'request-second', 'request-first'], [firstReader, 'request-first', 'request-second'], [secondReader, 'request-second', 'request-first']] as const) {
      const projection = await reader.get('/api/v1/data');
      expect(projection.body.collections.requests.some((row: any) => row.id === id)).toBe(true);
      expect(projection.body.collections.requests.some((row: any) => row.id === other)).toBe(false);
    }
  } finally { first.close(); second.close(); }
});

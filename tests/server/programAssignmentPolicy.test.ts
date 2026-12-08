import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

it('requires a current visible producer account for a changed selection but preserves historical names', async () => {
  const server = await createTestServer();
  const { db, app } = server;
  try {
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const save = async (id: string, d: object, baseV = 0) => (await admin.post('/api/v1/data/sync')
      .set('X-NRCS-Client', 'web').send({ ops: [{ c: 'programs', op: 'upsert', id, d, baseV }] }).expect(200)).body.results[0];
    const producer = db.getRow('users', 'usr-4')!;
    const reporter = db.getRow('users', 'usr-3')!;
    const id = 'program-assignment-policy-fixture';
    const program = { id, name: 'اختيار المنتج', typeId: 'pt-1', producerAssignment: 'ASSIGNED' };
    expect(await save(id, { ...program, producerId: '', producerName: 'اسم غير مسجل' })).toMatchObject({ ok: false });
    expect(await save(id, { ...program, producerId: reporter.id, producerName: reporter.d.fullName })).toMatchObject({ ok: false });
    expect(await save(id, { ...program, producerId: producer.id, producerName: 'اسم لا يطابق الحساب' })).toMatchObject({ ok: false });
    expect(await save(id, { ...program, producerId: producer.id, producerName: producer.d.fullName })).toMatchObject({ ok: true });
    const saved = db.getRow('programs', id)!;
    db.writeRow('users', producer.id, { ...producer.d, isActive: false }, producer.p, null);
    expect(await save(id + '-fresh', { ...program, id: id + '-fresh', producerId: producer.id, producerName: producer.d.fullName })).toMatchObject({ ok: false });
    expect(await save(id, { ...saved.d, description: 'تعديل لا يغيّر المنتج السابق' }, saved.v)).toMatchObject({ ok: true });
    const retained = db.getRow('programs', id)!;
    expect(retained.d).toMatchObject({ producerId: producer.id, producerName: producer.d.fullName });

    const oldId = 'historical-program-without-role-id';
    const old = db.writeRow('programs', oldId, { id: oldId, name: 'برنامج تاريخي',
      producerName: 'اسم المنتج المحفوظ دون حساب', studioName: 'استديو تاريخي' }, 0, null);
    expect(await save(oldId, { ...old.d, producerAssignment: 'ASSIGNED', producerId: '',
      studioAssignment: 'ASSIGNED', description: 'تحديث وصف قديم' }, old.v)).toMatchObject({ ok: true });
    expect(db.getRow('programs', oldId)?.d).toMatchObject({ producerName: old.d.producerName, studioName: old.d.studioName });
  } finally { server.close(); }
});

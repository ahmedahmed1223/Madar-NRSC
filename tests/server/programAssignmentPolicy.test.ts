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

it('accepts new presenter and studio assignments only from the current employee and resource records', async () => {
  const { db, app, close } = await createTestServer();
  try {
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const save = async (id: string, d: object, baseV = 0) => (await admin.post('/api/v1/data/sync')
      .set('X-NRCS-Client', 'web').send({ ops: [{ c: 'programs', op: 'upsert', id, d: { id, name: id, ...d }, baseV }] }).expect(200)).body.results[0];
    const presenter = db.getRow('users', 'usr-5')!;
    const reporter = db.getRow('users', 'usr-3')!;
    const employee = { presenterAssignment: 'ASSIGNED', presenterId: presenter.id, presenterName: presenter.d.fullName };
    expect(await save('strict-1', { ...employee, presenterId: '', presenterName: 'مذيع خارج دليل الموظفين' })).toMatchObject({ ok: false });
    expect(await save('strict-2', { ...employee, presenterId: reporter.id, presenterName: reporter.d.fullName })).toMatchObject({ ok: false });
    expect(await save('strict-3', { ...employee, presenterName: 'لا يطابق الحساب' })).toMatchObject({ ok: false });
    expect(await save('strict-4', { studioName: 'غير موجود في الموارد' })).toMatchObject({ ok: false });
    const resource = { id: 'strict-studio-resource', name: 'استديو الموظفين', kind: 'STUDIO', isActive: true };
    db.writeRow('resources', resource.id, resource, 0, null);
    expect(await save('strict-5', { ...employee, studioAssignment: 'ASSIGNED', studioName: resource.name })).toMatchObject({ ok: true });
    const saved = db.getRow('programs', 'strict-5')!;
    expect(saved.d).toMatchObject({ ...employee, studioName: resource.name });
    db.writeRow('resources', resource.id, { ...resource, isActive: false }, 0, null);
    db.writeRow('users', presenter.id, { ...presenter.d, isActive: false }, presenter.p, null);
    expect(await save('strict-6', employee)).toMatchObject({ ok: false });
    expect(await save('strict-7', { studioAssignment: 'ASSIGNED', studioName: resource.name })).toMatchObject({ ok: false });
    expect(await save('strict-5', { ...saved.d, description: 'تحديث تاريخي' }, saved.v)).toMatchObject({ ok: true });
    const old = db.writeRow('programs', 'strict-old', { id: 'strict-old', name: 'قديمة', presenterName: 'مذيع قديم خارجي' }, 0, null);
    expect(await save(old.id, { ...old.d, presenterAssignment: 'ASSIGNED', presenterId: '' }, old.v)).toMatchObject({ ok: true });
  } finally { close(); }
});

it('cannot attach a presenter or studio outside the program editor’s station scope', async () => {
  const { db, app, close } = await createTestServer();
  try {
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, stations: [
      { id: 'gaza', name: 'غزة', isMain: true }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
      { id: 'istanbul', name: 'إسطنبول', linkedIds: [] },
    ] }, settings.p, null);
    const reporter = db.getRow('users', 'usr-3')!;
    const presenter = db.getRow('users', 'usr-5')!;
    db.writeRow('users', reporter.id, { ...reporter.d, stationId: 'beirut', managedStationIds: [],
      customPermissions: ['programs.manage'] }, reporter.p, null);
    db.writeRow('users', presenter.id, { ...presenter.d, stationId: 'istanbul' }, presenter.p, null);
    db.writeRow('resources', 'remote-studio', { id: 'remote-studio', name: 'استديو خارج النطاق',
      kind: 'STUDIO', stationId: 'istanbul', isActive: true }, 0, null);
    const actor = await loginAgent(app, reporter.d.email);
    const save = async (id: string, d: object) => (await actor.post('/api/v1/data/sync')
      .set('X-NRCS-Client', 'web').send({ ops: [{ c: 'programs', op: 'upsert', id, d: { id, name: id, ...d }, baseV: 0 }] }).expect(200)).body.results[0];
    expect(await save('scoped-none', { presenterAssignment: 'NONE', presenterName: '', presenterId: '' })).toMatchObject({ ok: true });
    expect(await save('scoped-presenter', { presenterAssignment: 'ASSIGNED', presenterName: presenter.d.fullName,
      presenterId: presenter.id })).toMatchObject({ ok: false });
    expect(await save('scoped-studio', { studioAssignment: 'ASSIGNED', studioName: 'استديو خارج النطاق' })).toMatchObject({ ok: false });
    expect(db.getRow('programs', 'scoped-presenter')).toBeFalsy();
    expect(db.getRow('programs', 'scoped-studio')).toBeFalsy();
  } finally { close(); }
});

import { expect, it, vi } from 'vitest';
import * as authority from '../../src/server/newsStationBindingRehearsal';
import { createTestServer, loginAgent } from '../helpers';

it('stamps immutable initial creator and station only for explicit, authorized canonical newsroom creates', async () => {
  const { app, db, close } = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  try {
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, stations: [
      { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
    ], moduleAccess: {} }, settings.p, null);
    const editor = db.getRow('users', 'usr-2')!;
    db.writeRow('users', editor.id, { ...editor.d, stationId: 'gaza' }, editor.p, null);
    const peer = db.getRow('users', 'usr-3')!;
    db.writeRow('users', peer.id, { ...peer.d, stationId: 'beirut', customPermissions: [
      'news.view', 'news.create', 'news.edit_any', '!system.settings',
    ] }, peer.p, null);
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const actor = await loginAgent(app, editor.d.email);
    const externalStation = await loginAgent(app, peer.d.email);
    const draft = (id: string, authorId = editor.id) => ({ id, title: 'مسودة اختبار', status: 'DRAFT', authorId });
    const request = (who: typeof admin, id: string, d: object, baseV = 0) =>
      who.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [{ c: 'news', op: 'upsert', id, d, baseV }] });
    const save = async (who: typeof admin, id: string, d: object, baseV = 0) =>
      (await request(who, id, d, baseV).expect(200)).body.results[0];
    const prefix = 'news_station_binding_rehearsal:';
    const legacy = draft('scoped-news-legacy');
    expect((await save(actor, legacy.id, legacy)).ok).toBe(true);
    expect(db.listMetadataWithPrefix(prefix)).toEqual([]);
    authority.armNewsStationBindingRehearsal(db);
    expect((await save(actor, legacy.id, { ...legacy, title: 'تحديث قديم' }, db.getRow('news', legacy.id)!.v)).ok).toBe(true);
    const ordinary = draft('scoped-news-ordinary');
    expect((await save(actor, ordinary.id, ordinary)).ok).toBe(true);
    expect(db.listMetadataWithPrefix(prefix)).toEqual([]);

    const bound = draft('scoped-news-bound', 'usr-3');
    expect(await save(actor, bound.id, { ...bound, initialStationId: 'beirut' })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(await save(admin, bound.id, { ...bound, initialStationId: 'missing' })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(await save(admin, bound.id, { ...bound, initialStationId: 'gaza', newsStationBinding: {} })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    const created = await save(actor, bound.id, { ...bound, initialStationId: 'gaza' });
    expect(created.ok).toBe(true);
    expect(created.row.d).not.toHaveProperty('initialStationId');
    expect(created.row.d).not.toHaveProperty('newsStationBinding');
    expect(authority.rehearsalNewsStationBinding(db, bound.id)).toEqual({ version: 1, stationId: 'gaza', initialCreatorId: editor.id });
    expect(await save(admin, bound.id, { ...created.row.d, initialStationId: 'beirut' }, created.row.v)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    const edited = await save(admin, bound.id, { ...created.row.d, authorId: 'usr-4' }, created.row.v);
    expect(edited.ok).toBe(true);
    expect(edited.row.d.authorId).toBe('usr-4');
    expect(edited.row.d).not.toHaveProperty('initialCreatorId');
    expect(await save(externalStation, bound.id, { ...edited.row.d, title: 'طلب تعديل خارج المحطة' }, created.row.v))
      .toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(db.getRow('news', bound.id)?.v).toBe(edited.row.v);
    expect(authority.rehearsalNewsStationBinding(db, bound.id)).toEqual({ version: 1, stationId: 'gaza', initialCreatorId: editor.id });
    expect(authority.rehearsalNewsStationBinding(db, legacy.id)).toBeNull();

    const rev = db.currentRev();
    const fail = draft('scoped-news-rollback');
    const setMeta = db.setMeta.bind(db);
    const spy = vi.spyOn(db, 'setMeta').mockImplementation((key, value) => {
      setMeta(key, value);
      if (key === prefix + 'v1:' + fail.id) throw new Error('controlled rollback');
    });
    try {
      const failed = await request(actor, fail.id, { ...fail, initialStationId: 'gaza' }).expect(500);
      expect(failed.text).not.toContain('controlled rollback');
    } finally { spy.mockRestore(); }
    expect(db.getRow('news', fail.id)).toBeNull();
    expect(authority.rehearsalNewsStationBinding(db, fail.id)).toBeNull();
    expect(db.currentRev()).toBe(rev);
    expect(db.listMetadataWithPrefix(prefix)).toHaveLength(1);
  } finally { close(); }
});

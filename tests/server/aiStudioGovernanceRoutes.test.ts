import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

const path = '/api/v1/ai-studio/governance';
const web = { 'X-NRCS-Client': 'web' };
const scope = { domain: 'news', stationId: 'gaza', departmentId: 'newsroom' };
const original = 'تعليمة للاختبار المحلي. اربط كل ادعاء باقتباس واضح من المادة الأصلية.';
const revised = 'تعليمة محدثة للاختبار المحلي. أظهر اختلاف التواريخ بين المصادر.';
const payload = {
  action: 'save-draft', key: 'fixture-editorial-style', title: 'تعليمة التحقق من المصادر',
  domain: 'news', scope, body: original, expectedRevision: 0,
};

it('publishes station-scoped prompt revisions and exposes only the approved local guidance', async () => {
  const fixture = await createTestServer();
  try {
    const settings = fixture.db.getRow('settings', 'singleton')!;
    fixture.db.writeRow('settings', 'singleton', { ...settings.d, stations: [
      { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
    ] }, settings.p, null);
    for (const [id, stationId] of [['usr-1','gaza'],['usr-2','gaza'],['usr-3','beirut']]) {
      const user = fixture.db.getRow('users', id)!;
      fixture.db.writeRow('users', id, { ...user.d, stationId, departmentId: 'newsroom' }, user.p, null);
    }
    const owner = await loginAgent(fixture.app, 'admin@akhbar.tv');
    const reviewer = await loginAgent(fixture.app, 'editor@akhbar.tv');
    const other = await loginAgent(fixture.app, 'journalist@akhbar.tv');
    const guidance = path + '/guidance?domain=news';
    const saved = await owner.post(path).set(web).send(payload).expect(200);
    const revision = saved.body.data.prompts[0].revision;
    expect((await reviewer.get(guidance).expect(200)).body.data.instructions).toEqual([]);
    const publish = { action: 'publish', key: payload.key, domain: 'news', version: 1, expectedRevision: revision };
    await other.post(path).set(web).send(publish).expect(403);
    const active = await owner.post(path).set(web).send(publish).expect(200);
    expect((await reviewer.get(guidance).expect(200)).body.data.instructions).toEqual([
      { key: payload.key, title: payload.title, version: 1, body: original },
    ]);
    expect((await other.get(path).expect(200)).text).not.toContain(original);

    await owner.post(path).set(web).send({ ...payload, body: revised, expectedRevision: revision }).expect(409);
    const next = await owner.post(path).set(web).send({ ...payload, body: revised, expectedRevision: active.body.data.prompts[0].revision }).expect(200);
    await owner.post(path).set(web).send({ ...publish, expectedRevision: revision }).expect(409);
    const updated = await owner.post(path).set(web).send({ ...publish, version: 2, expectedRevision: next.body.data.prompts[0].revision }).expect(200);
    const rollback = await owner.post(path).set(web).send({ ...publish, action: 'revert', expectedRevision: updated.body.data.prompts[0].revision }).expect(200);
    expect(rollback.body.data.prompts[0]).toMatchObject({ activeVersion: 2, versions: expect.arrayContaining([
      expect.objectContaining({ number: 3, status: 'draft', body: original }),
    ]) });
  } finally {
    fixture.close();
  }
});

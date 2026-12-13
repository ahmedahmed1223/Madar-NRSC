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
      fixture.db.writeRow('users', id, { ...user.d, stationId, departmentId: 'newsroom',
        ...(id === 'usr-2' && { customPermissions: ['news.review', '!news.edit_any', '!news.edit_own', '!news.create'] }) }, user.p, null);
    }
    const owner = await loginAgent(fixture.app, 'admin@akhbar.tv');
    const reviewer = await loginAgent(fixture.app, 'editor@akhbar.tv');
    const other = await loginAgent(fixture.app, 'journalist@akhbar.tv');
    const guidance = path + '/guidance?domain=news';
    const saved = await owner.post(path).set(web).send(payload).expect(200);
    const revision = saved.body.data.prompts[0].revision;
    expect((await reviewer.get(guidance).expect(200)).body.data.instructions).toEqual([]);
    const publish = { action: 'publish', key: payload.key, domain: 'news', scope, version: 1, expectedRevision: revision };
    expect(saved.body.data.prompts[0].versions[0].canPublish).toBe(false);
    const view = (await reviewer.get(path).expect(200)).body.data;
    expect(view.permissions.news).toMatchObject({ review: true, manage: false });
    expect(view.prompts[0].versions[0]).toMatchObject({ title: payload.title, canPublish: true, body: original });
    expect(view.prompts[0].versions[0].createdBy).toBeUndefined();
    await owner.post(path).set(web).send(publish).expect(403).expect(({ body }) => {
      expect(body.code).toBe('AI_STUDIO_INDEPENDENT_REVIEW');
    });
    await reviewer.post(path).set(web).send({ ...publish, scope: { ...scope, departmentId: 'other' } }).expect(403);
    await reviewer.post(path).set(web).send({ ...publish, scope: undefined }).expect(400);
    await other.post(path).set(web).send(publish).expect(403);
    const active = await reviewer.post(path).set(web).send(publish).expect(200);
    expect((await reviewer.get(guidance).expect(200)).body.data.instructions).toEqual([
      { key: payload.key, title: payload.title, version: 1, body: original },
    ]);
    expect((await other.get(path).expect(200)).text).not.toContain(original);

    await owner.post(path).set(web).send({ ...payload, body: revised, expectedRevision: revision }).expect(409);
    const changedTitle = 'تعليمة محدثة بانتظار الاعتماد';
    const next = await owner.post(path).set(web).send({ ...payload, title: changedTitle, body: revised, expectedRevision: active.body.data.prompts[0].revision }).expect(200);
    expect((await reviewer.get(guidance).expect(200)).body.data.instructions).toEqual([
      { key: payload.key, title: payload.title, version: 1, body: original },
    ]);
    await owner.post(path).set(web).send({ ...publish, expectedRevision: revision }).expect(409);
    const updated = await reviewer.post(path).set(web).send({ ...publish, version: 2, expectedRevision: next.body.data.prompts[0].revision }).expect(200);
    const rollback = await owner.post(path).set(web).send({ ...publish, action: 'revert', expectedRevision: updated.body.data.prompts[0].revision }).expect(200);
    expect(rollback.body.data.prompts[0]).toMatchObject({ activeVersion: 2, versions: expect.arrayContaining([
      expect.objectContaining({ number: 3, status: 'draft', body: original, title: payload.title, restoredFrom: 1, canPublish: false }),
    ]) });
    const activateRestored = { ...publish, version: 3, expectedRevision: rollback.body.data.prompts[0].revision };
    await owner.post(path).set(web).send(activateRestored).expect(403);
    expect((await reviewer.get(guidance).expect(200)).body.data.instructions).toEqual([
      { key: payload.key, title: changedTitle, version: 2, body: revised },
    ]);
    await reviewer.post(path).set(web).send(activateRestored).expect(200);
    await reviewer.post(path).set(web).send(activateRestored).expect(409);
    expect((await reviewer.get(guidance).expect(200)).body.data.instructions).toEqual([
      { key: payload.key, title: payload.title, version: 3, body: original },
    ]);
    const audit = fixture.db.listCollection('auditLogs').filter(row => row.d.targetId === payload.key).map(row => row.d);
    const approvals = audit.filter(row => row.actionType === 'AI_STUDIO_PROMPT_PUBLISHED');
    expect(approvals).toHaveLength(3);
    expect(approvals.every(row => row.userId === 'usr-2')).toBe(true);
    expect(audit.find(row => row.actionType === 'AI_STUDIO_PROMPT_REVERTED')).toMatchObject({
      userId: 'usr-1', details: expect.stringMatching(/1.*3/),
    });
    expect(JSON.stringify(audit)).not.toContain(original);
    expect(JSON.stringify(audit)).not.toContain(revised);
  } finally {
    fixture.close();
  }
});

it('pins the last known legacy title and requires a scoped independent review in programmes', async () => {
  const fixture = await createTestServer();
  try {
    const programme = { ...scope, domain: 'programmes' };
    for (const id of ['usr-1', 'usr-2']) {
      const user = fixture.db.getRow('users', id)!;
      fixture.db.writeRow('users', id, { ...user.d, stationId: programme.stationId,
        departmentId: programme.departmentId, ...(id === 'usr-2' && { customPermissions: ['programs.manage'] }) }, user.p, null);
    }
    const publishedAt = new Date().toISOString();
    fixture.db.setMeta('aiStudio.editorialGovernance.v1', JSON.stringify({
      revision: 2, exemplars: [], reviews: [], prompts: [{
        key: payload.key, title: payload.title, domain: programme.domain, scope: programme, activeVersion: 1, changedAt: publishedAt,
        revision: 2, versions: [{ number: 1, status: 'published', createdBy: 'usr-1', publishedBy: 'usr-2',
          body: original, createdAt: publishedAt, publishedAt }],
      }],
    }));
    const owner = await loginAgent(fixture.app, 'admin@akhbar.tv');
    const reviewer = await loginAgent(fixture.app, 'editor@akhbar.tv');
    await owner.post(path).set(web).send({ ...payload, title: 'عنوان جديد غير معتمد', body: revised,
      domain: programme.domain, scope: programme, expectedRevision: 2 }).expect(200);
    const active = async () => (await owner.get(path + '/guidance?domain=programmes').expect(200)).body.data.instructions;
    expect(await active()).toEqual([{ key: payload.key, title: payload.title, version: 1, body: original }]);
    const command = { action: 'publish', key: payload.key, domain: programme.domain, scope: programme, expectedRevision: 3, version: 2 };
    await owner.post(path).set(web).send(command).expect(403);
    await reviewer.post(path).set(web).send({ ...command, scope: { ...programme, stationId: 'beirut' } }).expect(403);
    await reviewer.post(path).set(web).send({ ...command, scope }).expect(403);
    const user = fixture.db.getRow('users', 'usr-2')!;
    fixture.db.writeRow('users', user.id, { ...user.d, customPermissions: ['!programs.manage'] }, user.p, null);
    await reviewer.post(path).set(web).send(command).expect(403);
    expect(await active()).toEqual([{ key: payload.key, title: payload.title, version: 1, body: original }]);
    fixture.db.writeRow('users', user.id, user.d, user.p, null);
    await reviewer.post(path).set(web).send(command).expect(200);
    expect(await active()).toEqual([{ key: payload.key, title: 'عنوان جديد غير معتمد', version: 2, body: revised }]);
  } finally {
    fixture.close();
  }
});

it('requires independent exemplar review, respects disabled editorialAi module, keeps published titles, and prunes superseded versions', async () => {
  const fixture = await createTestServer();
  try {
    for (const [id, extra] of [['usr-1', {}], ['usr-2', { customPermissions: ['news.review', '!news.edit_any', '!news.edit_own', '!news.create'] }]] as const) {
      const user = fixture.db.getRow('users', id)!;
      fixture.db.writeRow('users', id, { ...user.d, stationId: 'gaza', departmentId: 'newsroom', ...extra }, user.p, null);
    }
    const owner = await loginAgent(fixture.app, 'admin@akhbar.tv');
    const reviewer = await loginAgent(fixture.app, 'editor@akhbar.tv');

    const submitted = await owner.post(path).set(web).send({
      action: 'submit-exemplar', title: 'نموذج خبر تحريري', domain: 'news', scope,
      material: 'صيغة موثقة تعتمد على اقتباس مباشر من البيان الرسمي.', rationale: 'الالتزام بالإسناد الصريح.',
    }).expect(200);
    const exemplar = submitted.body.data.exemplars[0];
    // Dual control: owner has news.approve via admin role, yet must not self-approve own exemplar.
    await owner.post(path).set(web).send({
      action: 'review-exemplar', id: exemplar.id, decision: 'approve', note: 'موافقة ذاتية مرفوضة', expectedRevision: exemplar.revision,
    }).expect(403).expect(({ body }) => expect(body.code).toBe('AI_STUDIO_INDEPENDENT_REVIEW'));
    await reviewer.post(path).set(web).send({
      action: 'review-exemplar', id: exemplar.id, decision: 'approve', note: 'اعتماد مستقل', expectedRevision: exemplar.revision,
    }).expect(200);

    // Disable editorialAi module: news guidance & governance become unavailable while approved exemplar stays hidden.
    const settings = fixture.db.getRow('settings', 'singleton')!;
    fixture.db.writeRow('settings', 'singleton', {
      ...settings.d,
      moduleAccess: { ...settings.d.moduleAccess, editorialAi: { mode: 'disabled' } },
    }, settings.p, null);
    await reviewer.get(path + '/guidance?domain=news').expect(403);
    const hiddenView = await reviewer.get(path).expect(200);
    expect(hiddenView.body.data.exemplars).toEqual([]);
    expect(hiddenView.body.data.permissions.news).toEqual({ manage: false, review: false });
    fixture.db.writeRow('settings', 'singleton', settings.d, settings.p, null);

    // Published title stays unchanged on draft edits, and >15 superseded cycles prune without capacity lockout.
    const v1Save = await owner.post(path).set(web).send({ ...payload, key: 'prune-test', title: 'العنوان المعتمد الأول', expectedRevision: 0 }).expect(200);
    const rev1 = v1Save.body.data.prompts.find((p: { key: string }) => p.key === 'prune-test').revision;
    let promptRev = (await reviewer.post(path).set(web).send({ action: 'publish', key: 'prune-test', domain: 'news', scope, version: 1, expectedRevision: rev1 }).expect(200))
      .body.data.prompts.find((p: { key: string }) => p.key === 'prune-test').revision;
    for (let i = 2; i <= 17; i++) {
      const drafted = await owner.post(path).set(web).send({
        ...payload, key: 'prune-test', title: `مسودة ${i}`, body: `${revised} (${i})`, expectedRevision: promptRev,
      }).expect(200);
      const pBeforePublish = drafted.body.data.prompts.find((p: { key: string }) => p.key === 'prune-test');
      expect(pBeforePublish.title).toBe(i === 2 ? 'العنوان المعتمد الأول' : `مسودة ${i - 1}`);
      const pub = await reviewer.post(path).set(web).send({
        action: 'publish', key: 'prune-test', domain: 'news', scope, version: i, expectedRevision: pBeforePublish.revision,
      }).expect(200);
      promptRev = pub.body.data.prompts.find((p: { key: string }) => p.key === 'prune-test').revision;
    }
  } finally {
    fixture.close();
  }
});

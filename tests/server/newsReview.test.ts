import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { contentSignature } from '../../src/shared/newsWorkflow';

let server: Awaited<ReturnType<typeof createTestServer>>;
const H = { 'X-NRCS-Client': 'web' };

beforeAll(async () => {
  server = await createTestServer();
  // The demo seed has no quality reviewer: make the media account one for these tests.
  const media = server.db.listCollection('users').find((r) => r.d.email === 'media@akhbar.tv')!;
  server.db.writeRow('users', media.id, { ...media.d, role: 'QUALITY' }, media.p, null);
});
afterAll(() => server.close());

const sync = (agent: any, ops: any[]) => agent.post('/api/v1/data/sync').set(H).send({ ops });
const me = async (agent: any) => (await agent.get('/api/v1/auth/me')).body.user;

/** A story by the journalist, freshly submitted for review. */
async function underReview(id: string) {
  const journalist = await loginAgent(server.app, 'journalist@akhbar.tv');
  const author = await me(journalist);
  const now = new Date().toISOString();
  const d = {
    id,
    title: `خبر للمراجعة ${id}`,
    shortTitle: 'خبر',
    slug: id,
    summary: 'مقدمة الخبر',
    content: '<p>نص الخبر الكامل يحتوي على أكثر من عشر كلمات حتى يصلح للمراجعة والاعتماد في النظام</p>',
    status: 'UNDER_REVIEW',
    authorId: author.id,
    authorName: author.fullName,
    priority: 'NORMAL',
    keywords: [],
    locationName: '',
    eventDate: now,
    isBreaking: false,
    mainImageUrl: '',
    sourceId: '',
    categoryId: '',
    workflowLogs: [{ id: `${id}-l0`, newsId: id, fromStatus: 'UNDER_REVIEW', toStatus: 'UNDER_REVIEW', changedBy: { id: author.id, name: author.fullName, role: 'JOURNALIST' }, timestamp: now }],
    viewsCount: 0,
    createdAt: now,
    updatedAt: now,
  };
  const res = await sync(journalist, [{ c: 'news', op: 'upsert', id, d }]);
  expect(res.body.results[0].ok).toBe(true);
  return server.db.getRow('news', id)!;
}

describe('quality pass and review claims on the server', () => {
  const write = async (actor: any, id: string, patch: object) => {
    const row = server.db.getRow('news', id)!;
    return (await sync(actor, [{ c: 'news', id, op: 'upsert', baseV: row.v, d: { ...row.d, ...patch } }])).body.results[0];
  };
  it('E06 uses the story station, requires independent sign-off and invalidates a pass after source edits', async () => {
    const settings = server.db.getRow('settings', 'singleton')!;
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const actor = await me(admin);
    const make = async (stationId: string, suffix: string, urgent = false) => {
      const row = await underReview('nws-policy-' + suffix);
      server.db.writeRow('news', row.id, { ...row.d, stationId, priority: urgent ? 'URGENT' : 'NORMAL' }, row.p, null);
      return row.id;
    };
    const check = async (id: string) => {
      const item = server.db.getRow('news', id)!.d;
      const at = new Date().toISOString();
      return write(admin, id, {
        qualityCheck: { byId: actor.id, byName: actor.fullName, at, signature: contentSignature(item) },
        workflowLogs: [...item.workflowLogs, { id: id + '-pass', newsId: id, fromStatus: item.status, toStatus: item.status,
          changedBy: { id: actor.id, name: actor.fullName, role: actor.role }, action: 'QUALITY_PASSED', timestamp: at }],
      });
    };
    server.db.writeRow('settings', settings.id, { ...settings.d, editorialByStation: {
      gaza: { newsApprovalPolicy: 'independent', urgentApprovalException: true }, beirut: { newsApprovalPolicy: 'direct' },
      istanbul: { newsApprovalPolicy: 'quality' },
    } }, settings.p, null);
    try {
      const direct = await make('beirut', 'direct');
      const strict = await make('gaza', 'strict');
      const mandatory = await make('istanbul', 'quality');
      const approve = { status: 'APPROVED' };
      expect(await write(admin, direct, approve)).toMatchObject({ ok: true });
      expect(await write(admin, mandatory, approve)).toMatchObject({ ok: false });
      expect(await check(mandatory)).toMatchObject({ ok: true });
      expect(await write(admin, mandatory, approve)).toMatchObject({ ok: true });
      expect(await write(admin, strict, approve)).toMatchObject({ ok: false });
      expect(await write(admin, strict, { ...approve, urgentApprovalReason: 'الخبر عادي' })).toMatchObject({ ok: false });
      expect(await check(strict)).toMatchObject({ ok: true });
      expect(await write(admin, strict, approve)).toMatchObject({ ok: false });
      expect(await write(admin, strict, { sourceName: 'إفادة جديدة' })).toMatchObject({ ok: true });
      expect(server.db.getRow('news', strict)!.d.qualityCheck).toBeUndefined();
      const editor = await loginAgent(server.app, 'editor@akhbar.tv');
      expect(await write(editor, strict, approve)).toMatchObject({ ok: false });
      expect(await check(strict)).toMatchObject({ ok: true });
      expect(await write(editor, strict, approve)).toMatchObject({ ok: true });
      expect(await write(admin, strict, { title: 'تغيير بلا تدقيق' })).toMatchObject({ ok: false });
      const urgent = await make('gaza', 'urgent', true);
      expect(await write(admin, urgent, { ...approve, urgentApprovalReason: '  ' })).toMatchObject({ ok: false });
      expect(await write(admin, urgent, { ...approve, urgentApprovalReason: 'حان موعد النشرة' })).toMatchObject({ ok: true });
      expect(server.db.getRow('news', urgent)!.d.workflowLogs.at(-1).comment).toContain('حان موعد النشرة');
    } finally { server.db.writeRow('settings', settings.id, settings.d, settings.p, null); }
  });

  it('E07 sends the note only to the desk editor and records receipt and completion without changing authorship', async () => {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const assignee = await me(editor);
    const row = await underReview('nws-assigned-note');
    const id = row.id;
    const read = () => server.db.getRow('news', id)!.d;
    expect(await write(admin, id, { deskAssignment: { userId: assignee.id } })).toMatchObject({ ok: true });
    const returned = { status: 'NEEDS_REVISION', workflowLogs: [...read().workflowLogs, {
      toStatus: 'NEEDS_REVISION', comment: 'صحح اسم المصدر' }] };
    expect(await write(admin, id, { ...returned, revisionFollowup: { at: 'fake', userId: 'invalid' } })).toMatchObject({ ok: false });
    expect(await write(admin, id, { ...returned, revisionFollowup: { at: 'fake', userId: assignee.id } })).toMatchObject({ ok: true });
    expect(server.db.getRow('news', id)!.d.revisionFollowup.requestedByName).toBe(server.db.getRow('users', server.db.getCredentialsByEmail('admin@akhbar.tv')!.userId)!.d.fullName);
    const notice = server.db.listCollection('notifications').map(r => r.d).filter(n => n.linkUrl === '/news/' + id && n.message.includes('صحح اسم المصدر'));
    expect(notice.map(n => n.userId)).toEqual([assignee.id]);
    const receive = { revisionFollowup: { ...read().revisionFollowup, receivedAt: 'fake' } };
    expect(await write(admin, id, receive)).toMatchObject({ ok: false });
    expect(await write(editor, id, { status: 'UNDER_REVIEW' })).toMatchObject({ ok: false });
    expect(await write(editor, id, receive)).toMatchObject({ ok: true });
    expect(read().revisionFollowup.receivedAt).not.toBe('fake');
    expect(await write(editor, id, { sourceName: 'المصدر المصحح' })).toMatchObject({ ok: true });
    expect(await write(editor, id, { status: 'UNDER_REVIEW' })).toMatchObject({ ok: true });
    expect(read().revisionFollowup.completedById).toBe(assignee.id);
    expect(read().authorId).toBe(row.d.authorId);
    expect(read().workflowLogs.slice(-3).map((entry: any) => entry.changedBy.id)).toEqual([(await me(admin)).id, assignee.id, assignee.id]);
    const confirmations = server.db.listCollection('notifications').map(r => r.d).filter(n => n.linkUrl === '/news/' + id);
    const requester = await me(admin);
    expect(confirmations.filter(n => n.userId === requester.id && n.title.includes('استُلم طلب التصحيح'))).toHaveLength(1);
    expect(confirmations.filter(n => n.userId === requester.id && n.title.includes('أُنجز التصحيح'))).toHaveLength(1);
  });

  it('E07 can request another pass from quality without granting story editing or approval rights', async () => {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const quality = await loginAgent(server.app, 'media@akhbar.tv');
    const q = await me(quality);
    const row = await underReview('nws-return-to-quality');
    const id = row.id;
    const at = new Date().toISOString();
    const read = () => server.db.getRow('news', id)!.d;
    const log = { id: 'qc-return', newsId: id, fromStatus: 'UNDER_REVIEW', toStatus: 'UNDER_REVIEW',
      changedBy: { id: q.id, name: q.fullName, role: 'QUALITY' }, timestamp: at, action: 'QUALITY_PASSED' };
    expect(await write(quality, id, { qualityCheck: { byId: q.id, byName: q.fullName, at, signature: contentSignature(row.d) },
      workflowLogs: [...row.d.workflowLogs, log] })).toMatchObject({ ok: true });
    expect(await write(admin, id, { status: 'NEEDS_REVISION', revisionFollowup: { at, userId: q.id },
      workflowLogs: [...read().workflowLogs, { toStatus: 'NEEDS_REVISION', comment: 'أعد فحص المصدر' }] })).toMatchObject({ ok: true });
    expect(await write(quality, id, { revisionFollowup: { ...read().revisionFollowup, receivedAt: at } })).toMatchObject({ ok: true });
    expect(await write(quality, id, { title: 'تعديل دون إذن' })).toMatchObject({ ok: false });
    expect(await write(quality, id, { status: 'UNDER_REVIEW' })).toMatchObject({ ok: true });
    expect(read().qualityCheck).toBeUndefined();
    expect(await write(quality, id, { status: 'APPROVED' })).toMatchObject({ ok: false });
  });
  it('records «اجتازت التدقيق» from quality, logged, without approving', async () => {
    const row = await underReview('nws-qc-1');
    const quality = await loginAgent(server.app, 'media@akhbar.tv');
    const q = await me(quality);
    const at = new Date().toISOString();
    const log = { id: 'qc-log', newsId: row.id, fromStatus: 'UNDER_REVIEW', toStatus: 'UNDER_REVIEW', changedBy: { id: q.id, name: q.fullName, role: 'QUALITY' }, timestamp: at, comment: 'اجتازت التدقيق', action: 'QUALITY_PASSED' };
    const pass = { byId: q.id, byName: q.fullName, at, signature: contentSignature(row.d) };
    const ok = await sync(quality, [{ c: 'news', op: 'upsert', id: row.id, baseV: row.v, d: { ...row.d, qualityCheck: pass, workflowLogs: [...row.d.workflowLogs, log] } }]);
    expect(ok.body.results[0]).toMatchObject({ ok: true });
    const saved = server.db.getRow('news', row.id)!;
    expect(saved.d.status).toBe('UNDER_REVIEW');
    expect(saved.d.qualityCheck.byId).toBe(q.id);
    // Quality still cannot approve.
    const approve = await sync(quality, [{ c: 'news', op: 'upsert', id: row.id, baseV: saved.v, d: { ...saved.d, status: 'APPROVED' } }]);
    expect(approve.body.results[0].ok).toBe(false);
  });

  it('refuses a pass in someone else’s name or by someone without review rights', async () => {
    const row = await underReview('nws-qc-2');
    const reporter = await loginAgent(server.app, 'reporter@akhbar.tv');
    const r = await me(reporter);
    const at = new Date().toISOString();
    const log = { id: 'qc-log2', newsId: row.id, fromStatus: 'UNDER_REVIEW', toStatus: 'UNDER_REVIEW', changedBy: { id: r.id, name: r.fullName, role: 'REPORTER' }, timestamp: at, action: 'QUALITY_PASSED' };
    const res = await sync(reporter, [{ c: 'news', op: 'upsert', id: row.id, baseV: row.v, d: { ...row.d, qualityCheck: { byId: r.id, byName: r.fullName, at, signature: contentSignature(row.d) }, workflowLogs: [...row.d.workflowLogs, log] } }]);
    expect(res.body.results[0].ok).toBe(false);
    const quality = await loginAgent(server.app, 'media@akhbar.tv');
    const forged = await sync(quality, [{ c: 'news', op: 'upsert', id: row.id, baseV: row.v, d: { ...row.d, qualityCheck: { byId: 'usr-1', byName: 'مزور', at, signature: contentSignature(row.d) }, workflowLogs: [...row.d.workflowLogs, log] } }]);
    expect(forged.body.results[0].ok).toBe(false);
  });

  it('a claim keeps a second reviewer from deciding the same story', async () => {
    const row = await underReview('nws-claim-1');
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const e = await me(editor);
    const at = new Date().toISOString();
    const claimed = await sync(editor, [{ c: 'news', op: 'upsert', id: row.id, baseV: row.v, d: { ...row.d, reviewClaim: { userId: e.id, userName: e.fullName, at } } }]);
    expect(claimed.body.results[0]).toMatchObject({ ok: true });
    const current = server.db.getRow('news', row.id)!;
    const quality = await loginAgent(server.app, 'media@akhbar.tv');
    const q = await me(quality);
    const ret = await sync(quality, [{ c: 'news', op: 'upsert', id: row.id, baseV: current.v, d: { ...current.d, status: 'NEEDS_REVISION' } }]);
    expect(ret.body.results[0].ok).toBe(false);
    expect(ret.body.results[0].message).toContain(e.fullName);
    // Nor can quality take the claim over or clear it.
    const steal = await sync(quality, [{ c: 'news', op: 'upsert', id: row.id, baseV: current.v, d: { ...current.d, reviewClaim: { userId: q.id, userName: q.fullName, at: new Date().toISOString() } } }]);
    expect(steal.body.results[0].ok).toBe(false);
    const clear = await sync(quality, [{ c: 'news', op: 'upsert', id: row.id, baseV: current.v, d: { ...current.d, reviewClaim: undefined } }]);
    expect(clear.body.results[0].ok).toBe(false);
    // The holder decides.
    const approve = await sync(editor, [{ c: 'news', op: 'upsert', id: row.id, baseV: current.v, d: { ...current.d, status: 'APPROVED' } }]);
    expect(approve.body.results[0].ok).toBe(true);
  });
});

describe('breaking from the field', () => {
  const fieldRequest = (id: string, reporter: any) => {
    const at = '2024-01-01T00:00:00Z'; // Replayed from an offline device.
    return {
      id, title: 'تنبيه المراسل الميداني', shortTitle: 'تنبيه', slug: id, summary: 'وصلت المادة للتو', content: '',
      priority: 'URGENT', authorId: reporter.id, authorName: reporter.fullName, status: 'UNDER_REVIEW',
      breakingRequest: { byId: reporter.id, byName: reporter.fullName, at },
      workflowLogs: [], createdAt: at, updatedAt: at, isBreaking: false, deskAlertCount: 999,
    };
  };
  const alerts = (id: string) => server.db.listCollection('notifications').filter(row =>
    row.d.linkUrl === '/news/' + id && row.d.title.startsWith('عاجل من الميدان'));

  it('commits a short alert and eligible notifications once, requires a real desk receipt and prevents approving the line', async () => {
    const reporter = await loginAgent(server.app, 'reporter@akhbar.tv');
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const e = await me(editor);
    const d = fieldRequest('nws-dispatch', await me(reporter));
    const create = { c: 'news', op: 'upsert', id: d.id, d };
    const saved = (await sync(reporter, [create])).body.results[0];
    expect(saved.ok).toBe(true);
    const row = saved.row;
    expect(row.d).toMatchObject({ content: '', deskAlertCount: alerts(d.id).length });
    expect(row.d.deskAlertCount).toBeGreaterThan(0);
    expect(row.d.deskReceipt).toBeUndefined();
    expect(row.d.breakingRequest.at).not.toBe(d.breakingRequest.at);
    expect(alerts(d.id).map(item => item.d.userId)).toContain(e.id);
    const receipt = (await sync(reporter, [create])).body.results[0];
    expect(receipt).toMatchObject({ ok: true, row: { id: d.id, v: row.v, d: { deskAlertCount: row.d.deskAlertCount } } });
    const changed = { ...create, d: { ...d, summary: 'تصحيح مختلف بعد الإرسال' } };
    expect((await sync(reporter, [changed])).body.results[0]).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect((await sync(editor, [create])).body.results[0].ok).toBe(false);
    expect(alerts(d.id)).toHaveLength(row.d.deskAlertCount);
    const change = (who: any, patch: object) => sync(who, [{ ...create, baseV: row.v, d: { ...row.d, ...patch } }]);
    expect((await change(editor, { status: 'APPROVED' })).body.results[0].ok).toBe(false);
    expect((await change(reporter, { deskReceipt: { userId: e.id } })).body.results[0].ok).toBe(false);
    const accepted = (await change(editor, { deskReceipt: { userId: e.id, userName: 'غير صحيح', at: d.createdAt } })).body.results[0];
    expect(accepted.row.d.deskReceipt).toMatchObject({ userId: e.id, userName: e.fullName });
    expect(accepted.row.d.deskReceipt.at).not.toBe(d.createdAt);
    expect(accepted.row.d.workflowLogs.at(-1).action).toBe('DESK_RECEIVED');
    expect(accepted.row.d.status).toBe('UNDER_REVIEW');
  });

  it('reports zero eligible recipients and does not invent a receipt', async () => {
    const reporter = await loginAgent(server.app, 'reporter@akhbar.tv');
    const r = await me(reporter);
    const users = server.db.listCollection('users').filter(row => row.id !== r.id);
    try {
      for (const user of users) server.db.writeRow('users', user.id, { ...user.d, isActive: false }, user.p, null);
      const d = fieldRequest('nws-no-desk', r);
      const result = (await sync(reporter, [{ c: 'news', op: 'upsert', id: d.id, d }])).body.results[0];
      expect(result.row.d.deskAlertCount).toBe(0);
      expect(result.row.d.deskReceipt).toBeUndefined();
      expect(alerts(d.id)).toHaveLength(0);
    } finally {
      for (const user of users) server.db.writeRow('users', user.id, user.d, user.p, null);
    }
  });

  it('limits editing to the assigned story and resets receipt and edit rights on reassignment', async () => {
    const reporter = await loginAgent(server.app, 'reporter@akhbar.tv');
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const r = await me(reporter);
    const row = await underReview('nws-desk-assigned');
    const other = await underReview('nws-desk-unassigned');
    const write = async (who: any, source: typeof row, patch: object) =>
      (await sync(who, [{ c: 'news', op: 'upsert', id: source.id, baseV: source.v, d: { ...source.d, ...patch } }])).body.results[0];
    const target = { deskAssignment: { userId: r.id, userName: 'خطأ' } };
    expect((await write(reporter, row, target)).ok).toBe(false);
    expect((await write(editor, row, { deskAssignment: { userId: 'missing' } })).ok).toBe(false);
    const assigned = await write(editor, row, target);
    expect(assigned.row.d.deskAssignment.userName).toBe(r.fullName);
    expect((await write(editor, assigned.row, { deskReceipt: { userId: r.id } })).ok).toBe(false);
    const received = await write(reporter, assigned.row, { deskReceipt: { userId: r.id } });
    expect(received.row.d.deskReceipt.userName).toBe(r.fullName);
    const content = '<p>هذا نص أعده المراسل المكلف بتحرير المادة ثم عرضه على الديسك للمراجعة النهائية</p>';
    const edited = await write(reporter, received.row, { content, internalNotes: 'تعليق للديسك فقط' });
    expect(edited.row.d.content).toBe(content);
    expect((await write(reporter, edited.row, { status: 'APPROVED' })).ok).toBe(false);
    expect((await write(reporter, other, { content })).ok).toBe(false);
    const changed = await write(editor, edited.row, { deskAssignment: { userId: row.d.authorId }, deskReceipt: null });
    expect(changed.row.d.deskReceipt).toBeUndefined();
    expect((await write(reporter, changed.row, { title: 'عنوان بعد النقل' })).ok).toBe(false);
  });

  it('a reporter sends a breaking request for review but cannot put it on air', async () => {
    const reporter = await loginAgent(server.app, 'reporter@akhbar.tv');
    const r = await me(reporter);
    const now = new Date().toISOString();
    const base = {
      id: 'nws-field-1',
      title: 'انفجار في محيط الميناء',
      shortTitle: 'انفجار',
      slug: 'nws-field-1',
      summary: 'سُمع دوي انفجار قرب الميناء',
      content: '<p>غزة — سُمع دوي انفجار قرب الميناء قبل دقائق [عاجل من الميدان: يُستكمل النص في الديسك]</p>',
      status: 'UNDER_REVIEW',
      authorId: r.id,
      authorName: r.fullName,
      priority: 'URGENT',
      keywords: ['عاجل'],
      locationName: 'غزة',
      eventDate: now,
      isBreaking: false,
      mainImageUrl: '',
      sourceId: '',
      categoryId: '',
      workflowLogs: [],
      viewsCount: 0,
      createdAt: now,
      updatedAt: now,
      breakingRequest: { byId: r.id, byName: r.fullName, at: now },
    };
    const ok = await sync(reporter, [{ c: 'news', op: 'upsert', id: base.id, d: base }]);
    expect(ok.body.results[0]).toMatchObject({ ok: true });
    const onAir = await sync(reporter, [{ c: 'news', op: 'upsert', id: 'nws-field-2', d: { ...base, id: 'nws-field-2', slug: 'nws-field-2', isBreaking: true } }]);
    expect(onAir.body.results[0].ok).toBe(false);
  });
});

describe('«المصادر» desk actions', () => {
  it('validates manual channel references against the directory and the observed medium', async () => {
    const reporter = await loginAgent(server.app, 'reporter@akhbar.tv');
    const r = await me(reporter);
    const source = { id: 'observed-desk', name: 'مرصد الأخبار', monitorTransport: 'x', feedUrl: 'https://x.com/newsdesk' };
    server.db.writeRow('sources', source.id, source, 0, null);
    server.db.writeRow('sources', 'ordinary', { ...source, id: 'ordinary', monitorTransport: 'feed', feedUrl: 'https://example.org/rss' }, 0, null);
    const now = new Date().toISOString();
    const observe = async (key: string, patch: object) => {
      const id = 'wire-manual-' + key;
      const d = { id, sourceId: 'manual', manual: true, sourceName: source.name, observedSourceId: source.id, medium: 'SOCIAL',
        title: 'تفاصيل الخبر', summary: '', categories: [], publishedAt: now, fetchedAt: now,
        createdById: r.id, createdByName: r.fullName, ...patch };
      return (await sync(reporter, [{ c: 'wires', op: 'upsert', id, d }])).body.results[0].ok;
    };
    expect(await observe('missing', { observedSourceId: 'missing-source' })).toBe(false);
    expect(await observe('wrong-name', { sourceName: 'اسم آخر' })).toBe(false);
    expect(await observe('wrong-medium', { medium: 'TV' })).toBe(false);
    expect(await observe('ordinary', { observedSourceId: 'ordinary' })).toBe(false);
    expect(await observe('unbound', { observedSourceId: null })).toBe(true);
    expect(await observe('selected', {})).toBe(true);
    expect(server.db.getRow('wires', 'wire-manual-selected')?.d).toMatchObject({ sourceId: 'manual', observedSourceId: source.id });
  });

  it('stores a manual observation and per-colleague follow-up marks', async () => {
    const reporter = await loginAgent(server.app, 'reporter@akhbar.tv');
    const r = await me(reporter);
    const wire = {
      id: 'wire-manual-test1',
      manual: true,
      sourceId: 'manual',
      sourceName: 'قناة محلية',
      medium: 'TV',
      title: 'مؤتمر صحفي لوزير الصحة الآن',
      summary: 'يتحدث عن الإمدادات الطبية',
      categories: [],
      publishedAt: new Date(Date.now() - 120_000).toISOString(),
      fetchedAt: new Date().toISOString(),
      createdById: r.id,
      createdByName: r.fullName,
    };
    const created = await sync(reporter, [{ c: 'wires', op: 'upsert', id: wire.id, d: wire }]);
    expect(created.body.results[0]).toMatchObject({ ok: true });
    const row = server.db.getRow('wires', wire.id)!;

    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const e = await me(editor);
    const marked = await sync(editor, [{ c: 'wires', op: 'upsert', id: wire.id, baseV: row.v, d: { ...row.d, handled: [{ userId: e.id, userName: e.fullName, at: new Date().toISOString() }] } }]);
    expect(marked.body.results[0]).toMatchObject({ ok: true });
    const after = server.db.getRow('wires', wire.id)!;
    // Nobody marks for a colleague, removes a colleague's mark, or rewrites the item.
    expect((await sync(reporter, [{ c: 'wires', op: 'upsert', id: wire.id, baseV: after.v, d: { ...after.d, handled: [] } }])).body.results[0].ok).toBe(false);
    expect((await sync(editor, [{ c: 'wires', op: 'upsert', id: wire.id, baseV: after.v, d: { ...after.d, title: 'تغيير' } }])).body.results[0].ok).toBe(false);
    // Agency items cannot be created by hand.
    const fake = { ...wire, id: 'wire-abc', manual: false, sourceId: 'src-1' };
    expect((await sync(reporter, [{ c: 'wires', op: 'upsert', id: fake.id, d: fake }])).body.results[0].ok).toBe(false);
  });
});

import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ClaimComparisonPrepared } from '../../src/shared/coverageClaimComparison';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
let editor: Awaited<ReturnType<typeof loginAgent>>;
let other: Awaited<ReturnType<typeof loginAgent>>;
const story = 'claims-gaza';
const claimArticle = 'claims-origin';
const claim = 'عُقد اجتماع المجلس يوم الثلاثاء.';
const supporting = 'عُقد اجتماع المجلس يوم الثلاثاء.';
const contrary = 'أكد المجلس أن الاجتماع عُقد الأربعاء ولم ينعقد الثلاثاء.';
const uncertain = 'لم يوضح البيان موعد انعقاد الاجتماع.';
const headers = { 'X-NRCS-Client': 'web' };
const path = '/api/v1/stories/' + story + '/claim-comparison';
const post = (agent: typeof editor, input: object) => agent.post(path).set(headers).send(input);
const articleIds = ['claims-support', 'claims-denial', 'claims-unknown', 'claims-retrieval', 'claims-foreign', 'claims-unrelated'];
const prepare = async (): Promise<ClaimComparisonPrepared> =>
  (await post(editor, { action: 'prepare', articleId: claimArticle, evidenceArticleIds: articleIds }).expect(200)).body.data;
const confirm = (prepared: ClaimComparisonPrepared, evidence: object[], patch: object = {}) => post(editor, {
  action: 'compare', scope: prepared.scope, articleId: claimArticle, articleVersion: prepared.claim.version,
  claim, reviewed: true, evidence, ...patch,
});

beforeAll(async () => {
  server = await createTestServer();
  const { db } = server;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', 'singleton', { ...settings.d, stations: [
    { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
    ] }, settings.p, null);
  for (const [id, stationId] of [['usr-2', 'gaza'], ['usr-3', 'beirut']]) {
    const user = db.getRow('users', id)!;
    db.writeRow('users', id, { ...user.d, stationId }, user.p, null);
  }
  db.writeRow('stories', story, { id: story, title: 'تغطية اجتماع المجلس', stationId: 'gaza' }, 0, null);
  db.writeRow('stories', 'claims-other-story', { id: 'claims-other-story', title: 'تغطية مستقلة', stationId: 'gaza' }, 0, null);
  db.writeRow('news', claimArticle, { id: claimArticle, storyId: story, stationId: 'gaza', status: 'DRAFT',
    title: 'موعد اجتماع المجلس', content: '<p>' + claim + '</p><p>يضم المجلس ممثلي أحياء مختلفة.</p><p>ورد أن القيمة 4 &lt; 7.</p>',
    eventDate: '2026-11-20' }, 0, null);
  for (const [slug, quote, stationId, storyId, publishedAt] of [
    ['support', supporting, 'gaza', story, '2026-11-20T15:00:00+02:00'],
    ['denial', contrary, 'gaza', story, '2026-11-21T10:00:00Z'],
    ['unknown', uncertain, 'gaza', story, '2026-02-30'],
    ['retrieval', uncertain, 'gaza', story, '2026-11-20T13:00:00.000Z'],
    ['foreign', 'كشف محجوب لمحطة أخرى.', 'beirut', story, '2026-11-20'],
    ['unrelated', 'مادة لا تخص هذه التغطية.', 'gaza', 'claims-other-story', '2026-11-20'],
  ] as const) {
    const wireId = 'wire-manual-claims-' + slug;
    const articleId = 'claims-' + slug;
    db.writeRow('wires', wireId, { id: wireId, title: 'بيان المجلس ' + slug, summary: quote, publishedAt, fetchedAt: slug === 'retrieval' ? publishedAt : undefined, sourceName: 'المصدر ' + slug, stationId }, 0, null);
    db.writeRow('news', articleId, { id: articleId, title: 'خبر مرتبط', storyId, stationId: 'gaza', wireId, status: 'DRAFT' }, 0, null);
  }
  editor = await loginAgent(server.app, 'editor@akhbar.tv');
  other = await loginAgent(server.app, 'journalist@akhbar.tv');
});
afterAll(() => server.close());

function citation(prepared: ClaimComparisonPrepared, wireId: string, quote: string, relation: string, reason?: string) {
  const wire = prepared.sources.find(item => item.wireId === 'wire-manual-claims-' + wireId)!;
  return { articleId: wire.articleId, wireId: wire.wireId, version: wire.version, quote, relation, reason };
}

it('quotes only exact stored passages, distinguishes editorial conflict from absent or inconclusive evidence, and changes no record', async () => {
  const before = server.db.currentRev();
  const prepared = await prepare();
  expect(prepared.claim.excerpts).toContain(claim);
  expect(prepared.claim.excerpts).toContain('ورد أن القيمة 4 < 7.');
  expect(prepared.sources.map(item => item.articleId)).toEqual(articleIds.slice(0, 4));
  const retrieved = prepared.sources.find(item => item.articleId === 'claims-retrieval')!;
  expect(retrieved).not.toHaveProperty('date');
  expect(retrieved.retrievedAt?.value).toBe('2026-11-20T13:00:00.000Z');
  expect(JSON.stringify(prepared)).not.toMatch(/كشف محجوب|مادة لا تخص/);
  const support = citation(prepared, 'support', supporting, 'supports', 'صرح البيان باليوم نفسه بوضوح.');
  const contradiction = citation(prepared, 'denial', contrary, 'contradicts', 'البيان يذكر الأربعاء وينفي عقده الثلاثاء.');
  const unresolved = citation(prepared, 'unknown', uncertain, 'unclear');
  expect((await confirm(prepared, []).expect(200)).body.data.status).toBe('insufficient');
  expect((await confirm(prepared, [unresolved]).expect(200)).body.data).toMatchObject({
    status: 'needs-verification', evidence: [{ quote: uncertain }],
  });
  expect((await confirm(prepared, [support]).expect(200)).body.data).toMatchObject({ status: 'supported', evidence: [
    { title: 'بيان المجلس support', quote: supporting, date: { value: '2026-11-20T13:00:00.000Z', precision: 'instant' } },
  ] });
  expect((await confirm(prepared, [support, contradiction]).expect(200)).body.data).toMatchObject({
    status: 'conflicting', claim: { quote: claim, eventDate: { value: '2026-11-20', precision: 'day' } },
    evidence: [{ relation: 'supports' }, { relation: 'contradicts', quote: contrary, wireId: 'wire-manual-claims-denial' }],
  });
  await confirm(prepared, [{ ...contradiction, quote: 'الأربعاء' }]).expect(409);
  await confirm(prepared, [{ ...support, relation: 'contradicts' }]).expect(400);
  await confirm(prepared, [contradiction], { reviewed: false }).expect(400);
  await confirm(prepared, [{ ...unresolved, relation: 'contradicts', reason: 'اختلاف محتمل يحتاج دليلًا إضافيًا.' }]).expect(400);
  await confirm(prepared, [support], { claim: 'هذا نص غير موجود في الخبر.' }).expect(409);
  expect(server.db.currentRev()).toBe(before);
});

it('denies the other station and invalidates reviewed evidence on source edit or access loss', async () => {
  await post(other, { action: 'prepare', articleId: claimArticle, evidenceArticleIds: articleIds }).expect(404);
  const prepared = await prepare();
  const denial = citation(prepared, 'denial', contrary, 'contradicts', 'البيان يذكر الأربعاء وينفي عقده الثلاثاء.');
  await confirm(prepared, [{ ...denial, articleId: 'claims-unrelated' }]).expect(409);
  await confirm(prepared, [{ ...denial, articleId: 'claims-foreign', wireId: 'wire-manual-claims-foreign' }]).expect(409);
  const original = server.db.getRow('wires', 'wire-manual-claims-denial')!;
  server.db.writeRow('wires', original.id, { ...original.d, title: 'تصحيح وصف المصدر' }, original.p, null);
  await confirm(prepared, [denial]).expect(409);
  const fresh = await prepare();
  server.db.writeRow('wires', original.id, { ...original.d, stationId: 'beirut' }, original.p, null);
  try {
    await confirm(fresh, [citation(fresh, 'denial', contrary, 'contradicts', 'البيان يذكر الأربعاء وينفي عقده الثلاثاء.')]).expect(409);
    expect((await prepare()).sources.map(item => item.wireId)).not.toContain(original.id);
  } finally {
    server.db.writeRow('wires', original.id, original.d, original.p, null);
  }
});

it('shows verified evidence to a reader and reserves explicit classifications for authorized reviewers', async () => {
  const user = server.db.getRow('users', 'usr-3')!;
  server.db.writeRow('users', user.id, { ...user.d, stationId: 'gaza', role: 'JOURNALIST' }, user.p, null);
  try {
    const scoped = (await post(other, { action: 'prepare', articleId: claimArticle,
      evidenceArticleIds: articleIds }).expect(200)).body.data as ClaimComparisonPrepared;
    expect(scoped.canJudge).toBe(false);
    const review = { action: 'compare', scope: scoped.scope, articleId: claimArticle,
      articleVersion: scoped.claim.version, claim, reviewed: true };
    const proof = citation(scoped, 'denial', contrary, 'contradicts', 'البيان يذكر الأربعاء وينفي عقده الثلاثاء.');
    await post(other, { ...review, evidence: [proof] }).expect(403);
    expect((await post(other, { ...review, evidence: [{ ...proof, relation: 'unclear' }] }).expect(200)).body.data.status)
      .toBe('needs-verification');
  } finally {
    server.db.writeRow('users', user.id, user.d, user.p, null);
  }
});

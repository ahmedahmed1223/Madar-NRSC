import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createTestServer, loginAgent } from '../helpers';
import { knowledgeLines, knowledgeSchema } from '../../src/shared/editorialKnowledge';

let server: Awaited<ReturnType<typeof createTestServer>>;
let owner: Awaited<ReturnType<typeof loginAgent>>;
let teammate: typeof owner;
const headers = { 'X-NRCS-Client': 'web' };
const path = '/api/v1/editorial-ideas/news';
const fields = { title: 'المركز البلدي', angle: 'عدد الأسر المستفيدة', reason: 'مقارنة البيان مع التصحيح الرسمي' };
const references = [{ label: 'التصحيح الرسمي', url: 'https://example.org/correction' }];
const knowledge = { kind: 'claim', claim: 'عدد الأسر مئتان', conclusion: 'الصحيح مئة أسرة', evidence: ['بيان البلدية المصحح'], references };
const write = (action: object) => owner.post(path).set(headers).send(action);
const sync = async (agent: typeof owner, op: object) => (await agent.post('/api/v1/data/sync').set(headers).send({ ops: [op] }).expect(200)).body.results[0];

beforeAll(async () => {
  server = await createTestServer();
  for (const email of ['admin@akhbar.tv', 'editor@akhbar.tv']) {
    const user = server.db.getRow('users', server.db.getCredentialsByEmail(email)!.userId)!;
    server.db.writeRow('users', user.id, { ...user.d, stationId: 'gaza', departmentId: 'newsroom' }, user.p, null);
  }
  owner = await loginAgent(server.app, 'admin@akhbar.tv');
  teammate = await loginAgent(server.app, 'editor@akhbar.tv');
});
afterAll(() => server.close());

it('stores structured reference data privately, binds the reviewed revision, and rejects stale reuse', async () => {
  const scope = (await owner.get(path).expect(200)).body.data.scope;
  const payload = { action: 'create', scope, requestId: randomUUID(), ...fields, knowledge };
  const created = (await write(payload).expect(200)).body.data.idea;
  expect(created.knowledge).toEqual(knowledge);
  expect((await write(payload).expect(200)).body.data.idea.id).toBe(created.id);
  await write({ ...payload, knowledge: { ...knowledge, conclusion: 'بيان آخر' } }).expect(409);
  await teammate.get(path + '/' + created.id).expect(404);
  const save = (agent: typeof owner, version: number, id = 'knowledge-test-story') => sync(agent, {
    c: 'bulletinStories', id, op: 'upsert', d: { id, bulletinId: 'bul-demo-main', rank: 8000, slug: fields.title,
      type: 'READER', script: knowledge.conclusion, status: 'DRAFT', knowledgeRefs: [{ domain: 'news', id: created.id, version }] },
  });
  expect(await save(owner, created.version)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  const accepted = (await write({ scope, action: 'decide', decision: 'accept', ideaId: created.id, version: created.version }).expect(200)).body.data.idea;
  expect(await save(teammate, accepted.version)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  const result = await save(owner, accepted.version);
  expect(result).toMatchObject({ ok: true, row: { d: { knowledgeRefs: [{ id: accepted.id, version: accepted.version }] } } });
  expect(JSON.stringify(result.row)).not.toContain(references[0].url);
  expect(await save(owner, accepted.version, 'knowledge-second-story')).toMatchObject({ ok: true });
  const next = await write({ scope, action: 'edit', ideaId: created.id, version: accepted.version, ...fields,
    knowledge: { ...knowledge, conclusion: 'تم تصحيح البيانات مجددًا' } }).expect(200);
  expect(next.body.data.idea.status).toBe('candidate');
  expect(await save(owner, accepted.version, 'knowledge-third-story')).toMatchObject({ ok: false });
  expect(await sync(owner, { c: 'bulletinStories', id: result.row.id, op: 'upsert', baseV: result.row.v,
    d: { ...result.row.d, slug: 'تعديل مستقل للنص' } })).toMatchObject({ ok: true });
});

it.each(['javascript:alert(1)', 'data:text/plain,secret', 'https://user:password@example.org'])('refuses an unsafe source %s', async url => {
  const scope = (await owner.get(path).expect(200)).body.data.scope;
  await write({ action: 'create', scope, requestId: randomUUID(), ...fields,
    knowledge: { ...knowledge, references: [{ label: 'المصدر', url }] } }).expect(400);
});

it('reuses the same reviewed programme explainer and indicator in different episodes without copying private references', async () => {
  const route = '/api/v1/editorial-ideas/programmes';
  const scope = (await owner.get(route).expect(200)).body.data.scope;
  const refs = [];
  for (const template of [
    { kind: 'explainer', question: 'ما آلية التسجيل؟', axes: ['تعبئة النموذج', 'تأكيد الطلب'], references },
    { kind: 'metrics', indicators: [{ name: 'المستفيدون', value: '١٠٠', unit: 'أسرة', period: 'يناير' }], references },
  ]) {
    const created = (await owner.post(route).set(headers).send({ action: 'create', scope, requestId: randomUUID(), ...fields, knowledge: template }).expect(200)).body.data.idea;
    const item = (await owner.post(route).set(headers).send({ action: 'decide', decision: 'accept', scope,
      ideaId: created.id, version: created.version }).expect(200)).body.data.idea;
    expect(item.knowledge).toEqual(template);
    refs.push({ domain: 'programmes', id: item.id, version: item.version });
    expect(knowledgeLines(item.knowledge).join(' ')).not.toContain('https:');
  }
  const { db } = server;
  db.writeRow('programs', 'knowledge-show', { id: 'knowledge-show', name: 'السياق', stationId: 'gaza' }, 0, null);
  for (const id of ['knowledge-episode-1', 'knowledge-episode-2']) {
    const episode = db.writeRow('episodes', id, { ...db.listCollection('episodes')[0].d, id,
      title: 'الحلقة ' + id, status: 'PREPARING', programId: 'knowledge-show', stationId: 'gaza', rundown: [] }, 0, null);
    const segment = { id: 'seg-' + id, title: 'أرقام', segmentType: 'REPORT', durationSeconds: 45, scriptText: 'مئة أسرة' };
    const save = (knowledgeRefs: object[]) => sync(owner, { c: 'episodes', id, op: 'upsert', baseV: episode.v,
      d: { ...episode.d, rundown: [{ ...segment, knowledgeRefs }] } });
    expect(await save([refs[0], refs[0]])).toMatchObject({ ok: false, code: 'INVALID' });
    expect(await save([{ ...refs[0], version: 999 }])).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    const result = await save(refs);
    expect(result).toMatchObject({ ok: true, row: { d: { rundown: [{ knowledgeRefs: refs }] } } });
    expect(JSON.stringify(result.row)).not.toContain(references[0].url);
  }
});

it('keeps the claim and conclusion together, with individually selectable evidence and no invalid metric', () => {
  const lines = knowledgeLines(knowledgeSchema.parse(knowledge));
  expect(lines[0]).toContain(knowledge.claim);
  expect(lines[0]).toContain(knowledge.conclusion);
  expect(lines[1]).toContain(knowledge.evidence[0]);
  expect(knowledgeSchema.safeParse({ kind: 'metrics', indicators: [{ name: 'عدد', value: 'غير متاح', unit: 'أسرة', period: 'اليوم' }], references }).success).toBe(false);
});

import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { buildAuthContext } from '../../src/server/auth';
import { buildEditorialStyleGuidance } from '../../src/server/aiEditorialGuidance';
import { editorialRules, policyMatches, suggestedPolicyTerms } from '../../src/shared/aiEditorialPolicy';
import { validateDocument, documentExcerpt } from '../../src/server/aiFieldDocument';
import { createAiBudget } from '../../src/server/aiBudget';

let server: Awaited<ReturnType<typeof createTestServer>>;
let owner: Awaited<ReturnType<typeof loginAgent>>;
let editor: typeof owner;
const web = { 'X-NRCS-Client': 'web' };
const path = '/api/v1/ai-studio/governance';
const rules = editorialRules.parse([{ phrase: 'مصدر مجهول', kind: 'source', action: 'supervisor' },
  { phrase: 'تقديرات', kind: 'term', action: 'warn' }]);
const policy = { action: 'publish-policy', stationId: 'gaza', domain: 'news', rules, revision: 0 };

beforeAll(async () => {
  server = await createTestServer({ AI_PERSONAL_USAGE_SUMMARY_ENABLED: 'true', AI_ATTACHMENT_MAX_MB: '1' });
  const settings = server.db.getRow('settings', 'singleton')!;
  server.db.writeRow('settings', 'singleton', { ...settings.d, stations: [
    { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'other', name: 'أخرى', linkedIds: [] },
  ] }, settings.p, null);
  for (const id of ['usr-1', 'usr-2', 'usr-3']) {
    const row = server.db.getRow('users', id)!;
    server.db.writeRow('users', id, { ...row.d, stationId: id === 'usr-3' ? 'other' : 'gaza', departmentId: 'newsroom' }, row.p, null);
  }
  owner = await loginAgent(server.app, 'admin@akhbar.tv');
  editor = await loginAgent(server.app, 'editor@akhbar.tv');
});
afterAll(() => server.close());

it('normalizes Arabic policy matches and proposes only repeated exemplar terms', () => {
  expect(policyMatches(rules, '<p>مَصـدر&nbsp;<b>مجهول</b></p>')).toEqual([rules[0]]);
  expect(policyMatches(rules, { title: 'تقديرات' })).toEqual([rules[1]]);
  expect(editorialRules.safeParse([...rules, { ...rules[0], phrase: 'مَصدر مجهول' }]).success).toBe(false);
  expect(suggestedPolicyTerms(['تقديرات مختلفة مختلفة', 'تقديرات المحطة'])).toEqual(['تقديرات']);
});

it('publishes by station admin only, guards the version, scopes prompts and enforces independent sign-off', async () => {
  await editor.post(path).set(web).send(policy).expect(403);
  await owner.post(path).set(web).send({ ...policy, stationId: 'other' }).expect(403);
  await owner.post(path).set(web).send(policy).expect(200);
  await owner.post(path).set(web).send(policy).expect(409);
  const actor = (id: string) => buildAuthContext(server.db, server.db.getRow('users', id)!.d, 'test');
  expect(buildEditorialStyleGuidance(server.db, actor('usr-2'), 'news').combined).toContain('مصدر مجهول');
  expect(buildEditorialStyleGuidance(server.db, actor('usr-2'), 'programmes').combined).not.toContain('مصدر مجهول');
  expect(buildEditorialStyleGuidance(server.db, actor('usr-3'), 'news').combined).not.toContain('مصدر مجهول');
  expect((await editor.get(path + '/guidance?domain=news')).body.data.instructions[0].body).toContain('مصدر مجهول');
  const item = server.db.listCollection('news')[0].d;
  const sign = async (id: string, authorId: string, text: string) => {
    const d = { ...item, id, stationId: 'gaza', authorId, aiAssisted: true,
      title: 'خبر طويل بما يكفي للاختبار', content: text + ' مع معلومات كافية للنشر في نشرة المساء حسب توجيه المحرر المسؤول', status: 'UNDER_REVIEW' };
    const created = (await owner.post('/api/v1/data/sync').set(web).send({ ops: [{ c: 'news', id, op: 'upsert', d }] })).body.results[0];
    expect(created.ok, created.message).toBe(true);
    const row = server.db.getRow('news', id)!;
    return (await owner.post('/api/v1/data/sync').set(web).send({ ops: [
      { c: 'news', id, op: 'upsert', baseV: row.v, d: { ...row.d, status: 'APPROVED', aiReviewVersion: row.v } },
    ] })).body.results[0];
  };
  expect(await sign('policy-self', 'usr-1', 'مصدر مجهول')).toMatchObject({ ok: false, message: expect.stringContaining('مشرف مستقل') });
  expect(await sign('policy-other', 'usr-2', 'مصدر مجهول')).toMatchObject({ ok: true });
  expect(await sign('policy-warn', 'usr-1', 'تقديرات')).toMatchObject({ ok: true });
  expect(server.db.listCollection('auditLogs').some(entry => entry.d.actionType === 'AI_EDITORIAL_POLICY_PUBLISHED')).toBe(true);
});

it('rejects mismatched or oversize files and limits plain text to source lines', () => {
  for (const ext of ['txt', 'md', 'csv']) expect(validateDocument(Buffer.from('سطر ١'), ext, 80)).toBe('سطر ١');
  for (const ext of ['pdf', 'jpeg', 'png', 'svg', 'exe']) expect(() => validateDocument(Buffer.from('a'.repeat(100)), ext, 100)).toThrow();
  for (const data of [Buffer.from([0xff]), Buffer.from('a\0b'), Buffer.from('%PDF-1.5')]) expect(() => validateDocument(data, 'md', 100)).toThrow();
  expect(() => validateDocument(Buffer.alloc(9), 'csv', 8)).toThrow();
  expect(documentExcerpt('سطر\n\nحصة 15').lines[1]).toEqual({ number: 3, text: 'حصة 15' });
  expect(documentExcerpt('س'.repeat(12001)).truncated).toBe(true);
});

it('charges two points once on local document admission and never stores source in the audit', async () => {
  const endpoint = '/api/v1/ai/document?workspace=newsroom';
  expect((await owner.get(endpoint).expect(200)).body.data).toEqual({ maxBytes: 1048576, binary: false });
  const key = (await owner.get('/api/v1/ai/request-key')).body.data.key;
  const post = (ext: string, body: Buffer) => owner.post(endpoint + '&extension=' + ext)
    .set(web).set('Idempotency-Key', key).set('Content-Type', 'application/octet-stream').send(body);
  const source = Buffer.from('وثيقة اختبار سرية\nالعدد ٤٨');
  await post('exe', source).expect(415);
  await post('txt', Buffer.alloc(1048577)).expect(413);
  await post('jpg', source).expect(400);
  await post('pdf', Buffer.from('%PDF-1.6\n' + 'a'.repeat(55) + '\nstartxref\n23\n%%EOF')).expect(503);
  const points = () => createAiBudget(server.db, server.config.aiUsage).points('usr-1')?.daily.used;
  expect(points()).toBe(0);
  const result = await post('md', source).expect(200);
  expect(result.body.data.lines[1]).toEqual({ number: 2, text: 'العدد ٤٨' });
  await post('md', source).expect(409);
  expect(points()).toBe(2);
  const audit = server.db.listCollection('auditLogs').filter(entry => entry.d.actionType === 'AI_ATTACHMENT_READ');
  expect(audit).toHaveLength(1);
  expect(JSON.stringify(audit)).not.toContain('وثيقة اختبار سرية');
});

import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
let admin: Awaited<ReturnType<typeof loginAgent>>;
const header = { 'X-NRCS-Client': 'web' };
const secret = 'نص المسودة الخاصة لا يخرج إلى سجل المراجعة';
beforeAll(async () => {
  server = await createTestServer();
  admin = await loginAgent(server.app, 'admin@akhbar.tv');
});
afterAll(() => server.close());

const write = async (c: 'news' | 'bulletinStories', id: string, patch: object) => {
  const row = server.db.getRow(c, id)!;
  return (await admin.post('/api/v1/data/sync').set(header)
    .send({ ops: [{ c, id, op: 'upsert', baseV: row.v, d: { ...row.d, ...patch } }] })).body.results[0];
};
const audits = (id: string) => server.db.listCollection('auditLogs')
  .map(row => row.d).filter(entry => entry.actionType === 'AI_HUMAN_REVIEW' && entry.targetId === id);

it('ties explicit human review of breaking news to a saved version, without accepting forged receipts', async () => {
  const id = 'news-ai';
  const item = server.db.listCollection('news')[0].d;
  const actor = (await admin.get('/api/v1/auth/me')).body.user;
  const d = { ...item, id, title: secret, content: secret + ' مع معلومات كافية للنشر',
    aiAssisted: true, status: 'UNDER_REVIEW', isBreaking: true, authorId: 'usr-3' };
  const created = (await admin.post('/api/v1/data/sync').set(header)
    .send({ ops: [{ c: 'news', id, op: 'upsert', d }] })).body.results[0];
  expect(created.ok, created.message).toBe(true);
  const row = server.db.getRow('news', id)!;
  const approve = { status: 'APPROVED' };
  const send = (patch: object) => write('news', id, patch);
  expect(await send({ ...approve, aiAssisted: false, aiReview: { byId: 'fake' } })).toMatchObject({ ok: false });
  expect(await send({ ...approve, aiReviewVersion: row.v + 1 })).toMatchObject({ ok: false });
  expect(await send({ ...approve, aiReviewVersion: row.v, title: 'تغيير' })).toMatchObject({ ok: false });
  expect(audits(id)).toHaveLength(0);
  const signed = await send({ ...approve, aiReviewVersion: row.v, aiReview: { byId: 'fake' } });
  expect(signed.ok, signed.message).toBe(true);
  const stored = server.db.getRow('news', id)!.d;
  expect(stored.aiReview).toMatchObject({ version: row.v, byId: actor.id, byName: actor.fullName, at: expect.any(String) });
  expect(stored.aiReviewVersion).toBeUndefined();
  expect(audits(id)).toHaveLength(1);
  expect(audits(id)[0]).toMatchObject({ userId: actor.id, userName: actor.fullName, details: expect.stringContaining(String(row.v)) });
  expect(JSON.stringify(audits(id))).not.toContain(secret);
  expect(await send({ status: 'PUBLISHED', title: 'تغيير', aiAssisted: false })).toMatchObject({ ok: false });
  expect(await send({ status: 'UNDER_REVIEW', aiAssisted: false })).toMatchObject({ ok: true });
  expect(server.db.getRow('news', id)!.d.aiAssisted).toBe(true);
  expect(server.db.getRow('news', id)!.d.aiReview).toBeUndefined();
  expect(await send({ ...approve, aiReviewVersion: row.v })).toMatchObject({ ok: false });
});

it('prevents unsigned bulletin sign-off and revokes it on edits even by the approver', async () => {
  const id = 'story-ai';
  const bulletin = server.db.listCollection('bulletins')[0].d;
  server.db.writeRow('bulletins', 'bulletin-ai', { ...bulletin, id: 'bulletin-ai', approvalSteps: [] }, 0, null);
  const row = server.db.writeRow('bulletinStories', id, { id, bulletinId: 'bulletin-ai', rank: 1000, slug: 'القصة',
    type: 'READER', script: secret, status: 'READY', aiAssisted: true, writerId: 'usr-3' }, 1, null);
  const send = (patch: object) => write('bulletinStories', id, patch);
  expect(await send({ status: 'APPROVED' })).toMatchObject({ ok: false });
  expect(await send({ status: 'APPROVED', aiReviewVersion: row.v })).toMatchObject({ ok: true });
  expect(server.db.getRow('bulletinStories', id)!.d.aiReview.version).toBe(row.v);
  expect(audits(id)).toHaveLength(1);
  expect(await send({ script: 'نص جديد' })).toMatchObject({ ok: true });
  const changed = server.db.getRow('bulletinStories', id)!.d;
  expect(changed.status).toBe('READY');
  expect(changed.aiReview).toBeUndefined();
  expect(changed.approvals).toEqual([]);
});

it('requires a versioned episode review for guest questions and presenter introductions', async () => {
  const id = 'ep-101';
  const get = () => server.db.getRow('episodes', id)!;
  const send = async (patch: object) => (await admin.post('/api/v1/data/sync').set(header).send({ ops: [
    { c: 'episodes', id, op: 'upsert', baseV: get().v, d: { ...get().d, ...patch } },
  ] })).body.results[0];
  const q = { id: 'ai-guest', episodeId: id, questionText: secret, orderIndex: 1, isAsked: false, aiAssisted: true };
  const saved = await send({ status: 'PLANNING', questions: [q], introScript: secret, introAiAssisted: true, aiReview: { byId: 'fake' } });
  expect(saved.ok, saved.message).toBe(true);
  expect(get().d.aiReview).toBeUndefined();
  expect((await send({ status: 'ON_AIR', introAiAssisted: false, questions: [{ ...q, aiAssisted: false }] })).ok).toBe(false);
  expect((await send({ questions: [{ ...q, isAsked: true }] })).ok).toBe(false);
  expect((await send({ aiReviewVersion: get().v, introScript: 'تغير' })).ok).toBe(false);
  const v = get().v;
  expect((await send({ aiReviewVersion: v })).ok).toBe(true);
  expect(get().d.aiReview.version).toBe(v);
  expect(audits(id)).toHaveLength(1);
  expect((await send({ questions: [{ ...q, questionText: 'نص لاحق' }] })).ok).toBe(true);
  expect(get().d.aiReview).toBeUndefined();
});

it('guards publication after a handover summary is saved and subsequently edited', async () => {
  const actor = await loginAgent(server.app, 'journalist@akhbar.tv');
  const id = 'handover-ai';
  const draft = { id, schemaVersion: 1, departmentId: 'newsroom', sourceDate: '2026-10-11', sourceShift: 'MORNING',
    recipientDate: '2026-10-11', recipientShift: 'EVENING', title: 'تسليم', note: secret, references: [], aiAssisted: true };
  const path = '/api/v1/shift-handovers';
  const created = await actor.post(path).set(header).send(draft);
  expect(created.status).toBe(200);
  const saved = await actor.patch(path + '/' + id).set(header)
    .send({ draft: { ...draft, note: secret + ' 2', aiAssisted: undefined }, baseV: created.body.row.v });
  expect(saved.body.row.d.aiAssisted).toBe(true);
  const baseV = saved.body.row.v;
  const publish = (aiReviewVersion?: number) => actor.post(path + '/' + id + '/publish').set(header).send({ baseV, aiReviewVersion });
  expect((await publish()).status).toBe(400);
  expect((await publish(created.body.row.v)).status).toBe(400);
  expect((await publish(baseV)).body.row.d.aiReview.version).toBe(baseV);
  expect(audits(id)).toHaveLength(1);
  expect(JSON.stringify(audits(id))).not.toContain(secret);
});

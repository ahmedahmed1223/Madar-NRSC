import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { approveDueBulletinMedia } from '../../src/server/bulletinMediaReview';
import { evaluateBulletinReadiness } from '../../src/shared/bulletinReadiness';
import { restoreBulletinStoryDraft } from '../../src/server/bulletinStoryVersions';
import { storyContentChanged, storyError } from '../../src/shared/bulletins';

const header = { 'X-NRCS-Client': 'web' };
const bulletinId = 'media-review-bulletin';
const storyId = 'media-review-story';
let server: Awaited<ReturnType<typeof createTestServer>>;

beforeEach(async () => {
  server = await createTestServer();
  const bulletin = server.db.listCollection('bulletins')[0].d;
  server.db.writeRow('bulletins', bulletinId, { ...bulletin, id: bulletinId, editorId: 'usr-2', approvalSteps: [] }, 0, null);
  for (const id of ['first', 'alternative']) {
    server.db.insertUpload({ id, storedName: `${id}.mp4`, originalName: `${id}.mp4`, scope: 'media', mimeType: 'video/mp4', sizeBytes: 24, uploadedBy: 'usr-3', createdAt: new Date().toISOString() });
    server.db.writeRow('media', id, { id, title: id, mediaType: 'VIDEO', durationSeconds: 30, url: `/api/v1/media/files/${id}` }, 0, 'usr-3');
  }
});
afterEach(() => server.close());

it('keeps timed quality notes tied to the reviewed upload after replacement', async () => {
  const writer = await signIn('journalist');
  const editor = await signIn('editor');
  const media = server.db.getRow('media', 'first')!;
  server.db.writeRow('media', 'first', { ...media.d, durationSeconds: 60 }, media.p, null);
  const { mediaReview } = await save(writer, { clipMediaId: 'first' });
  const note = (seconds: number) => editor.post(`/api/v1/bulletins/${bulletinId}/stories/${storyId}/media-review`)
    .set(header).send({ action: 'NOTE', reviewId: mediaReview.id, text: 'تفاوت الصوت', seconds });
  await note(12).expect(200);
  await note(43).expect(200);
  await note(43).expect(200);
  await note(61).expect(400);
  const replacement = (await save(writer, { clipMediaId: 'alternative' })).mediaReview;
  expect(replacement.state).toBe('REPLACEMENT');
  expect(replacement.notes).toMatchObject([12, 43].map(seconds => ({ seconds, reviewId: mediaReview.id, uploadId: 'first' })));
  await note(21).expect(409);
});

const row = () => server.db.getRow('bulletinStories', storyId)!;
const signIn = (role: 'journalist' | 'editor') => loginAgent(server.app, `${role}@akhbar.tv`);
type Agent = Awaited<ReturnType<typeof signIn>>;
async function save(writer: Agent, patch: Record<string, unknown>) {
  const current = row();
  const story = { id: storyId, bulletinId, rank: 1500, slug: 'القصة', type: 'PKG', script: '', clipSeconds: 30, status: 'DRAFT', ...current?.d, ...patch };
  const res = await writer.post('/api/v1/data/sync').set(header).send({ ops: [{ c: 'bulletinStories', id: storyId, op: 'upsert', d: story, baseV: current?.v }] });
  expect(res.body.results[0]).toMatchObject({ ok: true });
  return row().d;
}

const decide = (actor: Agent, action: 'APPROVE' | 'REQUEST_REPLACEMENT', reviewId = row().d.mediaReview.id) => actor
  .post(`/api/v1/bulletins/${bulletinId}/stories/${storyId}/media-review`).set(header).send({ action, reviewId });

it('persists a single external clip, checks its duration and restores the source without mixing it with library media', async () => {
  const writer = await signIn('journalist');
  const clipUrl = 'https://video.example.org/لقطة?start=8&end=38';
  const external = await save(writer, { clipUrl });
  expect(external.clipUrl).toBe(clipUrl);
  expect(external.mediaReview).toBeUndefined();
  const issues = (clipSeconds: number) => evaluateBulletinReadiness(server.db.getRow('bulletins', bulletinId)!.d,
    [{ ...external, clipSeconds }], [], [], new Date()).map(issue => issue.code);
  expect(issues(30)).not.toContain('VIDEO');
  expect(issues(0)).toContain('VIDEO');
  expect(storyContentChanged(external, { ...external, clipUrl: 'https://video.example.org/other' })).toBe(true);
  for (const invalid of ['javascript:alert(1)', 'data:text/html,1', '//example.org', 'https://', 'https://user:pass@example.org', 'http://a b', 'https://a/' + 'b'.repeat(2000), 3]) {
    expect(storyError({ ...external, clipUrl: invalid })).toContain('رابط فيديو');
  }
  expect(storyError({ ...external, type: 'READER' })).toContain('مصدر فيديو');
  const res = await writer.post('/api/v1/data/sync').set(header).send({ ops: [
    { c: 'bulletinStories', id: storyId, op: 'upsert', d: { ...external, clipMediaId: 'first' }, baseV: row().v },
  ] });
  expect(res.body.results[0].ok).toBe(false);
  const library = await save(writer, { clipUrl: undefined, clipMediaId: 'first' });
  expect(library.clipUrl).toBeUndefined();
  expect(library.mediaReview.mediaId).toBe('first');
  const restored = restoreBulletinStoryDraft(library, external);
  expect(restored.clipUrl).toBe(clipUrl);
  expect(restored.clipMediaId).toBeUndefined();
  const back = await save(writer, { clipUrl, clipMediaId: undefined });
  expect(back.clipMediaId).toBeUndefined();
  expect(back.clipUrl).toBe(clipUrl);
});

it('starts one server-owned three-minute review and keeps full editorial approval independent', async () => {
  const writer = await signIn('journalist');
  const story = await save(writer, { clipMediaId: 'first', mediaReview: { state: 'APPROVED', deadlineAt: 'fake' } });
  const review = story.mediaReview;
  expect(review).toMatchObject({ state: 'PREVIEW', mediaId: 'first' });
  expect(Date.parse(review.deadlineAt) - Date.parse(review.startedAt)).toBe(180_000);
  const issues = evaluateBulletinReadiness(server.db.getRow('bulletins', bulletinId)!.d, [story], [], server.db.listCollection('media').map(row => row.d), new Date());
  expect(issues.map(issue => issue.code)).toEqual(expect.arrayContaining(['MEDIA_REVIEW', 'APPROVAL']));
  await save(writer, { slug: 'عنوان جديد' });
  expect(row().d.mediaReview).toEqual(review);
  expect(approveDueBulletinMedia(server.db, new Date(Date.parse(review.deadlineAt) - 1))).toBe(0);
  expect(approveDueBulletinMedia(server.db, new Date(review.deadlineAt))).toBe(1);
  expect(approveDueBulletinMedia(server.db, new Date(review.deadlineAt))).toBe(0);
  expect(row().d).toMatchObject({ status: 'DRAFT', rank: 1500, mediaReview: { state: 'APPROVED', decision: 'AUTOMATIC' } });
});

it('authorizes early decisions and keeps the rejected clip and its replacement out of auto-approval', async () => {
  const writer = await signIn('journalist');
  const editor = await signIn('editor');
  const first = await save(writer, { clipMediaId: 'first', floated: true });
  expect((await decide(writer, 'REQUEST_REPLACEMENT')).status).toBe(403);
  expect((await decide(editor, 'REQUEST_REPLACEMENT')).status).toBe(200);
  const minuteAfter = new Date(Date.parse(first.mediaReview.deadlineAt) + 60_000);
  expect(approveDueBulletinMedia(server.db, minuteAfter)).toBe(0);
  await save(writer, { clipMediaId: null });
  expect((await save(writer, { clipMediaId: 'first' })).mediaReview.state).toBe('REJECTED');
  const alternative = await save(writer, { clipMediaId: 'alternative' });
  expect(alternative).toMatchObject({ floated: true, rank: 1500, mediaReview: { state: 'REPLACEMENT', mediaId: 'alternative' } });
  expect(alternative.mediaReview.deadlineAt).toBeUndefined();
  expect(approveDueBulletinMedia(server.db, minuteAfter)).toBe(0);
  expect((await decide(editor, 'APPROVE', first.mediaReview.id)).status).toBe(409);
  expect((await decide(editor, 'APPROVE')).status).toBe(200);
  expect(row().d).toMatchObject({ floated: true, rank: 1500, status: 'DRAFT', mediaReview: { state: 'APPROVED', decision: 'MANUAL', decidedById: 'usr-2' } });
});

it('accepts an early review once, and requires a new review if the bytes behind that library entry change', async () => {
  const writer = await signIn('journalist');
  const editor = await signIn('editor');
  await save(writer, { clipMediaId: 'first' });
  expect((await decide(editor, 'APPROVE')).status).toBe(200);
  const approved = row();
  expect(approved.d.mediaReview.decision).toBe('MANUAL');
  expect((await decide(editor, 'APPROVE')).status).toBe(200);
  expect(row().v).toBe(approved.v);

  const media = server.db.getRow('media', 'first')!;
  server.db.writeRow('media', media.id, { ...media.d, fileUrl: '/api/v1/media/files/alternative' }, media.p, 'usr-3');
  const issues = evaluateBulletinReadiness(server.db.getRow('bulletins', bulletinId)!.d, [row().d], [], server.db.listCollection('media').map(row => row.d), new Date());
  expect(issues.some(issue => issue.code === 'MEDIA_REVIEW')).toBe(true);
  await decide(editor, 'APPROVE', approved.d.mediaReview.id).expect(409);
  expect(row().v).toBe(approved.v);
  expect(row().d.mediaReview.uploadId).toBe('first');
  const replacement = (await save(writer, { slug: 'تحديث' })).mediaReview;
  expect(replacement).toMatchObject({ uploadId: 'alternative', state: 'REPLACEMENT' });
  await decide(editor, 'APPROVE', replacement.id).expect(200);
  expect(row().d).toMatchObject({ status: 'DRAFT', mediaReview: { uploadId: 'alternative', state: 'APPROVED', decision: 'MANUAL' } });
});

it('does not report a repeated approval as current after rights are revoked', async () => {
  const writer = await signIn('journalist');
  const editor = await signIn('editor');
  await save(writer, { clipMediaId: 'first' });
  await decide(editor, 'APPROVE').expect(200);
  const approved = row();
  const media = server.db.getRow('media', 'first')!;
  server.db.writeRow('media', media.id, { ...media.d, rights: { status: 'RESTRICTED' } }, media.p, 'usr-3');
  await decide(editor, 'APPROVE', approved.d.mediaReview.id).expect(409);
  expect(row().v).toBe(approved.v);
});

it('keeps expired preview out of air when media usage rights are revoked', async () => {
  const writer = await signIn('journalist');
  const editor = await signIn('editor');
  const { mediaReview } = await save(writer, { clipMediaId: 'first' });
  const media = server.db.getRow('media', 'first')!;
  server.db.writeRow('media', media.id, { ...media.d, rights: { status: 'RESTRICTED' } }, media.p, 'usr-3');
  expect((await decide(editor, 'APPROVE')).status).toBe(409);
  expect(approveDueBulletinMedia(server.db, new Date(mediaReview.deadlineAt))).toBe(1);
  expect(row().d.mediaReview.state).toBe('REPLACEMENT');
  expect((await decide(editor, 'APPROVE')).status).toBe(409);
});

it('recovers missing clip timing during explicit approval only from the verified library video', async () => {
  const writer = await signIn('journalist');
  const editor = await signIn('editor');
  await save(writer, { clipMediaId: 'first', clipSeconds: null });
  await decide(editor, 'APPROVE').expect(200);
  expect(row().d).toMatchObject({ status: 'DRAFT', clipSeconds: 30, mediaReview: { state: 'APPROVED', decision: 'MANUAL' } });
});

it('requires a saved manual duration when the reviewed file has no verified duration', async () => {
  const writer = await signIn('journalist');
  const editor = await signIn('editor');
  const media = server.db.getRow('media', 'first')!;
  server.db.writeRow('media', 'first', { ...media.d, durationSeconds: undefined }, media.p, 'usr-3');
  await save(writer, { clipMediaId: 'first', clipSeconds: null });
  await decide(editor, 'APPROVE').expect(409);
  await save(writer, { clipSeconds: 270 });
  await decide(editor, 'APPROVE').expect(200);
  expect(row().d.clipSeconds).toBe(270);
});

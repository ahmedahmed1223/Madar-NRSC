import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { buildAuthContext } from '../../src/server/auth';
import { SyncService } from '../../src/server/sync';
import { newsTimelineError, storyTimelineError, type NewsMediaCue } from '../../src/shared/newsMediaTimeline';
import { draftDifferences, selectedDraftFields } from '../../src/shared/newsDraftRecovery';
import { reviewedContentChanged } from '../../src/shared/newsApproval';
import { reconcileBulletinStory, restoreBulletinStoryDraft } from '../../src/server/bulletinStoryVersions';
import { storyContentChanged, type BulletinStory } from '../../src/shared/bulletins';

const clip = (patch: Partial<NewsMediaCue> = {}): NewsMediaCue => ({
  id: randomUUID(), kind: 'video', sourceId: 'vid-legacy', startMs: 0, durationMs: 1000, inMs: 0, ...patch,
});
const news = { videoUrl: 'https://example.org/clip', mediaIds: ['music', 'still'], mainImageUrl: '/cover.png' };
const audio = clip({ kind: 'audio', sourceId: 'music' });
const image = clip({ kind: 'image', sourceId: 'still' });
const cover = clip({ kind: 'cover', sourceId: 'cover' });

it('validates source identity, layer intervals, static media and source duration without reordering input', () => {
  const later = clip({ startMs: 1000 });
  const cues = [later, clip(), audio, { ...image, layer: 7 }, { ...cover, layer: 1 }];
  expect(newsTimelineError(cues, news)).toBeNull();
  expect(cues[0]).toBe(later);
  expect(newsTimelineError(undefined, {})).toBeNull();
  for (const invalid of [null, [clip({ id: 'x' })], [clip({ layer: 8 })], [clip({ durationMs: 0 })],
    [clip({ startMs: -1 })], [clip({ inMs: 1.5 })], [clip({ startMs: 86_400_000 })], [clip({ inMs: 86_400_000 })],
    [later, { ...later, startMs: 0 }], [clip(), image], [image, cover], [audio, { ...audio, id: randomUUID(), layer: 0 }],
    [{ ...image, inMs: 5 }], [{ ...cover, sourceId: 'x' }], [{ ...image, sourceId: 'not-attached' }],
    [{ ...audio, url: 'https://example.org/new' }], [clip({ sourceId: 'missing' })]]) {
    expect(newsTimelineError(invalid, news)).toBeTruthy();
  }
  const many = Array.from({ length: 100 }, (_, i) => clip({ startMs: i * 1000 }));
  expect(newsTimelineError(many, news)).toBeNull();
  expect(newsTimelineError([...many, clip({ startMs: 100000 })], news)).toBeTruthy();
  expect(newsTimelineError([clip()], { videos: [{ id: 'vid-legacy', kind: 'link', seconds: 0.9 }] })).toBeTruthy();
  expect(storyTimelineError([cover], {})).toBeTruthy();
  const primary = clip({ sourceId: 'story-clip' });
  expect(storyTimelineError([primary], {})).toBeTruthy();
  expect(storyTimelineError([primary], { clipUrl: news.videoUrl, clipSeconds: 1 })).toBeNull();
  expect(storyTimelineError([primary], { clipMediaId: 'v1', clipSeconds: 0.7 })).toBeTruthy();
});

it('recovers a cut separately, invalidates review and refuses stale edits to a replaced source', () => {
  const cut = { mediaTimeline: [image] };
  const diff = draftDifferences({ mediaTimeline: [] }, cut, false);
  expect(selectedDraftFields({}, diff, ['mediaTimeline'])).toEqual(cut);
  expect(draftDifferences(cut, {}, false)).toEqual([]);
  expect(reviewedContentChanged({}, cut)).toBe(true);
  expect(storyContentChanged({}, cut)).toBe(true);
  expect(reconcileBulletinStory({}, cut, { status: 'APPROVED' })).toBeNull();
  expect(reconcileBulletinStory({}, cut, { clipMediaId: 'new' })).toBeNull();
  expect(reconcileBulletinStory({}, { clipMediaId: 'new' }, cut)).toBeNull();
  expect(reconcileBulletinStory(cut, cut, { script: 'خبر' })?.data).toEqual({ ...cut, script: 'خبر' });
  expect(restoreBulletinStoryDraft(cut as BulletinStory, {} as BulletinStory).mediaTimeline).toEqual([]);
});

it('persists cuts through sync, guards types, private files, missing sources and duration, and preserves older clients', async () => {
  const server = await createTestServer();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const { db } = server;
    const save = async (c: 'news' | 'bulletinStories', id: string, patch: object, baseV?: number) => {
      const before = db.getRow(c, id);
      const reply = await admin.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
        ops: [{ c, id, op: 'upsert', baseV: baseV ?? before?.v, d: { ...before?.d, ...patch, id } }],
      }).expect(200);
      return reply.body.results[0];
    };
    db.writeRow('media', 'still', { id: 'still', mediaType: 'IMAGE' }, 0, null);
    db.writeRow('media', 'music', { id: 'music', mediaType: 'AUDIO', durationSeconds: 2 }, 0, null);
    db.writeRow('media', 'private', { id: 'private', mediaType: 'IMAGE', privateMessageMedia: true }, 0, null);
    db.writeRow('media', 'restricted', { id: 'restricted', mediaType: 'IMAGE', rights: { status: 'RESTRICTED' } }, 0, null);
    const article = 'news-test-montage';
    const cut = { mediaTimeline: [image, audio] };
    expect(await save('news', article, { title: 'مونتاج', content: 'نص', status: 'DRAFT', mediaIds: news.mediaIds, ...cut })).toMatchObject({ ok: true });
    const first = db.getRow('news', article)!;
    expect(first.d.mediaTimeline).toEqual(cut.mediaTimeline);
    expect(await save('news', article, { mediaTimeline: undefined, title: 'النص الجديد' })).toMatchObject({ ok: true });
    expect(db.getRow('news', article)?.d.mediaTimeline).toEqual(cut.mediaTimeline);
    expect(await save('news', article, { mediaTimeline: [] }, first.v)).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(await save('news', article, { mediaIds: [] })).toMatchObject({ ok: false });
    expect(await save('news', article, { mediaTimeline: [] })).toMatchObject({ ok: true });
    expect(db.getRow('news', article)?.d.mediaTimeline).toBeUndefined();
    const story = 'bst-test-montage';
    const data = { bulletinId: 'bul-demo-main', slug: 'خبر محلي', rank: 9, type: 'READER', status: 'DRAFT', script: 'مقدمة' };
    const actor = db.listCollection('users').find(row => row.d.role === 'SUPER_ADMIN')!.d;
    const auth = buildAuthContext(db, actor, 'test');
    const sync = new SyncService(db, server.config.dataDir);
    for (const restricted of [
      { ...auth, can: (permission: string) => permission !== 'media.view' && auth.can(permission) },
      { ...auth, moduleScopeAllowed: (module: string) => module !== 'media' },
    ]) {
      const result = sync.apply(restricted, [{ c: 'bulletinStories', id: story, op: 'upsert', d: { id: story, ...data, ...cut } }])[0];
      expect(result).toMatchObject({ ok: false, code: 'FORBIDDEN' });
      expect(db.getRow('bulletinStories', story)).toBeFalsy();
    }
    expect(await save('bulletinStories', story, { ...data, ...cut })).toMatchObject({ ok: true });
    for (const cue of [{ ...image, sourceId: 'private' }, { ...image, sourceId: 'missing' }, { ...image, sourceId: 'restricted' },
      { ...image, sourceId: 'music' }, { ...audio, inMs: 1001 }]) {
      expect(await save('bulletinStories', story, { mediaTimeline: [cue] })).toMatchObject({ ok: false });
    }
    expect(db.getRow('bulletinStories', story)?.d.mediaTimeline).toEqual(cut.mediaTimeline);
    expect(await save('bulletinStories', story, { status: 'READY' })).toMatchObject({ ok: true });
    expect(await save('bulletinStories', story, { status: 'APPROVED' })).toMatchObject({ ok: true });
    expect(await save('bulletinStories', story, { mediaTimeline: [image] })).toMatchObject({ ok: true });
    expect(db.getRow('bulletinStories', story)?.d).toMatchObject({ status: 'READY', approvals: [] });
  } finally { server.close(); }
});

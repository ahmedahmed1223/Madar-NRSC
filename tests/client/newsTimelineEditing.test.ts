import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { clipEnd, mediaTrack, splitCue, trackConflict } from '../../src/components/news/newsTimelineEditing';
import { createNewsApi } from '../../src/services/domains/newsApi';
import { RbacService } from '../../src/services/rbacService';
import { contentSignature, isQualityPassed } from '../../src/shared/newsWorkflow';
import { newsTimelineError, type NewsMediaCue } from '../../src/shared/newsMediaTimeline';
import type { SystemSettings, User } from '../../src/types';

vi.mock('../../src/services/domains/storeContext', async (importOriginal) => {
  const rows = new Map<string, unknown>();
  return {
    ...await importOriginal<object>(),
    getStored: (key: string, fallback: unknown) => structuredClone(rows.get(key) ?? fallback),
    setStored: (key: string, value: unknown) => rows.set(key, JSON.parse(JSON.stringify(value))),
  };
});

afterEach(() => vi.restoreAllMocks());

const clip: NewsMediaCue = {
  id: randomUUID(), kind: 'video', sourceId: 'vid-legacy', startMs: 3000, inMs: 1400, durationMs: 10000, layer: 2,
};
const videoUrl = 'https://example.org/video';

it.each(['video', 'audio', 'image', 'cover'] as const)('splits %s without moving the end or mutating the original', kind => {
  const moving = kind === 'video' || kind === 'audio';
  const target = { ...clip, kind, inMs: moving ? clip.inMs : 0 };
  const cues = [target];
  for (const at of [2000, target.startMs, clipEnd(target), 15000]) expect(splitCue(cues, target, at, randomUUID())).toBe(cues);
  const id = randomUUID();
  const [left, right] = splitCue(cues, target, 5200, id);
  expect(left).toEqual({ ...target, durationMs: 2200 });
  expect(right).toEqual({ ...target, id, startMs: 5200, durationMs: 7800, inMs: moving ? 3600 : 0 });
  expect(clipEnd(right)).toBe(clipEnd(target));
  expect(trackConflict([right, left])).toBeUndefined();
  expect(target.durationMs).toBe(10000);
});

it('identifies only collisions within a lane, consistently with the server', () => {
  const other = { ...clip, id: randomUUID(), startMs: clipEnd(clip) - 1 };
  expect(trackConflict([other, clip])).toBe(mediaTrack(clip));
  expect(newsTimelineError([other, clip], { videoUrl })).toBeTruthy();
  expect(trackConflict([clip, { ...other, layer: 3 }, { ...other, kind: 'audio' }])).toBeUndefined();
  expect(trackConflict([clip, { ...other, kind: 'cover' }])).toBe(mediaTrack(clip));
});

it('preserves the offline cut on creation and partial edits, rejects dangling sources and clears explicitly', () => {
  vi.spyOn(RbacService, 'hasPermission').mockReturnValue(true);
  const api = createNewsApi({
    getCurrentUser: () => ({ id: 'writer', fullName: 'محرّر' }) as User,
    getSettings: () => ({} as SystemSettings),
    getUsers: () => [], getOnAirStates: () => [], logActivity: vi.fn(),
  });
  const { id } = api.saveNews({ title: 'تقرير محلي', videoUrl, mediaTimeline: [clip] });
  expect(api.saveNews({ id, summary: 'ملخص الخبر' }).mediaTimeline).toEqual([clip]);
  expect(() => api.saveNews({ id, videoUrl: undefined })).toThrow();
  expect(() => api.saveNews({ title: 'تقرير', mediaTimeline: [clip] })).toThrow();
  expect(api.saveNews({ id, mediaTimeline: undefined }).mediaTimeline).toEqual([clip]);
  api.saveNews({ id, mediaTimeline: [], videoUrl: undefined });
  expect(api.saveNews({ id, title: 'نص فقط' }).mediaTimeline).toEqual([]);
});

it('keeps text-only approvals and invalidates a reviewed cut as soon as its trim changes offline', () => {
  const text = { title: 'عنوان' };
  const original = { ...text, mediaTimeline: [clip] };
  const qualityCheck = { signature: contentSignature(original), byId: 'editor', byName: 'مدقّق', at: new Date().toISOString() };
  expect(contentSignature(text)).toBe(contentSignature({ ...text, mediaTimeline: [] }));
  expect(isQualityPassed({ ...original, qualityCheck })).toBe(true);
  expect(isQualityPassed({ ...original, mediaTimeline: [{ ...clip, inMs: 50 }], qualityCheck })).toBe(false);
});

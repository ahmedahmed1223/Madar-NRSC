import { describe, expect, it } from 'vitest';
import { bulletinAirProgress, isUpcomingStory } from '../../src/shared/bulletinAirProgress';
import { bulletinAsShow, type Bulletin, type BulletinStory } from '../../src/shared/bulletins';
import type { OnAirState } from '../../src/shared/onair';

const startedAt = '2026-12-28T16:00:00Z';
const bulletin: Bulletin = {
  id: 'evening', anchors: ['سلمى'], kind: 'NEWS', title: 'المساء', date: '2026-12-28',
  startTime: '18:00', plannedSeconds: 480, status: 'ON_AIR', createdAt: startedAt, updatedAt: startedAt,
};
const row = (id: string, rank: number, extra: Partial<BulletinStory> = {}): BulletinStory => ({
  id, bulletinId: bulletin.id, rank, slug: id, type: 'READER', status: 'APPROVED',
  script: 'نص القراءة', createdAt: startedAt, updatedAt: startedAt, ...extra,
});
const stories = [row('first', 1), row('skip', 2), row('now', 3), row('hold', 4, { floated: true }),
  row('omit', 5, { killed: true }), row('next', 6, { status: 'READY' }), row('later', 7)];
const live: OnAirState = {
  id: bulletin.id, episodeId: bulletin.id, episodeTitle: bulletin.title, status: 'LIVE',
  startedAt, segmentStartedAt: '2026-12-28T16:00:10Z', currentSegmentId: 'now',
  log: [
    { segmentId: 'first', title: 'first', startedAt, endedAt: '2026-12-28T16:00:10Z' },
    { segmentId: 'now', title: 'now', startedAt: '2026-12-28T16:00:10Z' },
  ],
};
const read = (state = live, rows = stories) =>
  bulletinAirProgress(bulletinAsShow(bulletin, rows, state.currentSegmentId), state);

describe('bulletin progress from the director’s takes', () => {
  it('counts actual takes, not skipped positions, and keeps the unapproved next story visible', () => {
    const progress = read();
    expect(progress).toMatchObject({ position: 3, total: 5, current: { id: 'now' }, next: { id: 'next', notApproved: true } });
    expect([...progress.aired]).toEqual(['first']);
    expect([...progress.upcoming]).toEqual(['next', 'later']);
    expect(stories.filter(s => isUpcomingStory(bulletin, stories, live, s.id, startedAt)).map(s => s.id)).toEqual(['next', 'later']);
  });

  it('follows reordered ranks without clearing earlier takes or counting a repeat twice', () => {
    const moved = stories.map(s => s.id === 'first' ? { ...s, rank: 3.5 } : s);
    const state = { ...live, log: [live.log[0], ...live.log] };
    expect(read(state, moved).next?.id).toBe('first');
    expect(read(state, moved).aired.size).toBe(1);
    expect(isUpcomingStory(bulletin, moved, state, 'first', startedAt)).toBe(false);
  });

  it('keeps a floated current on the air until the director moves on', () => {
    const moved = stories.map(s => s.id === 'now' ? { ...s, floated: true } : s);
    expect(isUpcomingStory(bulletin, moved, live, 'next', startedAt)).toBe(true);
    expect(read(live, moved).current?.id).toBe('now');
  });

  it('blocks late saves after a take, a jump, a new session, a reorder, or reassignment', () => {
    expect(isUpcomingStory(bulletin, stories, { ...live, currentSegmentId: 'next' }, 'next', startedAt)).toBe(false);
    expect(isUpcomingStory(bulletin, stories, { ...live, currentSegmentId: 'later' }, 'next', startedAt)).toBe(false);
    expect(isUpcomingStory(bulletin, stories, live, 'next', 'old')).toBe(false);
    expect(isUpcomingStory(bulletin, stories.map(s => s.id === 'next' ? { ...s, rank: 0 } : s), live, 'next', startedAt)).toBe(false);
    expect(isUpcomingStory(bulletin, stories.map(s => s.id === 'next' ? { ...s, bulletinId: 'other' } : s), live, 'next', startedAt)).toBe(false);
  });

  it('does not infer progress from a paused, missing, unrelated or unrecognized signal', () => {
    for (const state of [
      { ...live, status: 'PAUSED' } as unknown as OnAirState,
      { ...live, episodeId: 'other' }, { ...live, currentSegmentId: 'missing' },
    ]) {
      expect(read(state).current).toBeUndefined();
      expect(read(state).next).toBeUndefined();
      expect(isUpcomingStory(bulletin, stories, state, 'next', startedAt)).toBe(false);
    }
    expect(isUpcomingStory(bulletin, stories, undefined, 'next', startedAt)).toBe(false);
  });

  it('rejects a LIVE signal that disagrees with the bulletin status', () => {
    for (const status of ['PLANNING', 'DONE'] as const) {
      const other = { ...bulletin, status };
      expect(isUpcomingStory(other, stories, live, 'next', startedAt)).toBe(false);
      expect(bulletinAirProgress(bulletinAsShow(other, stories), live).current).toBeUndefined();
    }
  });

  it('shows only the actual aired set after end, even when the last id is retained', () => {
    const ended = { ...live, status: 'ENDED' as const, endedAt: '2026-12-28T16:00:25Z' };
    expect([...read(ended).aired]).toEqual(['first', 'now']);
    expect(read(ended).current).toBeUndefined();
    expect(read(ended).upcoming.size).toBe(0);
    expect(isUpcomingStory(bulletin, stories, ended, 'next', startedAt)).toBe(false);
  });
});

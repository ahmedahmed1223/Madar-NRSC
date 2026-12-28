import { bulletinAsShow, type Bulletin, type BulletinStory } from './bulletins';
import type { OnAirState } from './onair';

/** Order determines what follows. Only the director's log tells us what actually ran. */
export function bulletinAirProgress(show: ReturnType<typeof bulletinAsShow>, live: OnAirState | null | undefined) {
  const { rundown } = show;
  const state = live?.episodeId === show.id && live.id === show.id && live.startedAt && Array.isArray(live.log)
    ? live : undefined;
  const index = state?.status === 'LIVE' && show.status === 'ON_AIR'
    ? rundown.findIndex(row => row.id === state.currentSegmentId) : -1;
  const current = index >= 0 ? rundown[index] : undefined;
  const next = current ? rundown[index + 1] : undefined;
  const aired = new Set<string>();
  const upcoming = new Set<string>();
  if (state && (current || state.status === 'ENDED')) {
    for (const entry of state.log) {
      if (entry.segmentId !== current?.id || entry.endedAt) aired.add(entry.segmentId);
    }
    if (current) {
      for (const row of rundown.slice(index + 1)) {
        if (!aired.has(row.id)) upcoming.add(row.id);
      }
    }
  }
  return { current, next, position: index + 1, total: rundown.length, aired, upcoming,
    startedAt: current ? state?.startedAt : undefined, ended: state?.status === 'ENDED' };
}

export type BulletinAirProgress = ReturnType<typeof bulletinAirProgress>;

/** The shortcut is valid only for a future, never-taken story in the same live session. */
export function isUpcomingStory(bulletin: Bulletin, stories: BulletinStory[], live: OnAirState | undefined,
  storyId: string, expectedStartedAt: string): boolean {
  if (!expectedStartedAt || live?.status !== 'LIVE' || live.startedAt !== expectedStartedAt ||
      bulletin.deletedAt || bulletin.status !== 'ON_AIR') return false;
  const show = bulletinAsShow(bulletin, stories.filter(s => s.bulletinId === bulletin.id), live.currentSegmentId);
  return bulletinAirProgress(show, live).upcoming.has(storyId);
}

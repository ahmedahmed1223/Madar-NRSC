import { expect, it, vi } from 'vitest';
import { collectionSelection } from '../../src/hooks/useCollection';
import type { DataStore } from '../../src/services/dataStore';
import { createProductionApi } from '../../src/services/domains/productionApi';
import { COLLECTIONS } from '../../src/shared/collections';
import { bulletinAsShow, type Bulletin, type BulletinStory } from '../../src/shared/bulletins';
import type { Episode, SystemSettings, User } from '../../src/types';
import type { OnAirState } from '../../src/shared/onair';

const rows = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../../src/services/domains/storeContext', async importOriginal => ({
  ...await importOriginal<object>(),
  getSnapshot: (key: string, fallback: unknown) => rows.get(key) ?? fallback,
}));
it('visits each bulletin links once when preparing shows, preserving the current floated live story and order', () => {
  const bulletins = Array.from({ length: 100 }, (_, i) => ({
    id: 'b' + i, title: 'نشرة ' + i, kind: 'MAIN', date: '2026-12-31', startTime: '20:00',
    status: 'PLANNING', anchors: ['مقدم'], plannedSeconds: 900,
  } as Bulletin));
  let visits = 0;
  const stories = Array.from({ length: 500 }, (_, i) => ({
    id: 's' + i, get bulletinId() { visits++; return 'b' + (i % bulletins.length); },
    rank: 500 - i, type: 'READER', slug: 'قصة ' + i, createdAt: '2026-12-30', updatedAt: '2026-12-30', status: i % 2 ? 'READY' : 'APPROVED', script: 'نص القصة ' + i,
    floated: i === 100, killed: i === 200, deletedAt: i === 300 ? '2026-12-30' : undefined,
  } as BulletinStory));
  const episode = { id: 'episode', programId: 'programme', rundown: [] } as unknown as Episode;
  const deletedEpisode = { ...episode, id: 'deleted-episode', programId: 'deleted-programme' };
  rows.set(COLLECTIONS.episodes.storageKey, [episode, deletedEpisode]);
  rows.set(COLLECTIONS.programs.storageKey, [{ id: 'deleted-programme', deletedAt: '2026-12-30' }]);
  rows.set(COLLECTIONS.bulletins.storageKey, bulletins);
  rows.set(COLLECTIONS.bulletinStories.storageKey, stories);
  const state = { status: 'LIVE', episodeId: 'b0', currentSegmentId: 's100' } as OnAirState;
  rows.set(COLLECTIONS.onAir.storageKey, [state]);
  const settings = {} as SystemSettings;
  const api = createProductionApi({
    getCurrentUser: () => ({ id: 'director' }) as User, getSettings: () => settings, getUsers: () => [],
    getOnAirStates: () => rows.get(COLLECTIONS.onAir.storageKey) as OnAirState[], logActivity: () => {},
  });
  const legacy = () => [episode, ...bulletins.map(b => bulletinAsShow(b, stories.filter(s => !s.deletedAt && s.bulletinId === b.id), b.id === 'b0' ? 's100' : undefined, settings))];
  const expected = legacy();
  visits = 0;
  expect(api.getAirShows()).toEqual(expected);
  expect(visits).toBeLessThanOrEqual(stories.length);
  const store = { getSnapshot: (key: string, fallback: unknown) => rows.get(key) ?? fallback } as DataStore;
  let reads = 0;
  const selector = collectionSelection(store, ['episodes', 'programs', 'bulletins', 'bulletinStories', 'onAir', 'settings'], () => { reads++; return api.getAirShows(); });
  const first = selector.getSnapshot();
  for (let tick = 0; tick < 60; tick++) expect(selector.getSnapshot()).toBe(first);
  expect(reads).toBe(1);
  rows.set(COLLECTIONS.onAir.storageKey, [{ ...state, currentSegmentId: 's200' }]);
  const second = selector.getSnapshot();
  expect(reads).toBe(2);
  expect(second.find(show => show.id === 'b0').rundown.map(segment => segment.id)).toContain('s200');
  expect(second.find(show => show.id === 'b0').rundown.map(segment => segment.id)).not.toContain('s100');
  rows.set(COLLECTIONS.onAir.storageKey, [state]);
  if (process.env.MADAR_FRONTEND_BENCH) {
    const measure = (fn: () => unknown) => {
      const elapsed = [];
      for (let repetition = 0; repetition < 5; repetition++) {
        const start = performance.now();
        for (let tick = 0; tick < 60; tick++) fn();
        elapsed.push(performance.now() - start);
      }
      return elapsed.sort((a, b) => a - b)[2];
    };
    selector.getSnapshot();
    console.log('60 synthetic render reads (ms, median of 5):', {
      legacy: measure(legacy), grouped: measure(api.getAirShows), selected: measure(selector.getSnapshot),
    });
  }
});

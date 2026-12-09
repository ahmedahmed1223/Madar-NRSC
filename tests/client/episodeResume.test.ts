import { afterEach, expect, it, vi } from 'vitest';
import { episodeResumeKey, readSavedEpisode, saveEpisodeReference, scopedEpisodeSummary } from '../../src/services/episodeResume';

afterEach(() => vi.unstubAllGlobals());

it('retains one episode ID only, separated by account, database and station', () => {
  const items = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => items.set(key, value), removeItem: (key: string) => items.delete(key),
  });
  const key = episodeResumeKey('person', 'db', 'station');
  expect(saveEpisodeReference(key, './invalid')).toBe(false);
  expect(saveEpisodeReference(key, 'episode-1')).toBe(true);
  expect(saveEpisodeReference(key, 'episode-2')).toBe(true);
  expect([...items.values()]).toEqual(['episode-2']);
  expect(readSavedEpisode(key)).toBe('episode-2');
  for (const excluded of [episodeResumeKey('person-b', 'db', 'station'), episodeResumeKey('person', 'db-b', 'station'),
    episodeResumeKey('person', 'db', 'station-b'), null]) expect(readSavedEpisode(excluded)).toBeNull();
  expect(saveEpisodeReference(key, null)).toBe(true);
  expect(readSavedEpisode(key)).toBeNull();
});

it('projects only the current authorized exact episode and rejects wrong identity, duplicates and deleted records', () => {
  const scope = { userId: 'person', dbId: 'db' };
  const row = { c: 'episodes', id: 'episode-2', d: {
    id: 'episode-2', title: 'اسم حلقة', programName: 'اسم برنامج', broadcastDate: '2026-12-08', status: 'DRAFT',
    introScript: 'private text', rundown: [{ title: 'private cue' }],
  } };
  const response = { success: true, scope, rows: [row] };
  expect(scopedEpisodeSummary(response, scope, row.id)).toEqual({
    title: 'اسم حلقة', programName: 'اسم برنامج', broadcastDate: '2026-12-08', status: 'DRAFT',
  });
  for (const altered of [{ ...response, scope: { ...scope, dbId: 'other' } },
    { ...response, scope: { ...scope, userId: 'other' } }, { ...response, rows: [row, row] },
    { ...response, rows: [{ ...row, id: 'other' }] }, { ...response, rows: [{ ...row, c: 'news' }] },
    { ...response, rows: [{ ...row, d: { ...row.d, deletedAt: 'yesterday' } }] }]) {
    expect(scopedEpisodeSummary(altered, scope, row.id)).toBeNull();
  }
});

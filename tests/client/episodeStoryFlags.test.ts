import { expect, it, vi } from 'vitest';
import { createProductionApi } from '../../src/services/domains/productionApi';
import type { SystemSettings, User } from '../../src/types';

vi.mock('../../src/services/domains/storeContext', async (importOriginal) => {
  const rows = new Map<string, unknown>();
  const read = (key: string, fallback: unknown) => structuredClone(rows.get(key) ?? fallback);
  return {
    ...await importOriginal<object>(),
    getStored: read,
    getSnapshot: read,
    setStored: (key: string, value: unknown) => rows.set(key, JSON.parse(JSON.stringify(value))),
  };
});

it('keeps episode and segment flags independent across creation, timing recalculation and clearing', () => {
  const api = createProductionApi({
    getCurrentUser: () => ({ id: 'producer', fullName: 'منتج' }) as User,
    getSettings: () => ({} as SystemSettings),
    getUsers: () => [], getOnAirStates: () => [], logActivity: vi.fn(),
  });
  const { id } = api.saveEpisode({ title: 'حلقة', editorialFlagId: 'bflag-postponed' });
  api.addRundownSegment(id, { title: 'تقرير', editorialFlagId: 'bflag-proofread' });
  const episode = api.getEpisodeById(id)!;
  expect(episode).toMatchObject({
    status: 'PLANNING', editorialFlagId: 'bflag-postponed',
    rundown: [{ editorialFlagId: 'bflag-proofread', isCompleted: false }],
  });
  api.saveEpisode({ id, editorialFlagId: undefined });
  expect(api.getEpisodeById(id)).not.toHaveProperty('editorialFlagId');
  expect(api.getEpisodeById(id)?.rundown?.[0].editorialFlagId).toBe('bflag-proofread');
  api.updateEpisodeRundown(id, episode.rundown!.map(s => ({ ...s, editorialFlagId: undefined })));
  expect(api.getEpisodeById(id)?.rundown?.[0]).not.toHaveProperty('editorialFlagId');
});

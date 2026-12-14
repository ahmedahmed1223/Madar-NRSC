import { afterEach, expect, it, vi } from 'vitest';
import { createNewsApi } from '../../src/services/domains/newsApi';
import { RbacService } from '../../src/services/rbacService';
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

it('persists a new draft flag, keeps it through a partial edit, then explicitly clears it', () => {
  vi.spyOn(RbacService, 'hasPermission').mockReturnValue(true);
  const api = createNewsApi({
    getCurrentUser: () => ({ id: 'writer', fullName: 'محرّر' }) as User,
    getSettings: () => ({} as SystemSettings),
    getUsers: () => [], getOnAirStates: () => [], logActivity: vi.fn(),
  });
  const { id } = api.saveNews({ title: 'خبر', editorialFlagId: 'bflag-postponed' });
  expect(api.saveNews({ id, summary: 'ملخص الخبر' })).toMatchObject({
    status: 'DRAFT', editorialFlagId: 'bflag-postponed',
  });
  api.saveNews({ id, editorialFlagId: undefined });
  const reloaded = api.saveNews({ id, summary: 'ملخص محدّث' });
  expect(reloaded).not.toHaveProperty('editorialFlagId');
  expect(reloaded.status).toBe('DRAFT');
});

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

const api = createProductionApi({
  getCurrentUser: () => ({ id: 'producer', fullName: 'منتج' }) as User,
  getSettings: () => ({} as SystemSettings),
  getUsers: () => [{ id: 'producer', fullName: 'منتج' } as User],
  getOnAirStates: () => [], logActivity: vi.fn(),
});

it('requires the next approver to save a changed presenter note before signing the story again', () => {
  const bulletin = api.saveBulletin({
    title: 'نشرة اختبار', date: '2026-12-29', kind: 'MAIN', plannedSeconds: 1800, startTime: '20:00', editorId: 'producer',
    approvalSteps: [{ id: 'first', kind: 'BULLETIN_EDITOR' }, { id: 'second', kind: 'USER', userId: 'producer' }],
  });
  const story = api.saveBulletinStory({
    bulletinId: bulletin.id, slug: 'قصة', script: 'كلام المذيع', directorNotes: 'تعليمات خاصة', presenterNote: 'وقفة قصيرة',
  });
  const target = { bulletinId: bulletin.id, id: story.id };
  const signed = api.saveBulletinStory({ ...target, status: 'APPROVED' });
  expect(signed.approvals?.map(step => step.stepId)).toEqual(['first']);
  expect(() => api.saveBulletinStory({ ...target, presenterNote: 'أ'.repeat(301) })).toThrow('ملاحظة المذيع');
  const edited = api.saveBulletinStory({ ...target, status: 'APPROVED', presenterNote: '' });
  expect(edited).toMatchObject({ status: 'READY', approvals: [], script: story.script, directorNotes: story.directorNotes, presenterNote: '' });
  expect(edited.approvedById).toBeUndefined();
});

it('gives a new format a syncable identity even when the form supplies an undefined id', () => {
  const saved = api.saveBulletinFormat({
    id: undefined, name: 'نشرة الأسبوع', kind: 'MAIN', plannedSeconds: 1800,
    startTime: '20:00', stories: [{ slug: 'العناوين', type: 'HEADLINES' }], editorId: 'producer',
  });
  expect(saved.id).toMatch(/^fmt-/);
  api.saveBulletinFormat({ id: saved.id, name: 'نشرة المساء', editorId: undefined });
  const matching = api.getBulletinFormats().filter(row => row.id === saved.id);
  expect(matching).toHaveLength(1);
  expect(matching[0]).toMatchObject({ name: 'نشرة المساء', stories: saved.stories });
  expect(matching[0].editorName).toBeUndefined();
});

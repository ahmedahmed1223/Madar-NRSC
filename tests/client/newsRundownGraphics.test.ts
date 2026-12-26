import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiService } from '../../src/services/api';
import { dataStore } from '../../src/services/dataStore';
import { createProductionApi } from '../../src/services/domains/productionApi';
import { STORAGE_KEYS } from '../../src/services/domains/storeContext';
import * as dialogs from '../../src/services/dialogs';
import * as library from '../../src/services/graphicsStudioDraftsApi';
import { addNewsToRundown, pullNewsIntoBulletin } from '../../src/services/newsRundown';
import { RbacService } from '../../src/services/rbacService';
import type { Bulletin, BulletinStory } from '../../src/shared/bulletins';
import type { Episode, NewsItem, Program, User } from '../../src/types';

const user = { id: 'desk', stationId: 'A', departmentId: 'news' } as User;
const reference = { candidateId: crypto.randomUUID(), revision: 4 };
const values = [{ key: 'guest', text: 'ضيف' }];
const instance = { reference, values, id: crypto.randomUUID(), layer: 3, startMs: 50, durationMs: 700, hidden: false };
const news = { id: 'source', stationId: 'A', title: 'خبر', summary: 'نص الخبر', status: 'APPROVED', approvedById: 'prior',
  updatedAt: '1', approvedOgrafUsage: { reference, mode: 'static', values },
  ografInstances: [instance, { ...instance, id: crypto.randomUUID(), hidden: true }] } as unknown as NewsItem;
const pull = () => pullNewsIntoBulletin(news, 'desk', () => true);

beforeEach(() => {
  vi.spyOn(apiService, 'getCurrentUser').mockReturnValue(user);
  vi.spyOn(apiService, 'getNews').mockReturnValue([news]);
  vi.spyOn(apiService, 'getMedia').mockReturnValue([]);
  vi.spyOn(apiService, 'getBulletins').mockReturnValue([{ id: 'desk', status: 'PLANNING', stationId: 'A' } as Bulletin]);
  vi.spyOn(apiService, 'getBulletinStories').mockReturnValue([]);
  vi.spyOn(apiService, 'getOnAir').mockReturnValue(undefined);
  vi.spyOn(apiService, 'saveBulletinStory').mockImplementation(input => ({ ...input, id: 'story' } as BulletinStory));
  vi.spyOn(RbacService, 'hasPermission').mockImplementation((_, key) => key !== 'work.assigned_only');
  vi.spyOn(RbacService, 'canOpenScreen').mockReturnValue(true);
  vi.spyOn(RbacService, 'canUseModule').mockReturnValue(true);
  vi.spyOn(dataStore, 'workspaceEntryScope').mockReturnValue('workspace');
  vi.spyOn(dataStore, 'hasPendingWrite').mockReturnValue(false);
  vi.spyOn(dialogs, 'confirmDialog').mockResolvedValue(true);
  vi.spyOn(library, 'listApprovedGraphics').mockResolvedValue({ items: [
    { id: reference.candidateId, revision: 4, name: 'قالب', reviewedByName: 'مراجع', reviewedAt: 'today' },
  ] });
});
afterEach(() => vi.restoreAllMocks());

it('copies only approved pins, values and independent timed appearances into an unsigned bulletin draft', async () => {
  const saved = await pull();
  expect(dialogs.confirmDialog).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: 'إضافة مع الجرافيك' }));
  expect(saved).toMatchObject({ status: 'DRAFT', approvedOgraf: reference, approvedOgrafUsage: { mode: 'static', values } });
  expect(saved.approvedOgrafUsage).not.toHaveProperty('reference');
  expect(saved).not.toHaveProperty('approvedById');
  expect(saved.ografInstances?.map(({ id, ...rest }) => rest)).toEqual(news.ografInstances?.map(({ id, ...rest }) => rest));
  expect(saved.ografInstances?.[0].id).not.toBe(instance.id);
});

it('keeps episode binding and timing through production segment creation', async () => {
  const episode = { id: 'e', status: 'PLANNING', programId: 'p', rundown: [] } as unknown as Episode;
  const program = { id: 'p', stationId: 'A' } as Program;
  const production = createProductionApi({ getCurrentUser: () => user, logActivity: vi.fn() } as never);
  vi.spyOn(dataStore, 'getSnapshot').mockImplementation(key => key === STORAGE_KEYS.EPISODES ? [episode] : [program]);
  vi.spyOn(dataStore, 'get').mockReturnValue([episode]);
  vi.spyOn(dataStore, 'set').mockImplementation(() => {});
  vi.spyOn(apiService, 'getProgramById').mockReturnValue(program);
  vi.spyOn(apiService, 'getPrograms').mockReturnValue([program]);
  vi.spyOn(apiService, 'addRundownSegment').mockImplementation(production.addRundownSegment);
  vi.spyOn(dataStore, 'loadCollectionContext').mockResolvedValue([{ d: episode }] as never);
  vi.spyOn(dataStore, 'collectionContextComplete').mockReturnValue(true);
  vi.spyOn(dataStore, 'awaitWrite').mockResolvedValue({ ok: true } as never);
  vi.spyOn(dataStore, 'confirmedRow').mockReturnValue({ d: episode } as never);
  await addNewsToRundown(news, 'episodes', 'e', user, () => true);
  expect(episode.rundown?.[0]).toMatchObject({ approvedOgraf: reference, approvedOgrafUsage: news.approvedOgrafUsage,
    ografInstances: [{ reference, values, layer: 3, startMs: 50, durationMs: 700 }, { hidden: true }] });
});

it.each(['station', 'revision', 'duration', 'permission'])('warns and requires opt-in before omitting unavailable graphics (%s)', async obstacle => {
  if (obstacle === 'station') vi.mocked(apiService.getBulletins).mockReturnValue([{ id: 'desk', stationId: 'B', status: 'PLANNING' } as Bulletin]);
  if (obstacle === 'revision') vi.mocked(library.listApprovedGraphics).mockResolvedValue({ items: [] });
  if (obstacle === 'permission') vi.mocked(RbacService.hasPermission).mockImplementation((_, key) => key !== 'media.view');
  const source = obstacle === 'duration' ? { ...news, ografInstances: [{ ...instance, durationMs: 12000 }],
    videos: [{ id: 'v', kind: 'library' as const, title: 'مقطع', mediaId: 'm', seconds: 2 }] } : news;
  vi.mocked(apiService.getNews).mockReturnValue([source]);
  vi.mocked(dialogs.confirmDialog).mockResolvedValueOnce(false);
  await expect(pullNewsIntoBulletin(source, 'desk', () => true)).rejects.toThrow('أُلغيت');
  expect(apiService.saveBulletinStory).not.toHaveBeenCalled();
  expect(dialogs.confirmDialog).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: 'إضافة دون جرافيك' }));
  const saved = await pullNewsIntoBulletin(source, 'desk', () => true);
  expect(saved).not.toHaveProperty('approvedOgraf');
  expect(saved).not.toHaveProperty('ografInstances');
  if (obstacle !== 'revision') expect(library.listApprovedGraphics).not.toHaveBeenCalled();
});

it.each(['source', 'workspace', 'station', 'user', 'department', 'closed', 'duplicate', 'permission'])(
  'aborts when context changes in the confirmation dialog (%s)', async change => {
  let active = true;
  vi.mocked(dialogs.confirmDialog).mockImplementation(async () => {
    if (change === 'source') vi.mocked(apiService.getNews).mockReturnValue([{ ...news, updatedAt: '2' }]);
    if (change === 'workspace') vi.mocked(dataStore.workspaceEntryScope).mockReturnValue('other');
    if (change === 'station') vi.mocked(apiService.getCurrentUser).mockReturnValue({ ...user, stationId: 'B' });
    if (change === 'department') vi.mocked(apiService.getCurrentUser).mockReturnValue({ ...user, departmentId: 'other' });
    if (change === 'user') vi.mocked(apiService.getCurrentUser).mockReturnValue({ ...user, id: 'another' });
    if (change === 'closed') active = false;
    if (change === 'duplicate') vi.mocked(apiService.getBulletinStories).mockReturnValue([{ newsId: news.id } as BulletinStory]);
    if (change === 'permission') vi.mocked(RbacService.hasPermission).mockImplementation((_, key) => key !== 'media.view');
    return true;
  });
  await expect(pullNewsIntoBulletin(news, 'desk', () => active)).rejects.toThrow('تغيّر');
  expect(apiService.saveBulletinStory).not.toHaveBeenCalled();
});

it('never saves an eligible transfer cancelled in the dialog', async () => {
  vi.mocked(dialogs.confirmDialog).mockResolvedValue(false);
  await expect(pull()).rejects.toThrow('أُلغيت');
  expect(dialogs.confirmDialog).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: 'إضافة مع الجرافيك' }));
  expect(apiService.saveBulletinStory).not.toHaveBeenCalled();
});

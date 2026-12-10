import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { DEFAULT_ROLE_DEFINITIONS } from '../../src/shared/rbac';

const headers = { 'X-NRCS-Client': 'web' };
const episodeId = 'episode-research-fixture';
const episodeTitle = 'بحث حلقة عن النقل اليومي';
const localId = 'episode-research-local';
const localTitle = 'الرصد الميداني للطريق الرئيسي';
const hiddenTitle = 'مصدر من محطة أخرى';
const wireId = 'wire-manual-episode-research';
const agencyTitle = 'إفادة مرصد الطرق';
const endpoint = '/api/v1/episodes/' + episodeId + '/research';

test('programme research shows only authorised linked evidence and separate source dates', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  let producer: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const snapshot = async () => (await (await admin.page.request.get('/api/v1/data')).json()).collections;
    const collections = await snapshot();
    const { user: actor } = await (await admin.page.request.get('/api/v1/auth/me')).json();
    const producerRow = collections.users.find((row: { d: { email: string } }) => row.d.email === 'producer@akhbar.tv');
    const settings = collections.settings[0];
    const episode = collections.episodes[0].d;
    const now = new Date().toISOString();
    const roleId = 'episode-research-reader';
    const apply = async (ops: object[]) => {
      const response = await admin.page.request.post('/api/v1/data/sync', { headers, data: { ops } });
      expect(response.ok()).toBe(true);
      for (const outcome of (await response.json()).results) expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true });
    };
    await apply([{ c: 'settings', id: settings.id, baseV: settings.v, op: 'upsert', d: {
      ...settings.d, stations: [{ id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] }],
    } }]);
    await apply([
      { c: 'roles', id: roleId, op: 'upsert', d: {
        ...DEFAULT_ROLE_DEFINITIONS[0], id: roleId, roleCode: 'EPISODE_RESEARCH_READER', isSystemRole: false,
        screens: ['episodes', 'programs', 'news', 'wires'], permissions: ['episodes.view', 'programs.view', 'news.view'],
      } },
      { c: 'users', id: producerRow.id, op: 'upsert', baseV: producerRow.v, d: {
        ...producerRow.d, stationId: 'gaza', departmentId: 'production', customRoleId: roleId,
      } },
    ]);
    await apply([{ c: 'wires', id: wireId, op: 'upsert', d: {
      id: wireId, sourceId: 'manual', sourceName: 'مرصد محلي', manual: true, title: agencyTitle,
      summary: 'توثيق اصطناعي لرحلة الاختبار.', publishedAt: '2026-12-08T07:30:00.000Z',
      fetchedAt: '2026-12-08T08:00:00.000Z', categories: [], createdById: actor.id, createdByName: actor.fullName,
    } }]);
    await apply([
      ...[{
        id: localId, title: localTitle, stationId: 'gaza', wireId, sourceId: 'manual',
        eventDate: '2026-12-07', publishDate: '2026-12-09T09:00:00.000Z',
      }, { id: 'episode-research-hidden', title: hiddenTitle, stationId: 'beirut' }].map(item => ({
        c: 'news', id: item.id, op: 'upsert', d: { ...item, slug: item.id, status: 'DRAFT',
          summary: '', content: 'خبر اختبار داخلي.', workflowLogs: [], priority: 'NORMAL',
          authorId: actor.id, createdAt: now, updatedAt: now, },
      })),
      { c: 'episodes', id: episodeId, op: 'upsert', d: {
        ...episode, id: episodeId, stationId: 'gaza', producerId: producerRow.id, status: 'PLANNING', title: episodeTitle,
        broadcastDate: '2026-12-10', episodeNumber: 91,
        brief: { idea: 'تغطية أثر الطرق على السكان', angle: 'تتبّع أثر التغييرات على التنقل اليومي.' },
        topics: [{ id: 'episode-research-topic', title: 'المواصلات', newsIds: [localId] }],
        linkedNewsIds: [localId, 'episode-research-hidden'], questions: [], rundown: [], guests: [],
      } },
      { c: 'episodes', id: 'episode-research-previous', op: 'upsert', d: {
        ...episode, id: 'episode-research-previous', stationId: 'gaza', producerId: producerRow.id, status: 'PLANNING',
        title: 'المواصلات في حلقة سابقة', broadcastDate: '2026-12-04', episodeNumber: 90,
        topics: [], linkedNewsIds: [], questions: [], rundown: [], guests: [],
      } },
    ]);

    producer = await signIn(browser, 'producer@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const { page } = producer;
    const external: string[] = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/v1/ai/copilot') external.push(request.url());
    });
    await page.goto('/programmes-preparation');
    await page.getByRole('navigation', { name: 'أجزاء مساحة الإعداد' }).getByRole('button', { name: 'قائمة العمل' }).click();
    await page.getByRole('searchbox', { name: 'ابحث في الحلقات' }).fill(episodeTitle);
    await page.getByRole('button', { name: new RegExp(episodeTitle) }).click();
    const research = page.getByRole('region', { name: 'ملف بحث الحلقة' });
    await research.getByRole('button', { name: 'راجع المصادر المرتبطة' }).click();
    await expect(research.getByRole('link', { name: localTitle })).toHaveAttribute('href', '/news/' + localId);
    await expect(research.getByRole('link', { name: agencyTitle })).toHaveAttribute('href', '/wires/' + wireId);
    await expect(research.getByRole('link', { name: 'المواصلات في حلقة سابقة' })).toHaveAttribute('href', '/episodes/episode-research-previous');
    for (const value of ['تاريخ الحدث', 'تاريخ نشر الخبر', 'تاريخ رصد المصدر', 'المواصلات']) {
      await expect(research.getByText(value, { exact: true })).toBeVisible();
    }
    await expect(research.getByText(hiddenTitle, { exact: false })).toHaveCount(0);
    expect(external).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    const role = (await snapshot()).roles.find((row: { id: string }) => row.id === roleId);
    await apply([{ c: 'roles', id: role.id, baseV: role.v, op: 'upsert',
      d: { ...role.d, permissions: role.d.permissions.filter((permission: string) => permission !== 'news.view') } }]);
    await page.reload();
    await research.getByRole('button', { name: 'راجع المصادر المرتبطة' }).click();
    await expect(research.getByText('تتطلب قراءة الأخبار المرتبطة صلاحية عرض الأخبار.')).toBeVisible();
    await expect(research.getByRole('link', { name: localTitle })).toHaveCount(0);
    const after = await page.request.get(endpoint);
    expect(after.ok()).toBe(true);
    expect((await after.json()).data.articles).toEqual([]);
    expect(producer.errors).toEqual([]);
  } finally {
    if (producer) await producer.close();
    await admin.close();
  }
});

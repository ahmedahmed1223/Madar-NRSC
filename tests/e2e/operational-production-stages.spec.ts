import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

async function stages(page: Page, category = '') {
  const query = new URLSearchParams({ days: '30', category, department: '' });
  const response = await page.request.get('/api/v1/data/operational-summary?' + query);
  expect(response.ok()).toBe(true);
  return (await response.json()).data.productionStages as {
    tracks: { track: string; total: number; stages: { stage: string; count: number }[] }[];
  };
}

test('current role sees scoped production stages separately on 390 and 1440', async ({ browser }, testInfo) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const title = 'مراحل خطوات التكليفات حسب المسار';
  const headers = { 'X-NRCS-Client': 'web' };
  let adminClosed = false;
  try {
    const getCollections = await admin.page.request.get('/api/v1/data');
    const actor = (await getCollections.json()).collections.users.find((row: { id: string }) => row.id === 'usr-3');
    const fixtures = [
      { id: 'c02-browser-news', kind: 'NEWS', type: 'gather' },
      { id: 'c02-browser-program', kind: 'PROGRAM', type: 'edit' },
    ];
    const created = await admin.page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'users', id: actor.id, op: 'upsert', baseV: actor.v, d: { ...actor.d, workflowRoles: { news: 'PREPARER' } } },
      ...fixtures.map(({ id, kind, type }) => ({ c: 'productionCards', id, op: 'upsert', d: {
        id, kind, title: 'اختبار خطوات الإنتاج', status: 'OPEN', priority: 'NORMAL', ownerId: 'usr-1',
        steps: [{ id: 'step-1', type, status: 'TODO', complexity: 1, stationId: actor.d.stationId || 'gaza' }],
      } })),
    ] } });
    const operations = (await created.json()).results;
    expect(operations).toMatchObject([{ ok: true }, { ok: true }, { ok: true }]);
    const adminData = await stages(admin.page);
    expect(adminData.tracks.some(track => track.track === 'programmes')).toBe(true);
    await admin.page.goto('/reports');
    const widePanel = admin.page.getByRole('region', { name: title, exact: true });
    await expect(widePanel.getByRole('figure', { name: /البرامج/ })).toBeVisible();
    await widePanel.screenshot({ path: testInfo.outputPath('production-stages-rtl-1440.png') });
    await admin.page.context().close();
    adminClosed = true;

    const user = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    try {
      const visible = await stages(user.page);
      const news = visible.tracks.find(track => track.track === 'news');
      expect(news?.total).toBeGreaterThanOrEqual(1);
      expect(visible.tracks.some(track => track.track === 'programmes')).toBe(false);
      await user.page.goto('/reports');
      const panel = user.page.getByRole('region', { name: title, exact: true });
      const newsChart = panel.getByRole('figure', { name: /^الأخبار/ });
      const displayedTotal = newsChart.locator('figcaption span');
      await expect(newsChart).toBeVisible();
      await expect(displayedTotal).toHaveText(new Intl.NumberFormat('ar').format(news!.total) + ' خطوة');
      await expect(panel.getByRole('figure', { name: /البرامج/ })).toHaveCount(0);
      await expect(panel.getByText('لم تبدأ', { exact: true })).toBeVisible();
      expect(await user.page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await panel.screenshot({ path: testInfo.outputPath('production-stages-rtl-390.png') });
      const filter = user.page.getByRole('combobox', { name: 'تصنيف تقرير العمل' });
      const filterStage = await stages(user.page, 'step:gather');
      const filtered = filterStage.tracks.find(track => track.track === 'news');
      expect(filtered?.total).toBeGreaterThanOrEqual(1);
      await filter.selectOption('step:gather');
      await expect(displayedTotal).toHaveText(new Intl.NumberFormat('ar').format(filtered!.total) + ' خطوة');
    } finally { await user.page.context().close(); }
  } finally { if (!adminClosed) await admin.page.context().close(); }
});

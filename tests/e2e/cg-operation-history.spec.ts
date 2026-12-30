import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { signIn } from './helpers';

test('graphics history is read-only, responsive, and does not merge stations', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const { page } = account;
    const methods: string[] = [];
    const station = (id: string, name: string) => ({ id, name, configured: true, allowAir: false, modules: ['urgent'], canReadHistory: true });
    const entry = { id: 'fixture-1', stationId: 'gaza', actorName: 'مشغّل الاختبار', at: '2026-12-08T12:00:00.000Z',
      actorStationName:'بيروت', actorDepartmentName:'تحرير الأخبار',
      category: 'send', entity: '/urgent/manual', action: 'show', outcome: 'accepted', targetId: 'fixture-graphic' };
    await page.route(/\/api\/v1\/cg(?:\/|$)/, route => {
      const url = new URL(route.request().url());
      methods.push(route.request().method());
      if (url.pathname === '/api/v1/cg') return route.fulfill({ json: {
        canConfigure: true, canEdit: true, canAir: false, stations: [station('gaza', 'غزة'), station('beirut', 'بيروت')],
      } });
      if (url.pathname.endsWith('/history')) return route.fulfill({ json: {
        items: url.pathname.includes('/gaza/') && url.searchParams.get('category') !== 'preview' ? [entry] : [],
        hasMore: false, canExport: url.pathname.includes('/gaza/'),
      } });
      return route.fulfill({ json: { items: [], fields: [], total: 0 } });
    });
    await page.goto('/breaking');
    const tabs = page.getByRole('tablist', { name: 'أقسام غرفة الأخبار' });
    const history = tabs.getByRole('tab', { name: 'سجل الجرافيك' });
    await tabs.getByRole('tab', { selected: true }).press('End');
    await expect(history).toBeFocused();
    await expect(history).toHaveAttribute('aria-selected', 'true');
    await expect(tabs.getByRole('tab', { selected: true })).toHaveCount(1);
    const panel = page.getByRole('region', { name: /سجل الجرافيك/ });
    await expect(panel.getByText('قبله الجسر', { exact: true })).toBeVisible();
    await expect(panel.getByText('مشغّل الاختبار')).toBeVisible();
    await expect(panel.getByText('وجهة البث · غزة')).toBeVisible();
    await expect(panel.getByText('التبعية وقت الأمر · بيروت · تحرير الأخبار')).toBeVisible();
    const exportPage = panel.getByRole('button', { name:'تصدير الصفحة بالتوقيتين' });
    const [download] = await Promise.all([page.waitForEvent('download'), exportPage.click()]);
    const contents = await readFile(await download.path(),'utf8');
    expect(contents).toContain('gaza');
    expect(contents).toContain('بيروت');
    expect(contents).toContain('تحرير الأخبار');
    await expect(panel.getByText('قبول الأمر في الجسر لا يؤكد ظهوره على البث.')).toBeVisible();
    await expect(panel).toHaveAttribute('dir', 'rtl');
    for (const width of [320, 768, 1440]) {
      await page.setViewportSize({ width, height: 840 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect(panel.getByText('مشغّل الاختبار')).toBeVisible();
      await expect(history).toBeVisible();
    }
    await panel.getByLabel('نوع الإجراء').selectOption('preview');
    await expect(panel.getByText('لا توجد عمليات مسجّلة', { exact: false })).toBeVisible();
    await panel.getByLabel('نوع الإجراء').selectOption('');
    await expect(panel.getByText('مشغّل الاختبار')).toBeVisible();
    await page.getByRole('combobox', { name: 'المحطة', exact: true }).selectOption('beirut');
    await expect(panel.getByRole('heading', { name: /بيروت/ })).toBeVisible();
    await expect(panel.getByText('مشغّل الاختبار')).toHaveCount(0);
    await expect(exportPage).toHaveCount(0);
    await expect(panel.getByText('لا توجد عمليات مسجّلة', { exact: false })).toBeVisible();
    expect(methods.every(method => method === 'GET')).toBe(true);
    expect(account.errors).toEqual([]);
  } finally {
    await account.close();
  }
});

test('an operator with no matching station must choose a destination before opening any CG connection', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 768, height: 900 }, serviceWorkers: 'block' });
  const { page } = account;
  try {
    const requests: string[] = [];
    const station = (id: string, name: string) => ({ id, name, configured: true, allowAir: true, modules: ['urgent'] });
    await page.route(/\/api\/v1\/cg(?:\/|$)/, route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/v1/cg') return route.fulfill({ json: {
        canConfigure: false, canEdit: true, canAir: true,
        stations: [station('fixture-one', 'المحطة الأولى'), station('fixture-two', 'المحطة الثانية')],
      } });
      requests.push(route.request().method() + ' ' + path);
      return route.fulfill({ json:{ items:[], fields:[], total:0 } });
    });
    await page.goto('/breaking');
    const selection = page.getByRole('combobox', { name:'اختر محطة البث' });
    await expect(selection).toHaveValue('');
    expect(requests).toEqual([]);
    await selection.selectOption('fixture-two');
    await expect(page.getByRole('combobox', { name:'المحطة', exact:true })).toHaveValue('fixture-two');
    await expect.poll(() => requests.length).toBeGreaterThan(0);
    expect(requests.every(path => path.startsWith('GET /api/v1/cg/fixture-two/'))).toBe(true);
    expect(account.errors).toEqual([]);
  } finally {
    await account.close();
  }
});

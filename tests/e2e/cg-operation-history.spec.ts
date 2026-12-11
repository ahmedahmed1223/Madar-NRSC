import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('graphics history is read-only, responsive, and does not merge stations', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const { page } = account;
    const methods: string[] = [];
    const station = (id: string, name: string) => ({ id, name, configured: true, allowAir: false, modules: ['urgent'], canReadHistory: true });
    const entry = { id: 'fixture-1', stationId: 'gaza', actorName: 'مشغّل الاختبار', at: '2026-12-08T12:00:00.000Z',
      category: 'send', entity: '/urgent/manual', action: 'show', outcome: 'accepted', targetId: 'fixture-graphic' };
    await page.route(/\/api\/v1\/cg(?:\/|$)/, route => {
      const url = new URL(route.request().url());
      methods.push(route.request().method());
      if (url.pathname === '/api/v1/cg') return route.fulfill({ json: {
        canConfigure: true, canEdit: true, canAir: false, stations: [station('gaza', 'غزة'), station('beirut', 'بيروت')],
      } });
      if (url.pathname.endsWith('/history')) return route.fulfill({ json: {
        items: url.pathname.includes('/gaza/') && url.searchParams.get('category') !== 'preview' ? [entry] : [],
        hasMore: false,
      } });
      return route.fulfill({ json: { items: [], fields: [], total: 0 } });
    });
    await page.goto('/breaking');
    await page.getByRole('tablist', { name: 'أقسام غرفة الأخبار' }).getByRole('tab', { name: 'سجل الجرافيك' }).click();
    const panel = page.getByRole('region', { name: /سجل الجرافيك/ });
    await expect(panel.getByText('قبله الجسر', { exact: true })).toBeVisible();
    await expect(panel.getByText('مشغّل الاختبار')).toBeVisible();
    await expect(panel.getByText('قبول الأمر في الجسر لا يؤكد ظهوره على البث.')).toBeVisible();
    await expect(panel).toHaveAttribute('dir', 'rtl');
    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: 840 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect(panel.getByText('مشغّل الاختبار')).toBeVisible();
    }
    await panel.getByLabel('نوع الإجراء').selectOption('preview');
    await expect(panel.getByText('لا توجد عمليات مسجّلة', { exact: false })).toBeVisible();
    await panel.getByLabel('نوع الإجراء').selectOption('');
    await expect(panel.getByText('مشغّل الاختبار')).toBeVisible();
    await page.getByRole('combobox', { name: 'المحطة', exact: true }).selectOption('beirut');
    await expect(panel.getByRole('heading', { name: /بيروت/ })).toBeVisible();
    await expect(panel.getByText('مشغّل الاختبار')).toHaveCount(0);
    await expect(panel.getByText('لا توجد عمليات مسجّلة', { exact: false })).toBeVisible();
    expect(methods.every(method => method === 'GET')).toBe(true);
    expect(account.errors).toEqual([]);
  } finally {
    await account.close();
  }
});

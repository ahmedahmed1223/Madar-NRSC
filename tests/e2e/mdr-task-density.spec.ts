import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

for (const style of ['modern', 'midone'] as const) {
  test(`${style}: task list compact header exposes the list without losing saved views or KPI counts`, async ({ browser }, testInfo) => {
    const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
      serviceWorkers: 'block',
      beforeNavigate: async page => { await page.addInitScript(next => localStorage.setItem('nrcs-ui-style', next), style); },
    });
    try {
      const { user } = await (await page.request.get('/api/v1/auth/me')).json();
      const id = `task-density-${style}`;
      const response = await page.request.post('/api/v1/data/sync', {
        headers: { 'X-NRCS-Client': 'web' },
        data: { ops: [{ c: 'tasks', op: 'upsert', id,
          d: { id, title: 'مهمة اختبار كثافة العرض', creatorId: user.id, assigneeId: user.id, status: 'TODO', priority: 'NORMAL' } }] },
      });
      expect((await response.json()).results[0].ok).toBe(true);
      await page.goto('/tasks');
      await page.getByRole('button', { name: 'قائمة', exact: true }).click();
      await expect(page.locator(`[data-task-id="${id}"]`)).toBeVisible();
      const filters = page.locator('.midone-task-filter');
      const kpis = page.getByRole('term').filter({ hasText: 'النتائج المطابقة' });
      await expect(kpis).toBeVisible();
      for (const width of [1366, 1440, 768, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(filters.getByRole('button', { name: 'نسخ رابط العرض الحالي' })).toBeVisible();
        await expect(filters.getByRole('group', { name: 'العروض المحفوظة للمهام' })).toBeVisible();
        await expect(page.locator('[aria-label="مؤشرات المهام"] > div')).toHaveCount(5);
        const sort = filters.getByRole('combobox', { name: 'ترتيب المهام' });
        expect(await sort.evaluate(node => parseFloat(getComputedStyle(node).paddingInlineStart))).toBeGreaterThanOrEqual(34);
        const toolbar = (await filters.boundingBox())!;
        const list = (await page.locator('[data-task-id]').first().boundingBox())!;
        const topbar = (await page.locator('#app-main').boundingBox())!;
        console.log(JSON.stringify({ style, width, toolbarHeight: toolbar.height, firstRowFromWorkspace: list.y - topbar.y, firstRowY: list.y, metricsHeight: (await page.locator('[aria-label="مؤشرات المهام"]').boundingBox())?.height }));
        await page.screenshot({ path: testInfo.outputPath(`${style}-tasks-${width}.png`) });
        // Mobile contains two metric rows, not a wall of cards before the actual list.
        if (width <= 390) {
          const metrics = (await page.locator('[aria-label="مؤشرات المهام"]').boundingBox())!;
          expect(metrics.height).toBeLessThan(155);
          expect(list.y - topbar.y).toBeLessThan(820);
        } else if (width >= 1366) {
          expect(toolbar.height).toBeLessThan(150);
          expect(list.y - topbar.y).toBeLessThan(650);
        }
        expect(await page.locator('#app-main').evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(2);
      }
      const toggle = filters.getByRole('button', { name: /^الفلاتر/ });
      await toggle.click();
      await expect(filters.getByRole('combobox', { name: 'الحالة', exact: true })).toBeVisible();
      await filters.getByRole('button', { name: 'عرض النتائج', exact: true }).click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    } finally { await close(); }
  });
}

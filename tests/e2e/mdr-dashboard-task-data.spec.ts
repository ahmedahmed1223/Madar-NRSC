import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('MDR-034 shows only meaningful newsroom charts, including a historical-only collection', async ({ browser }, info) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
    serviceWorkers: 'block',
    beforeNavigate: async p => { await p.addInitScript(() => localStorage.setItem('nrcs-ui-style', 'midone')); },
  });
  try {
    let empty = false;
    await page.route('**/api/v1/data', async route => {
      const response = await route.fetch();
      const data = await response.json();
      data.collections.news = empty ? [] : data.collections.news.map((row: any) => ({
        ...row, d: { ...row.d, createdAt: '2018-04-12T12:00:00Z', publishDate: '2018-04-13T12:00:00Z' },
      }));
      await route.fulfill({ response, json: data });
    });
    await page.reload();
    const context = page.locator('.midone-dashboard-work-context');
    await expect(context.locator('figure[data-analytic-chart="distribution"]')).toBeVisible();
    await expect(context.locator('figure[data-analytic-chart="trend"]')).toHaveCount(0);
    await expect(page.locator('.midone-dashboard-metric-grid [aria-label*="الأخبار المضافة حسب اليوم"]')).toHaveCount(0);
    empty = true;
    await page.reload();
    await expect(context).toBeVisible();
    await expect(context.locator('figure[data-analytic-chart]')).toHaveCount(0);
    await context.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('empty-news.png') });
  } finally { await close(); }
});

test('MDR-036 populated task list keeps rows and actions within the laptop and mobile workspace', async ({ browser }, info) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
    serviceWorkers: 'block', viewport: { width: 1366, height: 768 },
    beforeNavigate: async p => { await p.addInitScript(() => localStorage.setItem('nrcs-ui-style', 'midone')); },
  });
  try {
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const ops = Array.from({ length: 14 }, (_, i) => {
      const id = 'tasks-filled-' + i;
      return { c: 'tasks', op: 'upsert', id, d: { id, title: 'متابعة تغطية ميدانية ' + (i + 1),
        creatorId: user.id, assigneeId: user.id, status: 'TODO', priority: 'NORMAL' } };
    });
    const response = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops } });
    expect((await response.json()).results.filter((r: {ok: boolean}) => r.ok)).toHaveLength(14);
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'قائمة', exact: true }).click();
    const rows = page.locator('[data-task-id]');
    await expect(rows.nth(7)).toBeVisible();
    for (const width of [1366, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 768 });
      await page.locator('#app-main').evaluate(el => el.scrollTo({ top: 0, behavior: 'instant' }));
      await page.screenshot({ path: info.outputPath('filled-' + width + '.png') });
      const metrics = await rows.evaluateAll(nodes => ({
        visible: nodes.filter(node => node.getBoundingClientRect().bottom <= window.innerHeight).length,
        first: nodes[0].getBoundingClientRect().top,
        overflow: Math.max(...nodes.map(node => node.scrollWidth - node.clientWidth)),
      }));
      console.log('MDR-036', width, metrics);
      expect.soft(metrics.overflow).toBeLessThanOrEqual(2);
      if (width === 1366) {
        expect.soft(metrics.visible).toBeGreaterThanOrEqual(3);
        const status = rows.first().getByRole('combobox', { name: /^حالة المهمة/ });
        expect.soft(await status.evaluate(el => el.clientWidth)).toBeGreaterThanOrEqual(112);
      }
      if (width <= 390) {
        const title = rows.first().locator('button:has(bdi)').first();
        expect.soft((await title.boundingBox())!.y).toBeLessThan(700);
        await title.click({ trial: true });
      }
    }
  } finally { await close(); }
});

import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`related production keeps the editor and canonical task intact at ${viewport.width}`, async ({ browser }) => {
    const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport, serviceWorkers: 'block' });
    try {
      const { collections } = await (await page.request.get('/api/v1/data')).json();
      const { user } = await (await page.request.get('/api/v1/auth/me')).json();
      const news = collections.news.find((row: { d: { status: string } }) => row.d.status === 'DRAFT') ?? collections.news[0];
      expect(news.id).toBeTruthy();
      const taskId = 'qa-related-journey-' + viewport.width;
      const title = 'تكليف اختبار العلاقة ' + viewport.width;
      const response = await page.request.post('/api/v1/data/sync', {
        headers: { 'X-NRCS-Client': 'web' }, data: { ops: [{ c: 'tasks', op: 'upsert', id: taskId, d: {
          id: taskId, title, creatorId: user.id, assigneeId: user.id, status: 'TODO', priority: 'NORMAL',
          relatedEntityType: 'NEWS', relatedEntityId: news.id, relatedEntityTitle: news.d.title,
        } }] },
      });
      expect((await response.json()).results).toEqual([expect.objectContaining({ ok: true })]);
      const path = '/api/v1/work-focus/records/news/' + news.id + '/production';
      await page.goto('/news/' + news.id);
      const toggle = page.getByRole('button', { name: 'العناصر المرتبطة', exact: true });
      await expect(toggle).toBeVisible();
      const chevron = toggle.locator('.madar-linked-disclosure');
      await expect(chevron).toHaveCount(1);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await expect.poll(async () => parseFloat(await chevron.evaluate(el => getComputedStyle(el).transitionDuration))).toBeLessThan(0.001);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      const [result] = await Promise.all([page.waitForResponse(r => new URL(r.url()).pathname === path), toggle.click()]);
      expect(result.ok()).toBe(true);
      const panel = page.getByRole('region', { name: 'العناصر الإنتاجية المرتبطة' });
      const link = panel.getByRole('link', { name: title + ' (يفتح في تبويب جديد)' });
      await expect(link).toHaveCount(1);
      await expect(link).toHaveAttribute('href', '/tasks/' + taskId);
      await expect(link).toHaveAttribute('target', '_blank');
      await expect(page).toHaveURL(url => url.pathname === '/news/' + news.id);
      const linkedTask = panel.getByRole('listitem').filter({ has: page.getByRole('link', { name: title + ' (يفتح في تبويب جديد)' }) });
      await expect(linkedTask).toHaveCount(1);
      await expect(linkedTask.getByText('مطلوبة', { exact: true })).toBeVisible();
      const rect = await panel.boundingBox();
      expect(rect && rect.x >= 0 && rect.x + rect.width <= viewport.width + 1).toBeTruthy();
      await panel.scrollIntoViewIfNeeded();
      await page.screenshot({path:test.info().outputPath('production-relations-'+viewport.width+'.png'),animations:'disabled',fullPage:true});
      await toggle.click();
      await expect(link).toHaveCount(0);
      const stored = (await (await page.request.get('/api/v1/data')).json()).collections.tasks.filter((row: { id: string }) => row.id === taskId);
      expect(stored).toHaveLength(1);
      expect(stored[0].d.status).toBe('TODO');
    } finally { await close(); }
  });
}

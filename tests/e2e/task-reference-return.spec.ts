import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('W09 Back restores the filtered task page and row offset after opening a related episode', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 1440, height: 844 }, serviceWorkers: 'block',
  });
  const query = 'تمرين العودة للسياق';
  const anchorId = 'task-reference-return-30';
  try {
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const result = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' }, data: { ops: Array.from({ length: 40 }, (_, index) => {
        const suffix = String(index).padStart(2, '0');
        const id = 'task-reference-return-' + suffix;
        return { c: 'tasks', op: 'upsert', id, d: { id, title: `${query} ${suffix}`, creatorId: user.id,
          assigneeId: user.id, status: 'TODO', priority: 'NORMAL',
          ...(id === anchorId && { relatedEntityType: 'EPISODE', relatedEntityId: 'ep-101' }) } };
      }) },
    });
    expect((await result.json()).results).toEqual(Array.from({ length: 40 }, () => expect.objectContaining({ ok: true })));
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'قائمة', exact: true }).click();
    const search = page.getByRole('searchbox', { name: 'بحث في المهام' });
    await search.fill(query);
    await page.getByRole('combobox', { name: 'ترتيب المهام' }).selectOption('TITLE');
    const pager = page.getByRole('navigation', { name: 'صفحات نتائج المهام' });
    const secondPage = pager.getByLabel('صفحة 2 من 2');
    await pager.getByRole('button', { name: 'التالي' }).click();
    await expect(secondPage).toBeVisible();

    const row = page.locator(`[data-task-id="${anchorId}"]`);
    const source = row.locator('button[title^="فتح "]');
    const rowOffset = () => row.evaluate(element =>
      element.getBoundingClientRect().top - element.closest('.app-scroll')!.getBoundingClientRect().top);
    await row.evaluate(element => {
      const scroller = element.closest('.app-scroll')!;
      scroller.scrollTop += element.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 240;
    });
    await expect(source).toBeInViewport();
    const before = await rowOffset();
    await source.click();
    await expect(page).toHaveURL(/\/episodes\/ep-101$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/tasks$/);
    await expect(search).toHaveValue(query);
    await expect(secondPage).toBeVisible();
    await expect.poll(async () => Math.abs((await rowOffset()) - before)).toBeLessThanOrEqual(4);
  } finally { await close(); }
});

import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('opt-in task details leave desktop filters active and fall back to a modal on a narrow screen', async ({ browser }) => {
  const { page, errors } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1440, height: 900 } });
  const first = { id: 'split-task-first', title: 'معاينة تجريبية للوردية الأولى' };
  const second = { id: 'split-task-second', title: 'معاينة تجريبية للوردية الثانية' };
  try {
    const response = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [first, second].map(task => ({ c: 'tasks', id: task.id, op: 'upsert', d: {
        ...task, assigneeId: 'usr-1', status: 'TODO', priority: 'NORMAL',
      } })) },
    });
    const result = await response.json();
    expect(result.results.every((item: { ok: boolean }) => item.ok)).toBe(true);
    const saved = (await (await page.request.get('/api/v1/data')).json()).collections.tasks;
    const createdAt = (id: string) => saved.find((row: { id: string }) => row.id === id).d.createdAt;

    await page.goto('/tasks');
    await page.getByRole('button', { name: 'قائمة', exact: true }).click();
    const search = page.getByRole('searchbox', { name: 'بحث في المهام' });
    await search.fill('معاينة تجريبية');
    const toggle = page.getByRole('button', { name: 'عرض التفاصيل بجانب القائمة' });
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.click();
    const row = (title: string) => page.getByRole('region', { name: 'قائمة المهام' }).getByRole('button', { name: title, exact: true });
    const open = (title: string) => page.getByRole('region', { name: title, exact: true });

    await row(first.title).click();
    const pane = open(first.title);
    await expect(pane).toBeVisible();
    await expect(pane.getByText('تاريخ الإنشاء').locator('time')).toHaveAttribute('datetime', createdAt(first.id));
    await expect(pane.getByRole('heading', { name: first.title })).toBeFocused();
    await expect(page.getByRole('dialog', { name: first.title })).toHaveCount(0);
    await page.getByRole('button', { name: 'الفلاتر', exact: true }).click();
    await page.locator('#tasks-priority-filter').selectOption('NORMAL');
    await page.getByRole('button', { name: 'عرض النتائج' }).click();
    await expect(pane).toBeVisible();
    await expect(search).toHaveValue('معاينة تجريبية');

    await row(second.title).click();
    await expect(open(second.title)).toBeVisible();
    await expect(pane).toHaveCount(0);
    await open(second.title).getByRole('button', { name: 'بدء التنفيذ الآن' }).click();
    await expect.poll(async () => {
      const data = await (await page.request.get('/api/v1/data')).json();
      return data.collections.tasks.find((item: { id: string }) => item.id === second.id)?.d.status;
    }).toBe('IN_PROGRESS');
    await expect(open(second.title)).toBeVisible();

    await page.setViewportSize({ width: 1280, height: 844 });
    await expect(open(second.title)).toBeVisible();
    const [panelBounds, rowBounds] = await Promise.all([open(second.title).boundingBox(), row(second.title).boundingBox()]);
    expect(panelBounds!.x + panelBounds!.width).toBeLessThanOrEqual(rowBounds!.x);

    await page.setViewportSize({ width: 390, height: 844 });
    const modal = page.getByRole('dialog', { name: second.title });
    await expect(modal).toBeVisible();
    await expect(modal.getByText('تاريخ الإنشاء').locator('time')).toHaveAttribute('datetime', createdAt(second.id));
    await expect(toggle).toHaveCount(0);
    await modal.focus();
    await page.keyboard.press('Shift+Tab');
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[aria-modal="true"]')))).toBe(true);
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[aria-modal="true"]')))).toBe(true);

    await page.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);
    await expect(search).toHaveValue('معاينة تجريبية');
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await row(first.title).click();
    await expect(open(first.title)).toBeVisible();
    await open(first.title).getByRole('button', { name: 'إغلاق تفاصيل المهمة' }).click();
    await expect(row(first.title)).toBeFocused();
    await row(first.title).click();

    // A refresh of the authorized collection removes the selection without a cached title.
    const syncData = await (await page.request.get('/api/v1/data')).json();
    const stored = syncData.collections.tasks.find((item: { id: string }) => item.id === first.id);
    const removed = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'tasks', id: first.id, op: 'delete', baseV: stored.v }] } });
    expect((await removed.json()).results[0].ok).toBe(true);
    await expect(open(first.title)).toHaveCount(0);
    await expect(row(first.title)).toHaveCount(0);
    await expect(search).toHaveValue('معاينة تجريبية');
    expect(errors).toEqual([]);
  } finally {
    await page.context().close();
  }
});

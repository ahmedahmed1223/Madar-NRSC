import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('tasks preserve exact dates and order across list and board, including normal legacy priority', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const fixtures = [
      { id: 'task-filter-early', title: 'مهام الفلاتر ب', dueDate: '2036-06-16T14:00:00Z', priority: 'MEDIUM' },
      { id: 'task-filter-late', title: 'مهام الفلاتر أ', dueDate: '2036-06-18T14:00:00Z', priority: 'NORMAL' },
      { id: 'task-filter-outside', title: 'مهام الفلاتر ج', dueDate: '2025-06-16T14:00:00Z', priority: 'MEDIUM' },
    ];
    const response = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: fixtures.map(task => ({ c: 'tasks', op: 'upsert', id: task.id,
        d: { ...task, creatorId: user.id, assigneeId: user.id, status: 'TODO' } })) },
    });
    expect((await response.json()).results.map((row: { ok: boolean }) => row.ok)).toEqual([true, true, true]);
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'قائمة', exact: true }).click();
    const search = page.getByRole('searchbox', { name: 'بحث في المهام', exact: true });
    await search.fill('مهام الفلاتر');
    await page.getByRole('button', { name: /^الفلاتر/ }).click();
    await page.getByRole('combobox', { name: 'الأولوية', exact: true }).selectOption('NORMAL');
    await page.getByRole('combobox', { name: 'موعد التسليم', exact: true }).selectOption('CUSTOM');
    await page.getByLabel('من تاريخ', { exact: true }).fill('2036-06-16');
    await page.getByLabel('إلى تاريخ', { exact: true }).fill('2036-06-18');
    const sort = page.getByRole('combobox', { name: 'ترتيب المهام', exact: true });
    await sort.selectOption('TITLE');
    const visible = page.locator('[data-task-id^="task-filter-"]');
    const ids = () => visible.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-task-id')));
    await expect.poll(ids).toEqual(['task-filter-late', 'task-filter-early']);
    await page.getByRole('button', { name: 'لوحة', exact: true }).click();
    await expect(sort).toHaveValue('TITLE');
    await expect.poll(ids).toEqual(['task-filter-late', 'task-filter-early']);
    await sort.selectOption('DUE');
    await expect.poll(ids).toEqual(['task-filter-early', 'task-filter-late']);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test('production cards combine range, state, search and due order and have a full reset', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const fixtures = [
      { id: 'card-filter-late', title: 'تكليف تجريبي أخير', dueAt: '2036-06-18T14:00:00Z' },
      { id: 'card-filter-early', title: 'تكليف تجريبي أول', dueAt: '2036-06-16T14:00:00Z' },
      { id: 'card-filter-outside', title: 'تكليف تجريبي قديم', dueAt: '2025-06-16T14:00:00Z' },
    ];
    const response = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: fixtures.map(card => ({ c: 'productionCards', op: 'upsert', id: card.id, d: {
        ...card, priority: 'NORMAL', status: 'OPEN', kind: 'REPORT', ownerId: user.id, steps: [],
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      } })) },
    });
    expect((await response.json()).results.map((row: { ok: boolean }) => row.ok)).toEqual([true, true, true]);
    await page.goto('/cards');
    await page.getByRole('combobox', { name: 'التكليفات', exact: true }).selectOption('ALL');
    await page.getByLabel('فترة التكليفات', { exact: true }).selectOption('CUSTOM');
    await page.getByLabel('من تاريخ', { exact: true }).fill('2036-06-16');
    await page.getByLabel('إلى تاريخ', { exact: true }).fill('2036-06-18');
    const all = page.getByRole('region', { name: 'كل التكليفات', exact: true });
    const search = all.getByRole('searchbox', { name: 'بحث في التكليفات', exact: true });
    await search.fill('تكليف تجريبي');
    await all.getByRole('combobox', { name: 'الحالة', exact: true }).selectOption('ALL');
    await all.getByRole('combobox', { name: 'ترتيب التكليفات', exact: true }).selectOption('DUE');
    const items = all.getByRole('listitem').filter({ hasText: 'تكليف تجريبي' });
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toContainText('تكليف تجريبي أول');
    await expect(items.nth(1)).toContainText('تكليف تجريبي أخير');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await all.getByRole('button', { name: 'إعادة ضبط الفلاتر', exact: true }).click();
    await expect(search).toHaveValue('');
    await expect(page.getByLabel('فترة التكليفات', { exact: true })).toHaveValue('ALL');
    await expect(items).toHaveCount(3);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

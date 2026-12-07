import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('the task desk defaults to Unified, combines filters and pages locally loaded results', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const tasks = Array.from({ length: 52 }, (_, index) => {
      const number = String(index + 1).padStart(2, '0');
      const id = 'desk-paging-' + number;
      return { c: 'tasks', op: 'upsert', id, d: {
        id, title: 'اختبار صفحات المهام ' + number, description: '', creatorId: user.id, assigneeId: user.id,
        status: 'TODO', priority: index % 2 === 0 ? 'HIGH' : 'NORMAL', dueDate: '2036-06-01T12:00:00Z',
      } };
    });
    const response = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: tasks } });
    const { results } = await response.json();
    expect(results.filter((row: { ok: boolean }) => row.ok)).toHaveLength(52);
    await page.goto('/tasks');
    const modes = page.getByRole('group', { name: 'طريقة العرض' });
    await expect(modes.getByRole('button')).toHaveCount(4);
    const names = await modes.getByRole('button').evaluateAll(elements => elements.map(element => element.getAttribute('aria-label')));
    expect(names).toEqual(['عملي الموحّد', 'قائمة', 'لوحة', 'الجدول الزمني']);
    await expect(modes.getByRole('button', { name: 'عملي الموحّد', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const unifiedSearch = page.getByRole('searchbox', { name: 'بحث في عملي الموحّد' });
    await unifiedSearch.fill('اختبار صفحات المهام');
    const unified = page.getByRole('region', { name: 'صندوق العمل الموحّد' });
    await unified.getByRole('button', { name: /^مهام \(52\)$/ }).click();
    const items = unified.getByRole('list', { name: 'نتائج صندوق العمل الموحّد' }).getByRole('listitem');
    const pager = unified.getByRole('navigation', { name: 'صفحات نتائج المهام' });
    await expect(items).toHaveCount(25);
    await expect(pager.getByRole('status')).toContainText('1–25');
    await pager.getByRole('button', { name: 'التالي', exact: true }).click();
    await expect(pager.getByRole('status')).toContainText('26–50');
    await page.getByRole('combobox', { name: 'ترتيب المهام' }).selectOption('TITLE');
    await expect(pager.getByRole('status')).toContainText('1–25');
    const filters = page.getByRole('button', { name: /^الفلاتر/ });
    await filters.click();
    await page.getByRole('combobox', { name: 'الأولوية', exact: true }).selectOption('HIGH');
    await page.getByRole('button', { name: 'عرض النتائج', exact: true }).click();
    await expect(filters).toBeFocused();
    await expect(pager.getByRole('status')).toContainText('من 26 نتيجة');
    await page.getByRole('button', { name: 'إزالة فلتر عالية' }).click();
    await pager.getByRole('combobox', { name: 'عدد العناصر في الصفحة' }).selectOption('50');
    await expect(items).toHaveCount(50);
    await unifiedSearch.fill('desk-paging-52');
    await expect(items).toHaveCount(1);
    await expect(items.first()).toContainText('اختبار صفحات المهام 52');
    await modes.getByRole('button', { name: 'قائمة', exact: true }).click();
    await page.reload();
    await expect(modes.getByRole('button', { name: 'قائمة', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const list = page.getByRole('region', { name: 'قائمة المهام' });
    await expect(list.getByRole('combobox', { name: 'عدد العناصر في الصفحة' })).toHaveValue('50');
    await expect(list.getByText('اختبار صفحات المهام 52', { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 320, height: 820 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    const deleteScope = list.getByRole('group', { name: 'تحديد المهام', exact: true });
    await deleteScope.getByRole('checkbox', { name: 'تحديد صفحة المهام' }).check();
    await list.getByRole('button', { name: 'حذف المحدد (1)', exact: true }).click();
    const removal = page.getByRole('alertdialog', { name: 'حذف المهام المحددة' });
    await removal.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(list.getByText('اختبار صفحات المهام 52', { exact: true })).toBeVisible();
    await list.getByRole('button', { name: 'حذف المحدد (1)', exact: true }).click();
    await removal.getByRole('button', { name: 'نقل إلى السلة', exact: true }).click();
    await expect(page.getByText('تأكّد نقل 1 من 1 إلى سلة المهام.', { exact: true })).toBeVisible();
    const records = await (await page.request.get('/api/v1/data')).json();
    expect(records.collections.tasks.some((item: { id: string }) => item.id === 'desk-paging-51')).toBe(true);
    expect(records.collections.tasks.some((item: { id: string }) => item.id === 'desk-paging-52')).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

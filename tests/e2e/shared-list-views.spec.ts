import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('a shared task display carries layout and filters without expanding the recipient’s work scope', async ({ browser }) => {
  const owner = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  let receiver: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const { page } = owner;
    const snapshot = (await (await page.request.get('/api/v1/data')).json()).collections;
    const journalist = snapshot.users.find((row: { d: { email: string } }) => row.d.email === 'journalist@akhbar.tv');
    const { user: administrator } = await (await page.request.get('/api/v1/auth/me')).json();
    const privateTitle = 'عنوان مهمة خاصة بالمرسل';
    const publicTitle = 'تكليف ظاهر للمستلم';
    const sync = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: [
      { c: 'users', id: journalist.id, baseV: journalist.v, op: 'upsert', d: {
        ...journalist.d, customPermissions: ['work.assigned_only', '!tasks.create_assign', '!cards.manage', 'tasks.view'],
      } },
      ...[
        { id: 'shared-view-private-task', title: privateTitle, assigneeId: administrator.id },
        { id: 'shared-view-receiver-task', title: publicTitle, assigneeId: journalist.id },
      ].map(task => ({ c: 'tasks', id: task.id, op: 'upsert', d: { ...task, status: 'TODO', priority: 'HIGH' } })),
    ] } });
    expect((await sync.json()).results.map((item: { ok: boolean }) => item.ok)).toEqual([true, true, true]);

    await openNav(page, 'المهام');
    await page.getByRole('button', { name: 'قائمة', exact: true }).click();
    await page.getByRole('searchbox', { name: 'بحث في المهام', exact: true }).fill(privateTitle);
    await page.getByRole('button', { name: /^الفلاتر/ }).click();
    await page.getByRole('combobox', { name: 'كثافة قائمة المهام' }).selectOption('compact');
    await page.getByRole('group', { name: 'أعمدة المهام الاختيارية' }).getByRole('checkbox', { name: 'المسؤول المكلف' }).uncheck();
    await expect(page.locator('[data-task-id="shared-view-private-task"]')).toBeVisible();
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByRole('button', { name: 'نسخ رابط العرض الحالي' }).click();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    expect(decodeURIComponent(link)).not.toContain(privateTitle);
    expect(decodeURIComponent(link)).not.toContain(administrator.id);

    receiver = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const other = receiver.page;
    await other.goto(link);
    await expect(other.getByRole('group', { name: 'عرض مشترك' })).toBeVisible();
    await other.getByRole('button', { name: 'تطبيق العرض المشترك' }).click();
    expect(new URL(other.url()).hash).toBe('');
    await expect(other.getByRole('searchbox', { name: 'بحث في المهام', exact: true })).toHaveValue('');
    const visibleTask = other.locator('[data-task-id="shared-view-receiver-task"]');
    await expect(visibleTask).toContainText(publicTitle);
    await expect(visibleTask.locator('[data-task-column="assignee"]')).toHaveCount(0);
    await expect(other.getByText(privateTitle, { exact: true })).toHaveCount(0);
    const records = (await (await other.request.get('/api/v1/data')).json()).collections.tasks;
    expect(records.some((row: { id: string }) => row.id === 'shared-view-private-task')).toBe(false);
    expect(await other.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    await receiver?.close();
    await owner.close();
  }
});

test('a shared news display applies its layout without importing private named presets', async ({ browser }) => {
  const owner = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const receiver = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const { page } = owner;
    await openNav(page, 'الأخبار');
    await page.locator('button[aria-controls="news-more-actions"]').click();
    const advanced = page.locator('button[aria-controls="news-advanced-filters"]');
    if (await advanced.getAttribute('aria-expanded') === 'false') await advanced.click();
    await page.getByText('عرض القائمة', { exact: true }).click();
    await page.getByRole('combobox', { name: 'كثافة قائمة الأخبار' }).selectOption('compact');
    await page.getByRole('group', { name: 'أعمدة الأخبار الاختيارية' }).getByRole('checkbox', { name: 'الأولوية' }).uncheck();
    const search = page.getByRole('searchbox', { name: 'البحث في الأخبار', exact: true });
    const privateQuery = 'موضوع تحرير خاص لدى المرسل';
    const privatePreset = 'فلتر خاص لصاحب الحساب';
    await search.fill(privateQuery);
    await page.getByRole('button', { name: 'حفظ الفلتر الحالي', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('اسم الفلتر', { exact: true }).fill(privatePreset);
    await dialog.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(dialog).toBeHidden();
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByRole('button', { name: 'نسخ رابط العرض الحالي' }).click();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    expect(decodeURIComponent(link)).not.toContain(privateQuery);
    expect(decodeURIComponent(link)).not.toContain(privatePreset);

    const other = receiver.page;
    await other.goto(link);
    await expect(other.getByRole('group', { name: 'عرض مشترك' })).toBeVisible();
    await other.getByRole('button', { name: 'تطبيق العرض المشترك' }).click();
    expect(new URL(other.url()).hash).toBe('');
    await expect(other.getByRole('searchbox', { name: 'البحث في الأخبار', exact: true })).toHaveValue('');
    await expect(other.locator('table[data-density="compact"]')).toBeVisible();
    await expect(other.getByRole('columnheader', { name: 'الأولوية', exact: true })).toHaveCount(0);
    const response = await other.request.get('/api/v1/saved-news-filters');
    expect(response.ok()).toBe(true);
    expect(await response.text()).not.toContain(privatePreset);
  } finally {
    await receiver.close();
    await owner.close();
  }
});

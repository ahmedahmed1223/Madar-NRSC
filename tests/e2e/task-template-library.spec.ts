import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('finds and applies a photography task template in the mobile assignment form', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'إسناد مهمة جديدة', exact: true }).click();
    await page.getByRole('button', { name: 'اختيار قالب مهمة', exact: true }).click();
    const picker = page.getByRole('dialog', { name: 'اختيار قالب مهمة' });
    await picker.getByRole('searchbox', { name: 'بحث القوالب' }).fill('تصوير مقابلة');
    await picker.getByRole('combobox', { name: 'القالب', exact: true }).selectOption('tpl-camera-interview');
    await expect(picker.getByText('تسليم المقابلة واللقطات المساندة', { exact: true })).toBeVisible();
    await picker.getByRole('button', { name: 'تطبيق القالب' }).click();
    await expect(page.locator('#task-title-input')).toHaveValue('تصوير مقابلة');
    await expect(page.getByLabel('تصنيف المهمة')).toHaveValue('field');
    await expect(page.getByLabel('درجة الأولوية')).toHaveValue('HIGH');
    await expect(page.getByText('تسليم المقابلة واللقطات المساندة', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await close();
  }
});

test('assigns a recurring broadcast monitoring task from a preset and saves its edited schedule', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'إسناد مهمة جديدة', exact: true }).click();
    await page.getByRole('button', { name: 'اختيار قالب مهمة', exact: true }).click();
    const picker = page.getByRole('dialog', { name: 'اختيار قالب مهمة' });
    await picker.getByRole('combobox', { name: 'القالب', exact: true }).selectOption('tpl-broadcast-monitoring');
    await expect(picker.getByText('التكرار المقترح يومي')).toBeVisible();
    await picker.getByRole('button', { name: 'تطبيق القالب' }).click();
    await expect(page.locator('#task-title-input')).toHaveValue('مراقبة البث اليومية');
    const recurrence = page.getByLabel('تكرار المهمة', { exact: true });
    await expect(recurrence).toHaveValue('DAILY');
    await recurrence.selectOption('WEEKLY');
    const assignee = page.locator('#task-assignee-input');
    await assignee.selectOption('usr-6');
    await page.getByRole('button', { name: 'حفظ المهمة', exact: true }).click();
    await expect.poll(async () => {
      const { collections } = await (await page.request.get('/api/v1/data')).json();
      return collections.tasks.find((row: { d: { title: string } }) => row.d.title === 'مراقبة البث اليومية')?.d;
    }).toMatchObject({ assigneeId: 'usr-6', recurrence: { frequency: 'WEEKLY' } });
  } finally { await close(); }
});

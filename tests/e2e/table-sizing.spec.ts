import { expect, test, type Locator, type Page } from '@playwright/test';
import { signIn, stationDay } from './helpers';

const desktop = { width: 1440, height: 1000 };

async function dragGrip(page: Page, grip: Locator, dx: number, dy: number) {
  await grip.scrollIntoViewIfNeeded();
  const box = (await grip.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await page.mouse.up();
}

test('news columns and rows resize in RTL, remember their sizes and reset on double-click', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: desktop });
  try {
    await page.goto('/news');
    const column = page.getByRole('separator', { name: 'عرض عمود عنوان الخبر والموضوع' });
    const header = page.getByRole('columnheader', { name: 'عنوان الخبر والموضوع', exact: true });
    await expect(column).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const width = (await header.boundingBox())!.width;
    const sortState = await header.getAttribute('aria-sort');
    await dragGrip(page, column, -72, 0);
    await expect.poll(async () => (await header.boundingBox())!.width).toBeGreaterThan(width + 60);
    await expect(header).toHaveAttribute('aria-sort', sortState!);
    const priority = page.getByRole('combobox', { name: 'تصفية عمود أولوية الخبر' });
    await priority.selectOption('CRITICAL');
    await expect(priority).toHaveValue('CRITICAL');
    await priority.selectOption('ALL');

    const row = page.locator('[data-news-id]').first();
    const grip = row.getByRole('separator', { name: /^ارتفاع صف / });
    const height = (await row.boundingBox())!.height;
    await dragGrip(page, grip, 0, 48);
    await expect.poll(async () => (await row.boundingBox())!.height).toBeGreaterThan(height + 38);
    await page.reload();
    await expect.poll(async () => (await header.boundingBox())?.width || 0).toBeGreaterThan(width + 60);
    await expect.poll(async () => (await row.boundingBox())?.height || 0).toBeGreaterThan(height + 38);
    await grip.dblclick();
    await expect(grip).toHaveAttribute('aria-valuetext', 'المقاس الافتراضي');
    await expect.poll(async () => Math.abs((await row.boundingBox())!.height - height)).toBeLessThan(2);
    await column.dblclick();
    await expect.poll(async () => Math.abs((await header.boundingBox())!.width - width)).toBeLessThan(2);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(column).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await close();
  }
});

test('list sizing is independent per table and work-log rows and task columns support the keyboard', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'journalist@akhbar.tv', { viewport: desktop });
  try {
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'قائمة', exact: true }).click();
    const tasks = page.getByRole('region', { name: 'قائمة المهام' });
    const taskColumn = tasks.getByRole('separator', { name: 'عرض عمود عنوان المهمة' });
    const taskHeader = tasks.getByRole('columnheader', { name: 'عنوان المهمة', exact: true });
    await expect(taskColumn).toBeVisible();
    await page.getByRole('combobox', { name: 'تصفية عمود حالة المهمة' }).selectOption('ALL');
    await page.evaluate(() => document.fonts.ready);
    const tasksWidth = (await taskHeader.boundingBox())!.width;
    await taskColumn.press('Shift+ArrowLeft');
    await expect.poll(async () => (await taskHeader.boundingBox())!.width).toBeGreaterThan(tasksWidth + 25);
    await taskColumn.press('Home');
    await expect.poll(async () => Math.abs((await taskHeader.boundingBox())!.width - tasksWidth)).toBeLessThan(2);

    await page.goto('/work-log');
    await page.getByLabel('تاريخ العمل').fill(await stationDay(page));
    await page.getByRole('button', { name: 'إضافة إنجاز', exact: true }).click();
    await page.getByLabel('عنوان المادة *', { exact: true }).fill('عنوان اختبار القياس');
    const summary = 'تسجيل إنجاز للتحقق من مقاسات الجدول';
    await page.getByLabel('ملخص الإنجاز *', { exact: true }).fill(summary);
    await page.getByRole('button', { name: 'حفظ الدفعة', exact: true }).click();
    const log = page.getByRole('table', { name: 'سجل الإنجازات والأعمال المنجزة' });
    const newRow = log.getByRole('row').filter({ hasText: summary });
    const rowGrip = newRow.getByRole('separator', { name: /^ارتفاع صف / });
    const workColumn = log.getByRole('separator', { name: 'عرض عمود العمل' });
    await expect(workColumn).toHaveAttribute('aria-valuetext', 'المقاس الافتراضي');
    await expect(newRow).toBeVisible();
    const height = (await newRow.boundingBox())!.height;
    await rowGrip.press('Shift+ArrowDown');
    await expect.poll(async () => (await newRow.boundingBox())!.height).toBeGreaterThan(height + 25);
    await rowGrip.press('Home');
    await expect.poll(async () => Math.abs((await newRow.boundingBox())!.height - height)).toBeLessThan(2);
  } finally {
    await close();
  }
});

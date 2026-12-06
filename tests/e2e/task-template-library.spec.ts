import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('creates an assignment in free mode and keeps the draft when reviewing it', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await page.goto('/tasks');
    const wizard = page.getByRole('button', { name: 'معالج التكليف', exact: true });
    await expect(wizard).toBeVisible();
    await wizard.click();
    await page.getByRole('radio', { name: 'الوضع الحر' }).check();
    await page.getByRole('button', { name: 'التالي', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('أدخل عنوان المهمة');

    const title = `تكليف حر ${Date.now()}`;
    await page.getByRole('region', { name: 'معالج التكليف', exact: true }).getByRole('textbox', { name: /عنوان المهمة/ }).fill(title);
    await page.getByRole('button', { name: 'التالي', exact: true }).click();
    await page.getByLabel('المسؤول المكلّف').selectOption('usr-6');
    await page.getByLabel('درجة الأولوية').selectOption('HIGH');
    await page.getByRole('button', { name: 'التالي', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'مراجعة التكليف' })).toBeVisible();
    await expect(page.getByText(title, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'السابق', exact: true }).click();
    await expect(page.getByLabel('المسؤول المكلّف')).toHaveValue('usr-6');
    await expect(page.getByLabel('درجة الأولوية')).toHaveValue('HIGH');
    await page.getByRole('button', { name: 'التالي', exact: true }).click();
    await page.getByRole('button', { name: 'تأكيد الإسناد', exact: true }).click();
    await expect.poll(async () => {
      const { collections } = await (await page.request.get('/api/v1/data')).json();
      return collections.tasks.find((row: { d: { title: string } }) => row.d.title === title)?.d;
    }).toMatchObject({ assigneeId: 'usr-6', priority: 'HIGH' });
  } finally { await close(); }
});

test('prefills the program in its assignment wizard and recovers the draft for that program', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    await page.goto('/programs/prg-1');
    const program = await (await page.request.get('/api/v1/data')).json().then(data =>
      data.collections.programs.find((row: { id: string }) => row.id === 'prg-1').d);
    await page.getByRole('button', { name: 'معالج التكليف', exact: true }).click();
    const titleInput = page.getByRole('region', { name: 'معالج التكليف', exact: true }).getByRole('textbox', { name: /عنوان المهمة/ });
    await expect(titleInput).toHaveValue(program.name);
    await expect(page.getByLabel('المحتوى المرتبط')).toHaveValue('prg-1');
    const title = `متابعة إعداد البرنامج ${Date.now()}`;
    await titleInput.fill(title);
    await page.getByRole('button', { name: 'إغلاق مع الاحتفاظ بالمسودة', exact: true }).click();
    await page.goto('/programs/prg-1');
    await page.getByRole('button', { name: 'معالج التكليف', exact: true }).click();
    await expect(titleInput).toHaveValue(title);
    await expect(page.getByLabel('المحتوى المرتبط')).toHaveValue('prg-1');
    await page.getByRole('button', { name: 'التالي', exact: true }).click();
    await page.getByLabel('المسؤول المكلّف').selectOption('usr-6');
    await page.getByRole('button', { name: 'التالي', exact: true }).click();
    await expect(page.getByRole('region', { name: 'ملخص التكليف' })).toContainText(program.name);
    await page.getByRole('button', { name: 'تأكيد الإسناد', exact: true }).click();
    await expect.poll(async () => {
      const { collections } = await (await page.request.get('/api/v1/data')).json();
      return collections.tasks.find((row: { d: { title: string } }) => row.d.title === title)?.d;
    }).toMatchObject({ relatedEntityType: 'PROGRAM', relatedEntityId: 'prg-1', assigneeId: 'usr-6' });
  } finally { await close(); }
});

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

test('cancels a contextual assignment after confirmation and discards its recovery draft', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await page.goto('/programs/prg-1');
    const add = page.getByRole('button', { name: 'معالج التكليف', exact: true });
    await add.click();
    const title = page.getByRole('region', { name: 'معالج التكليف', exact: true }).getByRole('textbox', { name: /عنوان المهمة/ });
    const original = await title.inputValue();
    const changes = 'تكليف تجريبي غير مطلوب';
    await title.fill(changes);
    const cancel = page.getByRole('button', { name: 'إلغاء الإسناد', exact: true });
    await expect(cancel).toBeInViewport();
    await cancel.click();
    const confirmation = page.getByRole('alertdialog', { name: 'تغييرات غير محفوظة' });
    await confirmation.getByRole('button', { name: 'البقاء في المعالج', exact: true }).click();
    await expect(title).toHaveValue(changes);
    await cancel.click();
    await confirmation.getByRole('button', { name: 'تجاهل التغييرات', exact: true }).click();
    await expect(title).toHaveCount(0);
    await expect(page).toHaveURL(/\/programs\/prg-1$/);
    await add.click();
    await expect(title).toHaveValue(original);
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    expect(collections.tasks.every((row: { d: { title: string } }) => row.d.title !== changes)).toBe(true);
  } finally { await close(); }
});

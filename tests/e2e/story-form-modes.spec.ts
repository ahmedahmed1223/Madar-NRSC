import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('390px story form switch keeps shared fields and the distinct drafts without submitting', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const title = 'خبر اختباري طبيعي ' + Date.now();
    await openNav(page, 'الأخبار');
    await page.getByRole('button', { name: 'إنشاء خبر جديد', exact: true }).click();
    const regularTitle = page.locator('#news-headline-input');
    const regularBody = page.locator('#news-body-editor [contenteditable=true]');
    await regularTitle.fill(title);
    await regularBody.fill('نص التقرير الكامل لا يُستبدل بسطر العاجل.');
    await page.getByRole('button', { name: 'نموذج العاجل الميداني', exact: true }).click();
    const quick = page.getByRole('form', { name: 'خبر عاجل', exact: true });
    await expect(quick.getByLabel('العنوان', { exact: true })).toHaveValue(title);
    await quick.getByRole('button', { name: 'إرسال العاجل للمراجعة' }).click();
    await expect(quick.getByLabel('سطر واحد', { exact: true })).toHaveAttribute('aria-invalid', 'true');
    await expect(quick.getByText('أدخل سطرًا موجزًا عن الحدث.')).toBeVisible();
    await quick.getByLabel('المكان', { exact: true }).fill('موقع الاختبار');
    await quick.getByLabel('سطر واحد', { exact: true }).fill('سطر ميداني مختلف يبقى في نموذج العاجل.');
    await quick.getByRole('button', { name: 'المحرر الكامل', exact: true }).click();
    await expect(regularTitle).toHaveValue(title);
    await expect(regularBody).toHaveText('نص التقرير الكامل لا يُستبدل بسطر العاجل.');
    await expect(page.locator('#news-location-input')).toHaveValue('موقع الاختبار');
    await page.getByRole('button', { name: 'نموذج العاجل الميداني', exact: true }).click();
    await expect(quick.getByLabel('سطر واحد', { exact: true })).toHaveValue('سطر ميداني مختلف يبقى في نموذج العاجل.');
    await expect.poll(() => page.evaluate(() => Object.values(localStorage).some(value => value.includes('سطر ميداني مختلف يبقى في نموذج العاجل.')))).toBe(true);
    page.removeAllListeners('dialog');
    page.on('dialog', dialog => void dialog.accept());
    await page.reload();
    await expect(quick.getByLabel('العنوان', { exact: true })).toHaveValue(title);
    await expect(quick.getByLabel('سطر واحد', { exact: true })).toHaveValue('سطر ميداني مختلف يبقى في نموذج العاجل.');
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    expect(collections.news.some((row: { d: { title: string } }) => row.d.title === title)).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    await close();
  }
});

test('desktop Ctrl+S saves the selected draft in place and does not publish or bypass a read-only session', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv');
  let reader: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    await openNav(page, 'الأخبار');
    await page.getByRole('button', { name: 'إنشاء خبر جديد', exact: true }).click();
    const shell = page.getByRole('navigation', { name: 'مسودات الأخبار المفتوحة' });
    const title = page.locator('#news-headline-input');
    const body = page.locator('#news-body-editor [contenteditable=true]');
    const firstTitle = 'مسودة غير محددة ' + Date.now();
    const savedTitle = 'مسودة اختصار لوحة المفاتيح ' + Date.now();
    await title.fill(firstTitle);
    await shell.getByRole('button', { name: 'مسودة جديدة', exact: true }).click();
    await title.fill(savedTitle);
    await body.fill('نص الخبر الذي سيُحفظ كمسودة دون نشر.');
    await body.press('Control+s');
    await expect(title).toBeVisible();
    await expect(title).toHaveValue(savedTitle);
    const rows = async () => (await (await page.request.get('/api/v1/data')).json()).collections.news;
    await expect.poll(async () => (await rows()).find((row: any) => row.d.title === savedTitle)?.d.status).toBe('DRAFT');
    const savedRow = (await rows()).find((row: any) => row.d.title === savedTitle);
    expect((await rows()).some((row: any) => row.d.title === firstTitle)).toBe(false);

    reader = await signIn(browser, 'journalist@akhbar.tv');
    await reader.page.goto('/news/' + savedRow.id);
    await expect(reader.page.locator('#news-headline-input')).toBeVisible();
    await expect(reader.page.locator('#news-headline-input')).toHaveAttribute('readonly', '');
    const before = (await rows()).find((row: any) => row.id === savedRow.id).v;
    await reader.page.keyboard.press('Control+s');
    const after = (await rows()).find((row: any) => row.id === savedRow.id);
    expect(after.d.status).toBe('DRAFT');
    expect(after.v).toBe(before);
  } finally {
    await reader?.close();
    await close();
  }
});

test('the desktop field form shortcuts keep a local draft and never open review or create a story', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv');
  try {
    const title = 'عاجل لا يُرسل بالاختصار ' + Date.now();
    await page.goto('/news/new?breaking=1');
    const quick = page.getByRole('form', { name: 'خبر عاجل', exact: true });
    const line = quick.getByLabel('سطر واحد', { exact: true });
    await quick.getByLabel('العنوان', { exact: true }).fill(title);
    await line.fill('النص لا يُرسل إلا عبر زر المراجعة الصريح.');
    await line.press('Control+s');
    await line.press('Control+Enter');
    await expect(quick).toBeVisible();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect.poll(() => page.evaluate(value => Object.values(localStorage).some(raw => raw.includes(value)), title)).toBe(true);
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    expect(collections.news.some((row: { d: { title: string } }) => row.d.title === title)).toBe(false);
    await expect(quick.getByText('حُفظت مسودة على هذا الجهاز فقط، ولم تُرسل.')).toBeVisible();
    page.removeAllListeners('dialog');
    page.on('dialog', dialog => void dialog.accept());
    await page.reload();
    await expect(line).toHaveValue('النص لا يُرسل إلا عبر زر المراجعة الصريح.');
    await quick.getByRole('button', { name: 'المحرر الكامل', exact: true }).click();
    await page.locator('#news-headline-input').press('Control+s');
    const preserve = page.getByRole('alertdialog', { name: 'حفظ الخبر في المحرر الكامل' });
    await expect(preserve).toBeVisible();
    await preserve.getByRole('button', { name: 'متابعة التحرير', exact: true }).click();
    await page.getByRole('button', { name: 'نموذج العاجل الميداني', exact: true }).click();
    await expect(line).toHaveValue('النص لا يُرسل إلا عبر زر المراجعة الصريح.');
  } finally {
    await close();
  }
});

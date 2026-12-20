import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('walk-up upload uses a single external link and wallboard controls appear on demand', async ({ browser }) => {
  test.setTimeout(120_000);
  const staff = await signIn(browser, 'admin@akhbar.tv');
  const contributor = await browser.newContext();
  try {
    const { page } = staff;
    await page.goto('/episodes/ep-101');
    await page.getByRole('region', { name: 'قائمة تحضير الحلقة' }).getByRole('button', { name: 'متابعة الضيوف' }).click();
    const prep = page.getByTestId('episode-guests');
    await prep.getByRole('button', { name: 'رابط رفع خارجي', exact: true }).click();
    const request = page.waitForRequest(url => url.url().endsWith('/external-intake/links') && url.method() === 'POST');
    await prep.getByRole('button', { name: 'إنشاء رابط الرفع', exact: true }).click();
    const submitted = (await request).postDataJSON();
    expect(submitted).toMatchObject({ kind: 'upload' });
    expect(submitted).not.toHaveProperty('guestId');
    const link = prep.getByRole('textbox', { name: 'رابط المشاركة' });
    await expect(link).toHaveValue(/\/intake#[A-Za-z0-9_-]{43}$/);
    const publicUrl = await link.inputValue();
    const external = await contributor.newPage();
    await external.goto(publicUrl);
    await expect(external.getByRole('heading', { name: 'رفع مادة إلى مدار' })).toBeVisible();
    await external.getByLabel('ملف الفيديو أو الصوت').setInputFiles({ name: 'contributor-original.wav', mimeType: 'audio/wav', buffer: Buffer.from('RIFF0000WAVEfmt ') });
    await external.getByRole('button', { name: 'رفع الملف', exact: true }).click();
    await expect(external.getByText('استلم مدار الملف الأصلي وأودعه في مكتبة الوسائط.')).toBeVisible();
    await external.reload();
    await expect(external.getByRole('alert')).toContainText('الرابط غير صالح');

    await page.goto('/wallboard');
    await expect(page.getByRole('heading', { name: 'شاشة غرفة الأخبار', exact: true })).toBeVisible();
    await expect(page.getByRole('button')).toHaveCount(0);
    for (const width of [320, 390, 1024, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await page.keyboard.press('Tab');
    const controls = page.getByRole('navigation', { name: 'أدوات شاشة غرفة الأخبار' });
    await expect(controls.getByRole('link', { name: 'العودة إلى النظام' })).toBeFocused();
    await expect(controls.getByRole('button', { name: 'ملء الشاشة' })).toBeVisible();
    await controls.getByRole('button', { name: 'إيقاف التحديث مؤقتًا' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'العرض متوقف مؤقتًا' })).toBeVisible();
    const clock = page.locator('main header time');
    const paused = await clock.textContent();
    await page.waitForTimeout(1250);
    await expect(clock).toHaveText(paused!);
    await controls.getByRole('button', { name: 'استئناف التحديث' }).click();
    await expect(clock).not.toHaveText(paused!);
    const rect = await clock.boundingBox();
    const before = await clock.textContent();
    await expect(clock).not.toHaveText(before!);
    expect(await clock.boundingBox()).toEqual(rect);
    await expect(controls).toBeHidden({ timeout: 7500 });
    await page.mouse.move(10, 20);
    await expect(controls.getByRole('button', { name: 'تحديث البيانات الآن' })).toBeVisible();
    await page.setViewportSize({ width: 320, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    expect(staff.errors).toEqual([]);
  } finally {
    await contributor.close();
    await staff.page.goto('/');
    await staff.close();
  }
});

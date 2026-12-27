import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('style choices persist while safe area guides stay outside the rendered canvas', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await page.goto('/media/auto-graphics');
    const work = page.locator('.ag-work');
    const frame = () => work.locator('canvas[aria-label="معاينة الإنفوجرافيك"]').evaluate(el => (el as HTMLCanvasElement).toDataURL());
    const guides = work.getByRole('button', { name: 'حدود الأمان' });
    await expect(guides).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const original = await frame();
    await guides.click();
    await expect(work.locator('.ag-safe rect')).toHaveCount(2);
    expect(await frame()).toEqual(original);
    await expect(work.getByText('تغييرات غير محفوظة')).toHaveCount(0);
    await work.getByText('تخصيص المشاهد والألوان').click();
    const accent = work.getByLabel('اللون البارز', { exact: true });
    await accent.fill('#0d2236');
    await expect(work.getByRole('alert').filter({ hasText: 'التباين' })).toBeVisible();
    await accent.fill('#ffca45');
    await expect.poll(frame).not.toEqual(original);
    const colored = await frame();
    await work.getByLabel('خط الفيديو').selectOption('madar');
    await page.evaluate(() => document.fonts.ready);
    await expect.poll(frame).not.toEqual(colored);
    const styled = await frame();
    const download = page.waitForEvent('download');
    await work.getByRole('button', { name: 'حفظ المشروع', exact: true }).click();
    const path = await (await download).path();
    await work.getByRole('button', { name: 'استعادة ألوان النمط' }).click();
    await expect(accent).toHaveValue('#3ee1cd');
    await work.getByLabel('فتح مشروع').setInputFiles(path);
    await page.getByRole('alertdialog').getByRole('button', { name: 'فتح المشروع' }).click();
    await expect(accent).toHaveValue('#ffca45');
    await expect.poll(frame).toEqual(styled);
    await work.getByLabel('أبعاد الفيديو').selectOption('9:16');
    await page.setViewportSize({ width: 320, height: 760 });
    await expect(work.locator('.ag-safe')).toHaveAttribute('viewBox', '0 0 720 1280');
    await expect.poll(() => work.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('a newsroom editor can search, retime, reorder and remove several scenes as one reversible edit', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await page.goto('/media/auto-graphics');
    const work = page.locator('.ag-work');
    const duration = work.getByLabel('مدة الفيديو بالثواني');
    const cuts = work.locator('.ag-cuts button');
    await work.getByText('تنظيم المشاهد', { exact: true }).click();
    const list = work.getByRole('region', { name: 'تنظيم المشاهد' });
    const search = list.getByRole('searchbox');
    await search.fill('إفتتاح');
    await expect(list.getByRole('checkbox')).toHaveCount(1);
    await list.getByRole('button', { name: 'تحديد النتائج' }).click();
    await search.fill('');
    await expect(list.getByRole('checkbox', { checked: true })).toHaveCount(0);
    await list.getByLabel('تحديد المشهد 1', { exact: true }).check();
    await list.getByLabel('تحديد المشهد 3', { exact: true }).check();
    await list.getByLabel('ثوانٍ لكل مشهد').fill('٥');
    await list.getByRole('button', { name: 'تطبيق المدة' }).click();
    await expect(duration).toHaveValue('17');
    await expect(cuts.first()).toContainText('5 ث');
    await expect(cuts.nth(1)).toContainText('7 ث');
    await expect(cuts.last()).toContainText('5 ث');
    await list.getByLabel('تحديد المشهد 2', { exact: true }).check();
    await list.getByRole('button', { name: 'إلى البداية' }).click();
    await expect(cuts.first()).toContainText('المقارنة');
    await list.getByLabel('تحديد المشهد 1', { exact: true }).check();
    await list.getByLabel('تحديد المشهد 2', { exact: true }).check();
    await list.getByRole('button', { name: 'تكرار المحدد' }).click();
    await expect(cuts).toHaveCount(5);
    await expect(duration).toHaveValue('29');
    await list.getByLabel('تحديد المشهد 3', { exact: true }).check();
    await list.getByLabel('تحديد المشهد 4', { exact: true }).check();
    const remove = list.getByRole('button', { name: 'حذف المحدد' });
    await remove.click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'إلغاء' }).click();
    await expect(cuts).toHaveCount(5);
    await remove.click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'حذف المحدد' }).click();
    await expect(cuts).toHaveCount(3);
    await expect(duration).toHaveValue('17');
    await cuts.first().press('Control+z');
    await expect(cuts).toHaveCount(5);
    await cuts.first().press('Control+Shift+z');
    await expect(cuts).toHaveCount(3);
    await cuts.first().press('End');
    await expect(cuts.last()).toBeFocused();
    await cuts.last().press('ArrowLeft');
    await expect(cuts.nth(1)).toBeFocused();
    await expect(cuts.nth(1)).toHaveAttribute('aria-pressed', 'true');
    const before = await work.getByLabel('موضع التشغيل').inputValue();
    await search.fill('المقارنة');
    await search.press('ArrowRight');
    await expect(work.getByLabel('موضع التشغيل')).toHaveValue(before);
    await search.fill('');
    await list.getByRole('button', { name: 'تحديد الكل' }).click();
    await remove.click();
    await expect(list.getByRole('alert')).toContainText('مشهد واحد');
    await expect(cuts).toHaveCount(3);
    for (const width of [768, 390, 320]) {
      await page.setViewportSize({ width, height: 768 });
      await expect.poll(() => list.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      if (width === 390) await list.screenshot({ path: test.info().outputPath('mobile-scenes.png') });
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('closing the assistant waits for a discard decision, even when only its draft has changed', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await page.goto('/media/auto-graphics');
    const work = page.locator('.ag-work');
    const toggle = work.getByRole('button', { name: 'مساعد الشرائح', exact: true });
    await toggle.click();
    const source = work.getByRole('textbox', { name: 'نص المصدر', exact: true });
    await source.fill('فقرة قيد التحرير');
    await work.getByRole('button', { name: 'إغلاق مساعد الشرائح' }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: 'البقاء هنا' }).click();
    await expect(source).toHaveValue('فقرة قيد التحرير');
    await page.getByRole('navigation', { name: 'مساحات الوسائط' }).getByRole('link', { name: 'مكتبة الوسائط' }).click();
    await expect(dialog).toContainText('مسودة المساعد');
    await dialog.getByRole('button', { name: 'البقاء هنا' }).click();
    await expect(source).toHaveValue('فقرة قيد التحرير');
    await toggle.click();
    await dialog.getByRole('button', { name: 'تجاهل المسودة' }).click();
    await expect(source).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

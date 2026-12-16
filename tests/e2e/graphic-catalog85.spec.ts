import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('graphic catalog persists template order, visibility, field types, copies and confirmed removal', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await page.goto('/settings/bulletins');
    const graphics = page.getByRole('region', { name: 'الشارات والجرافيك', exact: true });
    const action = (name: string) => graphics.getByRole('button', { name, exact: true });
    const place = action('حقول شارة الأماكن');
    const call = action('حقول شارة الاتصال');
    const type = graphics.getByRole('combobox', { name: 'نوع حقل الشارة 1', exact: true });
    const saved = graphics.getByRole('status');
    const firstOfPair = place.or(call).first();

    await expect(firstOfPair).toHaveAccessibleName('حقول شارة الأماكن');
    const search = graphics.getByRole('searchbox',{name:'بحث باسم القالب أو الحقل'});
    await search.fill('الاتصال');
    await expect(place).toHaveCount(0);
    await expect(action('رفع قالب الاتصال')).toBeDisabled();
    await search.clear();
    await page.setViewportSize({width:390,height:844});
    const item = call.locator('xpath=ancestor::li[1]');
    await item.evaluate(n=>n.scrollIntoView({block:'center'}));
    await item.screenshot({path:test.info().outputPath('mobile-template.png')});
    expect(await item.evaluate(n=>n.scrollWidth-n.clientWidth)).toBeLessThanOrEqual(1);
    await page.setViewportSize({width:1366,height:768});
    await action('رفع قالب الاتصال').click();
    await expect(action('خفض قالب الاتصال')).toBeEnabled();
    await page.reload();
    await expect(firstOfPair).toHaveAccessibleName('حقول شارة الاتصال');
    await action('خفض قالب الاتصال').click();
    await expect(action('رفع قالب الاتصال')).toBeEnabled();
    await expect(firstOfPair).toHaveAccessibleName('حقول شارة الأماكن');

    await action('أرشفة الاتصال').click();
    await expect(action('استعادة الاتصال')).toBeEnabled();
    const filter = graphics.getByLabel('عرض القوالب حسب الحالة');
    await filter.selectOption('hidden');
    await expect(place).toHaveCount(0);
    await expect(call).toBeVisible();
    await page.reload();
    await action('استعادة الاتصال').click();
    await expect(action('أرشفة الاتصال')).toBeEnabled();

    await place.click();
    const firstLabel = graphics.getByLabel('اسم حقل الشارة 1', { exact: true });
    const originalName = await firstLabel.inputValue();
    const originalType = await type.inputValue();
    for (const value of ['text', 'long', 'number', 'date', 'time', 'url']) {
      await type.selectOption(value);
      await expect(type).toHaveValue(value);
    }
    await action('حفظ قالب الشارة').click();
    await expect(saved).toContainText('حُفظ قالب الشارة');
    await page.reload();
    await place.click();
    await expect(type).toHaveValue('url');
    await expect(firstLabel).toHaveValue(originalName);
    await type.selectOption(originalType);
    await action('حفظ قالب الشارة').click();
    await expect(saved).toContainText('حُفظ قالب الشارة');

    const remove = action('حذف قالب الاتصال');
    const dialog = page.getByRole('alertdialog');
    await remove.click();
    await expect(dialog).toContainText('الاتصال');
    await dialog.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(call).toBeVisible();
    await remove.click();
    await dialog.getByRole('button', { name: /حذف|تأكيد/ }).click();
    await expect(call).toHaveCount(0);
    await expect(place).toBeEnabled();
    await page.reload();
    await expect(place).toBeVisible();
    await expect(call).toHaveCount(0);

    await action('نسخ قالب الأماكن').click();
    await expect(graphics.getByRole('textbox', { name: 'اسم الشارة', exact: true })).toHaveValue('نسخة من الأماكن');
    await expect(firstLabel).toHaveValue(originalName);
    await expect(type).toHaveValue(originalType);
    await expect(action('إضافة شارة')).toBeEnabled();
    await graphics.getByRole('textbox',{name:'اسم الشارة',exact:true}).fill('موقع التصوير');
    await action('إضافة شارة').click();
    await expect(action('حقول شارة موقع التصوير')).toBeVisible();
    await action('حقول شارة موقع التصوير').click();
    await graphics.getByRole('textbox',{name:'اسم الشارة',exact:true}).fill('موقع المراسل');
    await action('حفظ قالب الشارة').click();
    await expect(action('حقول شارة موقع المراسل')).toBeEnabled();
    await page.reload();
    await expect(action('حقول شارة موقع المراسل')).toBeVisible();
    await expect(call).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

import { expect, test } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

test('editorial defaults can be reviewed, saved per station and reset to inherited values', async ({ browser }, testInfo) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 1440, height: 900 }, serviceWorkers: 'block',
  });
  try {
    const persisted = async () => {
      const result = await page.request.get('/api/v1/data');
      expect(result.ok()).toBe(true);
      return (await result.json()).collections.settings[0].d;
    };
    const original = await persisted();
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'الأخبار والتحرير');
    const controls = page.locator('#settings-panel-identity');
    const scope = controls.getByRole('combobox', { name: 'نطاق الافتراضات التحريرية' });
    const priority = controls.getByLabel('أولوية الخبر الافتراضية', { exact: true });
    const assistant = controls.getByLabel('إظهار المساعد في محرري الأخبار والنشرات', { exact: true });
    const save = controls.getByRole('button', { name: 'حفظ الإعدادات العامة' });
    const inherited = await priority.inputValue();
    const personal = inherited === 'HIGH' ? 'NORMAL' : 'HIGH';
    await scope.selectOption('gaza');
    await expect(priority).toHaveValue(inherited);
    await priority.selectOption(personal);
    await assistant.uncheck();
    await controls.locator('#station-duration-input').fill('290');
    await controls.getByRole('button', { name: 'مراجعة التغييرات (3)' }).click();
    const review = controls.getByRole('complementary', { name: 'مراجعة التغييرات' });
    await expect(review).toContainText('محطة غزة');
    await expect(review).toContainText('معطّل');
    await review.getByRole('button', { name: /تراجع عن تغيير .*الزمن الافتراضي/ }).click();
    await expect(controls.locator('#station-duration-input')).not.toHaveValue('290');
    await controls.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('station-editorial-review.png') });
    await scope.selectOption('beirut');
    await expect(priority).toHaveValue(inherited);
    await expect(assistant).toBeChecked();
    expect((await persisted()).editorialByStation).toEqual(original.editorialByStation);
    await scope.selectOption('gaza');
    await controls.getByRole('button', { name: 'مخصّص', exact: true }).click();
    await expect(controls.locator('#station-duration-input')).toHaveCount(0);
    await save.click();
    await expect(save).toBeDisabled();
    await expect.poll(async () => (await persisted()).editorialByStation?.gaza).toEqual({
      defaultNewsPriority: personal, editorAssistantEnabled: false,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await scope.selectOption('gaza');
    await expect(priority).toHaveValue(personal);
    await expect(assistant).not.toBeChecked();
    const search = controls.getByRole('searchbox', { name: 'بحث في الافتراضات التحريرية' });
    await search.fill('المساعد');
    await expect(priority).toHaveCount(0);
    await expect(assistant).toBeVisible();
    await controls.getByRole('button', { name: /استعادة الموروث .*إظهار المساعد/ }).click();
    await search.fill('');
    await controls.getByRole('button', { name: /استعادة الموروث .*أولوية الخبر/ }).click();
    await expect(priority).toHaveValue(inherited);
    await controls.getByRole('button', { name: 'مراجعة التغييرات (2)' }).click();
    await expect(review).toContainText('موروث');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('station-editorial-mobile.png') });
    await save.click();
    await expect.poll(async () => (await persisted()).editorialByStation?.gaza).toBeUndefined();
    await expect(priority).toHaveValue(inherited);
    await assistant.uncheck();
    await page.reload();
    await scope.selectOption('gaza');
    await expect(assistant).not.toBeChecked();
    await save.click();
    const recovered = page.getByRole('alertdialog', { name: 'تأكيد التغييرات' });
    await expect(recovered).toContainText('محطة غزة');
    await recovered.getByRole('button', { name: 'إلغاء', exact: true }).click();
    expect((await persisted()).editorialByStation?.gaza).toBeUndefined();
    await controls.getByRole('button', { name: 'إلغاء التغييرات' }).click();
    await expect(assistant).toBeChecked();
    await expect(save).toBeDisabled();
  } finally { await close(); }
});

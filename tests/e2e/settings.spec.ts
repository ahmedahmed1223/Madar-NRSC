import { expect, test } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

test('administrators see what demo data is left and must confirm before removing it', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv');
  await openNav(page, 'الإعدادات');
  // Settings are grouped in sections; the choice is remembered.
  const sections = page.getByRole('navigation', { name: 'أقسام الإعدادات' });
  await sections.getByRole('button', { name: /تصنيفات الأخبار/ }).click();
  await expect(page.getByText('تصنيفات الأخبار وألوانها')).toBeVisible();
  await sections.getByRole('button', { name: /البيانات/ }).click();
  const card = page.getByTestId('demo-data-card');
  await expect(card).toContainText('أخبار');
  const remove = card.getByRole('button', { name: /حذف البيانات التجريبية/ });
  await expect(remove).toBeDisabled();
  await card.getByLabel('تأكيد الحذف').fill('حذف');
  await expect(remove).toBeEnabled();
  // Coming back to Settings opens the last section used.
  await openNav(page, 'الرئيسية');
  await openNav(page, 'الإعدادات');
  await expect(page.getByTestId('demo-data-card')).toBeVisible();
  expect(errors).toEqual([]);
  await close();
});

test('the setup wizard stays open and Back returns to its launching screen', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    const wizard = page.getByRole('region', { name: 'الإعداد السريع للنظام' });
    await openNav(page, 'المساعدة');
    await page.getByRole('button', { name: /الإعداد السريع للنظام/ }).click();
    await expect(wizard.getByRole('navigation', { name: 'خطوات الإعداد' })).toBeInViewport();
    await wizard.getByRole('button', { name: /المؤسسة/ }).click();
    await expect(wizard.getByLabel('اسم المؤسسة *')).not.toHaveValue('');
    await page.goBack();
    await expect(wizard).toHaveCount(0);
    await expect(page).toHaveURL(/\/help$/);

    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'البيانات');
    const openSetup = page.getByRole('button', { name: 'فتح معالج الإعداد', exact: true });
    await openSetup.click();
    await expect(wizard.getByRole('heading', { name: 'الإعداد السريع للنظام' })).toBeInViewport();
    await expect(wizard.getByLabel('اسم المؤسسة *')).not.toHaveValue('');
    await wizard.getByRole('button', { name: 'رجوع', exact: true }).click();
    await expect(openSetup).toBeVisible();
    await expect(page).toHaveURL(/\/settings\/data$/);

    await page.evaluate(() => {
      Object.defineProperty(window.history, 'pushState', {
        configurable: true,
        value() { throw new DOMException('History writes blocked by the preview', 'SecurityError'); },
      });
    });
    try {
      await openSetup.click();
      await expect(wizard.getByLabel('اسم المؤسسة *')).not.toHaveValue('');
      await wizard.getByRole('button', { name: 'رجوع', exact: true }).click();
      await expect(openSetup).toBeVisible();
      await expect(page).toHaveURL(/\/settings\/data$/);
    } finally {
      await page.evaluate(() => Reflect.deleteProperty(window.history, 'pushState'));
    }
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test('mobile settings search supports Arabic aliases and keeps unsaved input when navigation is cancelled', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await page.goto('/settings');
    await openSettingsSection(page, 'المؤسسة والفريق');
    const station = page.locator('#station-name-input');
    await station.fill('اسم قيد التحرير');
    const search = page.getByRole('searchbox', { name: 'البحث في الإعدادات' });
    await search.fill('دروب بوكس');
    const results = page.getByRole('navigation', { name: 'أقسام الإعدادات' });
    await expect(results.getByText('Dropbox وGoogle Drive والمجلد المشترك وجسر مدار')).toBeVisible();
    await search.press('Enter');
    const confirmation = page.getByRole('alertdialog');
    await expect(confirmation).toBeVisible();
    const stay = confirmation.getByRole('button', { name: 'البقاء في القسم', exact: true });
    await expect(stay).toBeVisible();
    await stay.click();
    await expect(search).toHaveValue('دروب بوكس');
    await expect(station).toHaveValue('اسم قيد التحرير');
    await search.press('Enter');
    await confirmation.getByRole('button', { name: 'تجاهل التغييرات' }).click();
    await expect(search).toHaveValue('');
    await expect(page.getByRole('group', { name: 'محتوى قسم التخزين', exact: true })).toBeFocused();
    await search.fill('اسم بلا مطابق ثخثخثخ');
    await expect(results.getByRole('status')).toContainText('لا توجد إعدادات مطابقة');
    await search.press('Escape');
    await expect(search).toHaveValue('');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally { await close(); }
});

test('settings detail links open their panels by keyboard without changing section', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await page.goto('/settings');
    await openSettingsSection(page, 'الأخبار والتحرير');
    const menu = page.getByRole('navigation', { name: 'الانتقال داخل القسم' });
    await menu.getByRole('button', { name: 'قاموس النطق', exact: true }).press('Enter');
    await expect(page.locator('#settings-panel-pronunciation')).toBeFocused();
    await expect(page.getByRole('heading', { name: 'قاموس النطق', exact: true })).toBeInViewport();
    await expect(page.getByRole('combobox', { name: 'قسم الإعدادات' })).toHaveValue('editorial');
    await openSettingsSection(page, 'البيانات');
    await menu.getByRole('button', { name: 'البيانات التجريبية', exact: true }).press('Enter');
    await expect(page.getByTestId('demo-data-card')).toBeInViewport();
  } finally { await close(); }
});

test('graphics connection edits survive cancelling a station switch', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    await page.goto('/settings');
    await openSettingsSection(page, 'إدارة الجرافيك');
    const panel = page.getByRole('group', { name: 'محتوى قسم إدارة الجرافيك' });
    const stations = panel.getByRole('combobox', { name: 'المحطة', exact: true });
    const before = await stations.inputValue();
    const next = await stations.locator('option').evaluateAll((options, current) =>
      options.map(option => (option as HTMLOptionElement).value).find(value => value !== current), before);
    expect(next).toBeTruthy();
    const address = panel.getByRole('textbox', { name: /عنوان الجسر عبر HTTPS/ });
    await address.fill('https://graphics.example.com');
    await stations.selectOption(next!);
    const confirmation = page.getByRole('alertdialog', { name: 'إعدادات محطة غير محفوظة' });
    await confirmation.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(stations).toHaveValue(before);
    await expect(address).toHaveValue('https://graphics.example.com');
    await stations.selectOption(next!);
    await confirmation.getByRole('button', { name: 'تجاهل التغييرات', exact: true }).click();
    await expect(stations).toHaveValue(next!);
    await expect(address).not.toHaveValue('https://graphics.example.com');
  } finally { await close(); }
});

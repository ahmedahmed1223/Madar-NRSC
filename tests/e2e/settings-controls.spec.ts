import { expect, test } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

test('a station settings draft from before palettes recovers and can be discarded', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  await openNav(page, 'الإعدادات');
  await page.getByRole('button', { name: /المؤسسة والفريق/ }).click();
  const before = await page.locator('#station-name-input').inputValue();
  await page.locator('#station-name-input').fill('مسودة إعدادات غير محفوظة');
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find(item => item.startsWith('madar-form-draft:v1:settings:'));
    if (!key) throw new Error('Expected a station settings recovery draft');
    const draft = JSON.parse(localStorage.getItem(key)!);
    delete draft.value.colorPalette;
    localStorage.setItem(key, JSON.stringify(draft));
  });
  page.removeAllListeners('dialog');
  page.on('dialog', dialog => void dialog.accept());
  await page.reload();
  await expect(page.locator('#station-name-input')).toHaveValue('مسودة إعدادات غير محفوظة');
  await page.getByRole('button', { name: 'إلغاء التغييرات', exact: true }).click();
  await expect(page.locator('#station-name-input')).toHaveValue(before);
  await close();
});

test('settings sections fit desktop and mobile and device preferences apply', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  await openNav(page, 'الإعدادات');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const header = page.locator('header').filter({ has: page.getByRole('heading', { name: 'الإعدادات', exact: true }) });
    const tabs = header.getByRole('tablist', { name: 'أقسام الإعدادات' });
    await expect(tabs.getByRole('tab', { name: 'الإعدادات العامة' })).toHaveAttribute('aria-selected', 'true');
    await expect(tabs.getByRole('tab', { name: 'النسخ الاحتياطي وقاعدة البيانات' })).toBeVisible();
    if (width === 1440) {
      const title = await header.getByRole('heading', { name: 'الإعدادات', exact: true }).boundingBox();
      const actions = await tabs.boundingBox();
      expect(actions!.x + actions!.width).toBeLessThanOrEqual(title!.x);
    }
    for (const section of ['المؤسسة والفريق', 'الأخبار والتحرير', 'تفضيلات هذا الجهاز', 'حالة النظام']) {
      await openSettingsSection(page, section);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
    await expect(page.getByText('جارٍ قراءة الحالة...')).not.toBeVisible();
    await expect(page.getByText('قاعدة البيانات', { exact: true })).toBeVisible();
    await openSettingsSection(page, 'المؤسسة والفريق');
    await page.screenshot({ path: `test-results/settings-${width}.png`, fullPage: true });
    if (width === 390) {
      const search = page.getByRole('searchbox', { name: 'البحث في الإعدادات' });
      await search.fill('العاجل');
      await page.getByRole('navigation', { name: 'أقسام الإعدادات' }).getByRole('button', { name: 'الأخبار والتحرير' }).click();
      await expect(page.getByRole('combobox', { name: 'قسم الإعدادات' })).toHaveValue('editorial');
    }
  }
  await openSettingsSection(page, 'تفضيلات هذا الجهاز');
  await page.getByLabel('المظهر', { exact: true }).selectOption('dark');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.getByLabel('تقليل الحركة', { exact: true }).check();
  await page.getByText('معاينة ملف القراءة على هذا الجهاز').click();
  await expect(page.getByLabel('معاينة المحرر')).toBeVisible();
  await page.getByText('تطبيق الملف على هذا الجهاز').click();
  await expect(page.locator('html')).toHaveAttribute('data-text-scale', 'larger');
  await page.evaluate(() => { document.documentElement.style.zoom = '2'; });
  await expect(page.getByLabel('معاينة المحرر')).toBeVisible();
  await page.getByLabel('ملف التفضيلات').selectOption('desk');
  await page.getByText('تطبيق الملف على هذا الجهاز').click();
  await expect(page.getByLabel('حجم الخط', { exact: true })).toHaveValue('compact');
  await expect(page.getByText('تطبيق الملف على هذا الجهاز')).toBeVisible();
  await page.getByLabel('ملف التفضيلات').selectOption('desk');
  await page.getByText('تطبيق الملف على هذا الجهاز').click();
  await expect(page.getByLabel('حجم الخط', { exact: true })).toHaveValue('compact');
  await expect(page.getByText('تطبيق الملف على هذا الجهاز')).toBeVisible();
  await page.getByLabel('ملف التفضيلات').selectOption('default');
  await page.getByText('تطبيق الملف على هذا الجهاز').click();
  await expect(page.getByLabel('حجم الخط', { exact: true })).toHaveValue('normal');
  await page.evaluate(() => { document.documentElement.style.zoom = ''; });
  await page.getByLabel('المظهر', { exact: true }).selectOption('light');
  await close();
});

test('an administrator can save one of the organization palettes and keep night mode', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'المؤسسة والفريق');
    const colors = page.getByRole('group', { name: 'ألوان الواجهة' });
    await expect(colors.getByRole('radio')).toHaveCount(4);
    await colors.getByRole('radio', { name: 'بنفسجي حبري' }).check();
    const accent = () => page.locator('html').evaluate(root => getComputedStyle(root).getPropertyValue('--color-blue-600').trim());
    const before = await accent();
    await page.getByRole('button', { name: 'حفظ الإعدادات العامة', exact: true }).click();
    await expect(page.getByText('تم حفظ إعدادات النظام وتطبيقها بنجاح على غرفة الأخبار ولوحة التحكم.', { exact: true })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-color-palette', 'violet');
    await expect.poll(accent).not.toBe(before);
    await page.reload();
    await expect(colors.getByRole('radio', { name: 'بنفسجي حبري' })).toBeChecked();
    await openSettingsSection(page, 'تفضيلات هذا الجهاز');
    await page.getByLabel('المظهر', { exact: true }).selectOption('dark');
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect(page.locator('html')).toHaveAttribute('data-color-palette', 'violet');
    const nightAccent = await accent();
    const defaultNightAccent = await page.locator('html').evaluate(root => {
      root.setAttribute('data-color-palette', 'petrol');
      const value = getComputedStyle(root).getPropertyValue('--color-blue-600').trim();
      root.setAttribute('data-color-palette', 'violet');
      return value;
    });
    expect(nightAccent).not.toBe(defaultNightAccent);
  } finally { await close(); }
});

test('an administrator and device user can switch between Modern, Classic and Midone UI styles across day and night modes', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'modern');
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'المؤسسة والفريق');
    const uiStyles = page.getByRole('group', { name: 'نمط الواجهة' });
    await expect(uiStyles.getByRole('radio')).toHaveCount(3);
    await expect(uiStyles.getByRole('radio', { name: /واجهة Midone/ })).toBeVisible();
    await expect(uiStyles.getByRole('radio', { name: /الواجهة الحديثة/ })).toBeChecked();
    await uiStyles.getByRole('radio', { name: /الواجهة الكلاسيكية/ }).check();
    await page.getByRole('button', { name: 'حفظ الإعدادات العامة', exact: true }).click();
    await expect(page.getByText('تم حفظ إعدادات النظام وتطبيقها بنجاح على غرفة الأخبار ولوحة التحكم.', { exact: true })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'classic');

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'classic');
    await expect(uiStyles.getByRole('radio', { name: /الواجهة الكلاسيكية/ })).toBeChecked();

    await openSettingsSection(page, 'تفضيلات هذا الجهاز');
    const uiStyleSelect = page.getByLabel('نمط الواجهة', { exact: true });
    await uiStyleSelect.selectOption('modern');
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'modern');
    await uiStyleSelect.selectOption('midone');
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'midone');
    await uiStyleSelect.selectOption('organization');
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'classic');

    await page.getByLabel('المظهر', { exact: true }).selectOption('dark');
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'classic');
    const darkSurface = await page.locator('html').evaluate(root => getComputedStyle(root).getPropertyValue('--color-slate-50').trim());
    expect(darkSurface).not.toContain('98.3%');
    await page.getByLabel('المظهر', { exact: true }).selectOption('light');

    await page.getByRole('button', { name: /^المظهر:/ }).click();
    const menu = page.getByRole('menu', { name: 'المظهر' });
    await menu.getByRole('group', { name: 'نمط الواجهة' }).getByRole('menuitemradio', { name: 'Midone', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'midone');
    await menu.getByRole('group', { name: 'نمط الواجهة' }).getByRole('menuitemradio', { name: 'الحديثة', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'modern');
  } finally { await close(); }
});

test('station timezone changes the clock and entered dates, and persists after reload', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  const reference = new Date();
  await page.clock.setFixedTime(reference);
  await openNav(page, 'الإعدادات');
  await page.getByRole('button', { name: /المؤسسة والفريق/ }).click();
  const timezone = page.getByLabel('المنطقة الزمنية', { exact: true });
  await expect(timezone).toHaveJSProperty('tagName', 'SELECT');
  await expect(timezone.locator('option[value="Europe/Istanbul"]')).toHaveCount(1);
  await expect(timezone.locator('option')).not.toHaveCount(0);
  await timezone.selectOption('Asia/Tokyo');
  await page.getByLabel('اعتماد توقيت المحطة لجميع الزملاء').check();
  await page.getByRole('button', { name: 'حفظ الإعدادات العامة', exact: true }).click();
  await page.getByRole('button', { name: 'اعتماد التوقيت', exact: true }).click();
  await expect(page.getByText('تم حفظ إعدادات النظام وتطبيقها بنجاح على غرفة الأخبار ولوحة التحكم.', { exact: true })).toBeVisible();
  await expect(page.getByRole('banner')).toContainText('بتوقيت المحطة');
  const hour = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Tokyo', hour: '2-digit', hourCycle: 'h23' }).format(reference);
  await expect(page.getByRole('banner')).toContainText(`${hour}:`);
  await page.reload();
  await expect(page.locator('#station-timezone-input')).toHaveValue('Asia/Tokyo');
  await page.setViewportSize({ width: 390, height: 844 });
  const closeMenu = page.getByTitle('إغلاق القائمة', { exact: true });
  const navigationRail = page.locator('#workspace-navigation');
  if (await navigationRail.getAttribute('aria-hidden') !== 'true') await closeMenu.click();
  await expect(navigationRail).toHaveAttribute('aria-hidden', 'true');
  await expect.poll(async () => (await navigationRail.boundingBox())?.x ?? 390).toBeGreaterThanOrEqual(390);
  await timezone.scrollIntoViewIfNeeded();
  await timezone.selectOption('Europe/Istanbul');
  await expect(timezone).toHaveValue('Europe/Istanbul');
  await timezone.selectOption('Asia/Tokyo');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/timezone-mobile.png' });
  await page.goto('/news/new');
  await expect(page.locator('#news-event-date-input')).toHaveValue(new RegExp(`T${hour}:`));
  await close();
});

test('settings search opens editorial defaults and defaults reach new stories', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  await openNav(page, 'الإعدادات');
  await page.getByRole('searchbox', { name: 'البحث في الإعدادات' }).fill('العاجل');
  await page.getByRole('button', { name: /الأخبار والتحرير/ }).last().click();
  await page.getByLabel('أولوية الخبر الافتراضية').selectOption('HIGH');
  await page.getByLabel('مدة العاجل الافتراضية (ساعة)').fill('4');
  await page.getByRole('button', { name: 'حفظ الإعدادات العامة', exact: true }).click();
  await expect(page.getByText('تم حفظ إعدادات النظام وتطبيقها بنجاح على غرفة الأخبار ولوحة التحكم.', { exact: true })).toBeVisible();
  await page.goto('/news/new');
  await expect(page.locator('#news-priority-select')).toHaveValue('HIGH');
  await close();
});

test('rejected settings save keeps entered values and does not announce success', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  await openNav(page, 'الإعدادات');
  await openSettingsSection(page, 'المؤسسة والفريق');
  await page.locator('#station-name-input').fill('اسم لم يؤكد حفظه');
  const data = await (await page.request.get('/api/v1/data')).json();
  const row = data.collections.settings[0];
  await page.route('**/api/v1/data/sync', async route => {
    const ops = route.request().postDataJSON().ops;
    if (!ops.some((op: any) => op.c === 'settings')) return route.continue();
    await route.fulfill({ json: { results: ops.map((op: any) => ({ c: op.c, id: op.id, ok: false, code: 'CONFLICT', message: 'اختبار رفض الإعدادات', current: row })), rev: data.rev } });
  });
  await page.getByRole('button', { name: 'حفظ الإعدادات العامة', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'لم يؤكد الخادم' })).toBeVisible();
  await expect(page.locator('#station-name-input')).toHaveValue('اسم لم يؤكد حفظه');
  await expect(page.getByText('تم حفظ إعدادات النظام وتطبيقها بنجاح على غرفة الأخبار ولوحة التحكم.', { exact: true })).not.toBeVisible();
  await page.unroute('**/api/v1/data/sync');
  await page.locator('#station-name-input').fill('  اسم مؤكد بعد إعادة المحاولة  ');
  await page.getByRole('button', { name: 'حفظ الإعدادات العامة', exact: true }).click();
  const success = page.getByText('تم حفظ إعدادات النظام وتطبيقها بنجاح على غرفة الأخبار ولوحة التحكم.', { exact: true });
  await expect(success).toBeVisible();
  await expect(page.locator('#station-name-input')).toHaveValue('اسم مؤكد بعد إعادة المحاولة');
  await page.locator('#station-name-input').fill('تعديل تالٍ');
  await expect(success).not.toBeVisible();
  await close();
});

test('editorial settings stay local until save, cancel restores them and leaving warns', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const persisted = async () => {
    const response = await page.request.get('/api/v1/data');
    expect(response.ok()).toBe(true);
    return (await response.json()).collections.settings[0].d.editorialPublishing;
  };
  try {
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'الأخبار والتحرير');
    const stylebook = page.getByRole('region', { name: 'دليل الأسلوب والنشر الرقمي' });
    const tags = stylebook.getByLabel('الوسوم المفضلة لـ X وTelegram');
    const save = stylebook.getByRole('button', { name: 'حفظ دليل الأسلوب والوسوم' });
    const discard = stylebook.getByRole('button', { name: 'إلغاء التغييرات', exact: true });
    const originalTags = await tags.inputValue();
    const original = await persisted();
    await expect(save).toBeDisabled();
    await expect(discard).toBeDisabled();

    await tags.fill('#إعدادات_اختبار');
    await stylebook.getByRole('button', { name: 'إضافة قاعدة عبارة' }).click();
    await expect(stylebook.getByRole('status')).toHaveText('تغييرات غير محفوظة');
    expect(await persisted()).toEqual(original);
    await discard.click();
    await expect(tags).toHaveValue(originalTags);
    await expect(save).toBeDisabled();
    expect(await persisted()).toEqual(original);

    await tags.fill('#تغييرات_معلقة');
    await openSettingsSection(page, 'تفضيلات هذا الجهاز');
    const warning = page.getByRole('alertdialog', { name: 'تغييرات غير محفوظة' });
    await warning.getByRole('button', { name: 'البقاء في القسم' }).click();
    await expect(tags).toHaveValue('#تغييرات_معلقة');
    await openSettingsSection(page, 'تفضيلات هذا الجهاز');
    await warning.getByRole('button', { name: 'تجاهل التغييرات' }).click();
    await openSettingsSection(page, 'الأخبار والتحرير');
    await expect(tags).toHaveValue(originalTags);

    await tags.fill('#إعدادات_اختبار');
    await save.click();
    await expect(save).toBeDisabled();
    await expect.poll(async () => (await persisted())?.preferredTags).toEqual(['#إعدادات_اختبار']);
    await page.reload();
    await expect(tags).toHaveValue('#إعدادات_اختبار');
  } finally { await close(); }
});

test('cancelling a new category or source clears the input without creating a record', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await openNav(page, 'الإعدادات');
    const cases = [
      { section: 'تصنيفات الأخبار', input: '#new-cat-name-ar-input', cancel: 'إلغاء إضافة التصنيف', collection: 'categories' },
      { section: 'الوكالات والمصادر', input: '#new-source-name-input', cancel: 'إلغاء إضافة المصدر', collection: 'sources' },
    ];
    const confirmation = page.getByRole('alertdialog', { name: 'إلغاء الإضافة' });
    for (const item of cases) {
      await openSettingsSection(page, item.section);
      const input = page.locator(item.input);
      const cancel = page.getByRole('button', { name: item.cancel, exact: true });
      const label = `مسودة ${item.section}`;
      await input.fill(label);
      await cancel.click();
      await confirmation.getByRole('button', { name: 'البقاء', exact: true }).click();
      await expect(input).toHaveValue(label);
      await cancel.click();
      await confirmation.getByRole('button', { name: 'مسح البيانات', exact: true }).click();
      await expect(input).toHaveValue('');
      const { collections } = await (await page.request.get('/api/v1/data')).json();
      expect(collections[item.collection].every((row: { d: { nameAr?: string; name?: string } }) => (row.d.nameAr ?? row.d.name) !== label)).toBe(true);
    }
  } finally { await close(); }
});


test('organization Midone keeps the pinned 9.4 settings enum compatible across unrelated writes and reload', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'المؤسسة والفريق');
    const styles = page.getByRole('group', { name: 'نمط الواجهة' });
    const save = page.getByRole('button', { name: 'حفظ الإعدادات العامة', exact: true });
    const channel = page.getByLabel('اسم قناة البث', { exact: true });
    const originalChannel = await channel.inputValue();
    const raw = async () => page.evaluate(async () => {
      const response = await fetch('/api/v1/data');
      if (!response.ok) throw new Error('Settings readback failed');
      const data = await response.json();
      return data.collections.settings.find((row: { id: string }) => row.id === 'singleton').d;
    });
    const saved = async () => {
      await save.click();
      await expect(page.getByText('تم حفظ إعدادات النظام وتطبيقها بنجاح على غرفة الأخبار ولوحة التحكم.', { exact: true })).toBeVisible();
    };
    await styles.getByRole('radio', { name: /واجهة Midone/ }).check();
    await saved();
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'midone');
    expect(await raw()).toMatchObject({ uiStyle: 'modern', uiStyleExtension: 'midone' });
    await page.reload();
    await expect(styles.getByRole('radio', { name: /واجهة Midone/ })).toBeChecked();
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'midone');
    await channel.fill('QA release compatibility channel');
    await saved();
    expect(await raw()).toMatchObject({ primaryChannelName: 'QA release compatibility channel', uiStyle: 'modern', uiStyleExtension: 'midone' });
    await styles.getByRole('radio', { name: /الواجهة الكلاسيكية/ }).check();
    await channel.fill(originalChannel);
    await saved();
    expect(await raw()).toMatchObject({ primaryChannelName: originalChannel, uiStyle: 'classic', uiStyleExtension: null });
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'classic');
    await styles.getByRole('radio', { name: /الواجهة الحديثة/ }).check();
    await saved();
    expect(await raw()).toMatchObject({ uiStyle: 'modern', uiStyleExtension: null });
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'modern');
    expect(errors).toEqual([]);
  } finally { await close(); }
});

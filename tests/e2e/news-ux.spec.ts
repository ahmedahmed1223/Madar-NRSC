import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('news filters and bulk cancellation keep the workflow predictable', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv');
  await openNav(page, 'الأخبار');
  const search = page.getByRole('searchbox', { name: 'البحث في الأخبار' });
  await search.fill('القمة');
  await page.getByRole('button', { name: 'مسح البحث', exact: true }).click();
  await expect(search).toBeFocused();
  await page.getByRole('checkbox', { name: 'أخباري فقط' }).check();
  await expect(page.getByRole('checkbox', { name: 'أخباري فقط' })).toBeChecked();
  await page.getByRole('button', { name: 'إعادة تعيين الفلاتر' }).click();
  await expect(page.getByRole('checkbox', { name: 'أخباري فقط' })).not.toBeChecked();
  const pageSelection = page.locator('thead').getByRole('checkbox', { name: 'تحديد صفحة الأخبار' });
  const selectionBar = page.getByRole('group', { name: 'تحديد الأخبار', exact: true });
  await expect(selectionBar).toBeHidden();
  await pageSelection.check();
  await expect(selectionBar).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /^تحديد الخبر:/ }).last()).toBeChecked();
  await pageSelection.uncheck();
  await expect(selectionBar).toBeHidden();
  await page.getByRole('checkbox', { name: /^تحديد الخبر:/ }).first().click();
  await expect(pageSelection).toBeChecked({ indeterminate: true });
  const before = await (await page.request.get('/api/v1/data')).json();
  await page.getByRole('button', { name: 'حذف المحدد', exact: true }).click();
  const confirmation = page.getByRole('alertdialog');
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name: 'إلغاء', exact: true }).click();
  const after = await (await page.request.get('/api/v1/data')).json();
  expect(after.collections.news).toEqual(before.collections.news);
  await page.getByRole('button', { name: 'إلغاء تحديد الأخبار' }).click();
  await expect(page.getByRole('button', { name: 'حذف المحدد', exact: true })).toHaveCount(0);
  await close();
});

test('producer can see and switch all preparation steps on mobile and desktop', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'producer@akhbar.tv', { viewport: { width: 390, height: 844 } });
  await openNav(page, 'الحلقات');
  await page.getByRole('button', { name: /^فتح(?: مساحة العمل)?$/ }).last().click();
  const steps = page.getByRole('navigation', { name: 'خطوات إعداد الحلقة' });
  await expect(steps.getByRole('button')).toHaveCount(6);
  for (const button of await steps.getByRole('button').all()) {
    const rect = await button.boundingBox();
    expect(rect!.x).toBeGreaterThanOrEqual(0);
    expect(rect!.x + rect!.width).toBeLessThanOrEqual(391);
  }
  await steps.getByRole('button', { name: 'سكريبت المقدمة والأوتوكيو' }).click();
  await expect(steps.getByRole('button', { name: 'سكريبت المقدمة والأوتوكيو' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#intro-script-textarea')).toBeVisible();
  await page.screenshot({ path: 'test-results/producer-workspace-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(steps.getByRole('button', { name: 'سكريبت المقدمة والأوتوكيو' })).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/producer-workspace-desktop.png', fullPage: true });
  await close();
});

test('capture newsroom list and editor on desktop and mobile', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv');
  try {
    await openNav(page, 'الأخبار');
    await page.setViewportSize({ width: 1440, height: 900 });
    const firstPreview = page.getByRole('button', { name: 'معاينة وسجل التدقيق', exact: true }).first();
    await firstPreview.click();
    const preview = page.getByRole('complementary', { name: 'معاينة الخبر' });
    await expect(preview).toBeVisible();
    await expect(page.getByRole('table').first()).toBeVisible();
    await expect(preview).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(preview).toHaveCount(0);
    await expect(firstPreview).toBeFocused();
    const exportMenu = page.getByRole('button', { name: 'تصدير وطباعة', exact: true });
    const more = page.locator('button[aria-controls="news-more-actions"]');
    await expect(exportMenu).toBeVisible();
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await page.screenshot({ path: 'test-results/news-list-desktop.png' });
    await page.setViewportSize({ width: 390, height: 844 });
    const navigationRail = page.locator('#workspace-navigation');
    await expect(navigationRail).toHaveAttribute('aria-hidden', 'true');
    await expect.poll(async () => (await navigationRail.boundingBox())!.x).toBeGreaterThanOrEqual(390);
    await expect(page.getByRole('button', { name: 'حفظ الفلتر الحالي', exact: true })).toBeHidden();
    await expect(exportMenu).toBeHidden();
    await more.press('Enter');
    await expect(exportMenu).toBeVisible();
    await expect(page.getByRole('button', { name: 'نسخ رابط العرض الحالي' })).toBeVisible();
    const archive = page.getByRole('button', { name: 'الأرشيف القديم', exact: true });
    await expect(archive).toBeVisible();
    await archive.press('Escape');
    await expect(more).toBeFocused();
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await expect(exportMenu).toBeHidden();
    const row = page.locator('[data-news-id="nws-5"]');
    await expect(row).toBeVisible();
    expect((await page.locator('[data-news-id]').first().boundingBox())!.y).toBeLessThan(640);
    await row.getByTestId('news-preview-title').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.screenshot({ path: 'test-results/news-list-mobile.png' });
    await page.locator('[data-news-id="nws-5"]').getByRole('button', { name: 'تحرير الخبر' }).click();
    await expect(page.locator('#news-headline-input')).toBeVisible();
    expect((await page.locator('#news-headline-input').boundingBox())!.y).toBeLessThan(600);
    const assistant = page.locator('.aiw-launcher:not(.aiw-launcher-positioned)');
    await expect(assistant).toBeVisible();
    await expect.poll(async () => {
      const button = await assistant.boundingBox();
      const bar = await page.getByRole('toolbar', { name: 'إجراءات تحرير الخبر' }).boundingBox();
      return button && bar ? bar.y - button.y - button.height : -1;
    }).toBeGreaterThanOrEqual(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const tools = page.locator('details', { hasText: 'أدوات الخبر' });
    await expect(tools).not.toHaveAttribute('open');
    await tools.locator('summary').click();
    await expect(page.getByRole('button', { name: 'المساعد الذكي', exact: true })).toBeVisible();
    await tools.locator('summary').click();
    await page.screenshot({ path: 'test-results/news-editor-mobile.png' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: 'test-results/news-editor-desktop.png' });
    const review = page.getByRole('button', { name: 'إرسال للمراجعة والتدقيق', exact: true });
    if (await review.count()) {
      await review.press('Enter');
      const dialog = page.getByRole('dialog', { name: /نقل الخبر إلى/ });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByLabel('ملاحظات المراجعة (اختيارية)')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(review).toBeFocused();
    }
  } finally {
    await close();
  }
});


test('news writing focus keeps the draft and save controls while hiding secondary metadata', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 1280, height: 720 } });
  try {
    await openNav(page, 'الأخبار');
    await page.locator('[data-news-id="nws-5"]').getByRole('button', { name: 'تحرير الخبر' }).click();
    const headline = page.locator('#news-headline-input');
    const original = await headline.inputValue();
    const toggle = page.getByRole('button', { name: 'وضع التركيز', exact: true });
    const metadata = page.getByText('البيانات الوصفية والتصنيف', { exact: true });
    const save = page.getByRole('toolbar', { name: 'إجراءات تحرير الخبر' }).getByRole('button', { name: /^حفظ/ }).first();
    await expect(metadata).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await headline.fill(original + ' مراجعة اختبارية');
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(metadata).toBeHidden();
    await expect(headline).toHaveValue(original + ' مراجعة اختبارية');
    for (const [width, height] of [[1280, 720], [1366, 768], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await expect(save).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(metadata).toBeVisible();
    await expect(headline).toHaveValue(original + ' مراجعة اختبارية');
  } finally {
    await close();
  }
});

test('news preview keeps keyboard focus through RTL desktop and phone reflow', async ({ browser }, testInfo) => {
  const { page, close, errors } = await signIn(browser, 'editor@akhbar.tv', {
    viewport: { width: 1440, height: 900 }, serviceWorkers: 'block',
  });
  try {
    await page.goto('/news');
    const workspace = page.locator('#app-main');
    const filters = page.locator('button[aria-controls="news-advanced-filters"]');
    const search = page.getByRole('searchbox', { name: 'البحث في الأخبار', exact: true });
    const row = page.locator('tr[data-news-id="nws-5"]');
    const title = row.getByTestId('news-preview-title');
    const preview = row.getByRole('button', { name: 'معاينة وسجل التدقيق', exact: true });
    const theme = page.getByRole('button', { name: /^المظهر:/ });
    await expect(title).toBeVisible();
    await theme.click();
    const themeMenu = page.getByRole('menu', { name: 'المظهر', exact: true });
    await themeMenu.getByRole('menuitemradio', { name: 'أكبر', exact: true }).click();
    await themeMenu.getByRole('menuitemcheckbox', { name: /تقليل الحركة/ }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('html')).toHaveAttribute('data-text-scale', 'larger');
    await expect(page.locator('html')).toHaveClass(/reduce-motion/);
    await filters.click();
    await expect(filters).toHaveAttribute('aria-expanded', 'true');

    const titleHeader = page.getByRole('columnheader', { name: 'عنوان الخبر والموضوع', exact: true });
    const titleGrip = page.getByRole('separator', { name: 'عرض عمود عنوان الخبر والموضوع' });
    await page.evaluate(() => document.fonts.ready);
    const defaultWidth = (await titleHeader.boundingBox())!.width;
    await titleGrip.press('Shift+ArrowLeft');
    await expect.poll(async () => (await titleHeader.boundingBox())!.width).toBeGreaterThan(defaultWidth + 24);
    await titleGrip.press('Home');
    await expect(titleGrip).toHaveAttribute('aria-valuetext', 'المقاس الافتراضي');
    await expect.poll(async () => Math.abs((await titleHeader.boundingBox())!.width - defaultWidth)).toBeLessThan(2);

    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await expect.poll(() => page.locator('html').evaluate(node => node.classList.contains('dark'))).toBe(colorScheme === 'dark');
      // 1152, 960 and 720 CSS pixels exercise the reflow widths of a 1440px desk at 125%, 150% and 200%.
      for (const [width, height] of [[1440, 900], [1152, 720], [960, 600], [720, 450], [390, 844]]) {
        await page.setViewportSize({ width, height });
        const geometry = await workspace.evaluate(root => ({
          direction: getComputedStyle(root).direction,
          pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          workspaceOverflow: root.scrollWidth - root.clientWidth,
        }));
        expect(geometry, colorScheme + ' at ' + width).toEqual({ direction: 'rtl', pageOverflow: 0, workspaceOverflow: 0 });
        for (const control of [search, filters]) {
          const box = (await control.boundingBox())!;
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width);
        }
      }

      await page.setViewportSize({ width: 1440, height: 900 });
      await preview.press('Enter');
      const panel = page.getByRole('complementary', { name: 'معاينة الخبر' });
      await expect(panel).toBeFocused();
      if (process.env.MADAR_WORKSPACE_SCREENSHOTS === 'true') {
        await page.screenshot({ path: testInfo.outputPath(colorScheme + '-desktop-news-preview.png'), animations: 'disabled' });
      }
      await page.setViewportSize({ width: 390, height: 844 });
      const dialog = page.getByRole('dialog');
      await expect(panel).toHaveCount(0);
      await expect(dialog).toBeVisible();
      const dismiss = dialog.getByRole('button', { name: 'إغلاق', exact: true });
      await expect(dismiss).toBeFocused();
      const dismissBox = (await dismiss.boundingBox())!;
      expect(Math.min(dismissBox.width, dismissBox.height)).toBeGreaterThanOrEqual(44);
      expect((await title.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      if (process.env.MADAR_WORKSPACE_SCREENSHOTS === 'true') {
        await page.screenshot({ path: testInfo.outputPath(colorScheme + '-phone-news-preview.png'), animations: 'disabled' });
      }
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(title).toBeFocused();
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
});

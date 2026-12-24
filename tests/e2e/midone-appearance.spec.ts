import { expect, test } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

test('Midone is an optional device appearance, persists, and never removes the original styles', async ({ browser }, info) => {
  test.setTimeout(180_000);
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 1366, height: 768 }, serviceWorkers: 'block',
  });
  const html = page.locator('html');
  const assertNoDocumentOverflow = async () => {
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(2);
  };
  try {
    await expect(html).toHaveAttribute('data-ui-style', 'modern');
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'تفضيلات هذا الجهاز');
    const select = page.getByLabel('نمط الواجهة', { exact: true });
    await expect(select.locator('option[value="midone"]')).toHaveCount(1);
    await select.selectOption('midone');
    await expect(html).toHaveAttribute('data-ui-style', 'midone');
    expect(await html.evaluate(root => getComputedStyle(root).getPropertyValue('--midone-ground').trim())).not.toBe('');
    await page.getByLabel('المظهر', { exact: true }).selectOption('light');
    await page.reload();
    await expect(html).toHaveAttribute('data-ui-style', 'midone');
    await openSettingsSection(page, 'تفضيلات هذا الجهاز');
    await expect(select).toHaveValue('midone');
    await page.screenshot({ path: info.outputPath('midone-settings.png') });
    await openNav(page, 'الأخبار');
    await expect(page.locator('[data-news-list]')).toBeVisible();
    const search = page.locator('#news-list-search-input');
    await expect(search).toBeVisible();
    await page.screenshot({ path: info.outputPath('midone-news-desktop.png') });
    await search.fill('نتيجةغيرموجودةللتحقق');
    await page.getByRole('button', { name: 'مسح البحث والفلاتر', exact: true }).click();
    await expect(search).toHaveValue('');
    for (const width of [768, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await assertNoDocumentOverflow();
      await expect(search).toBeVisible();
      if (width === 390) await page.screenshot({ path: info.outputPath('midone-news-mobile.png') });
    }
    await page.setViewportSize({ width: 1366, height: 768 });
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'تفضيلات هذا الجهاز');
    await page.getByLabel('المظهر', { exact: true }).selectOption('dark');
    await expect(html).toHaveClass(/dark/);
    await openNav(page, 'الأخبار');
    await expect(page.locator('[data-news-list]')).toBeVisible();
    await page.screenshot({ path: info.outputPath('midone-news-dark.png') });
    for (const route of ['/media', '/roster', '/episodes']) {
      await page.goto(route);
      await expect(html).toHaveAttribute('data-ui-style', 'midone');
      await expect(page.locator('#app-main')).toBeVisible();
      await expect(page.locator('.workspace-loading')).toHaveCount(0);
      await assertNoDocumentOverflow();
      await page.screenshot({ path: info.outputPath('midone-' + route.slice(1) + '-dark.png') });
      await page.setViewportSize({ width: 390, height: 844 });
      await assertNoDocumentOverflow();
      await page.setViewportSize({ width: 1366, height: 768 });
    }
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'تفضيلات هذا الجهاز');
    await select.selectOption('classic');
    await expect(html).toHaveAttribute('data-ui-style', 'classic');
    expect(await html.evaluate(root => getComputedStyle(root).getPropertyValue('--midone-ground').trim())).toBe('');
    await select.selectOption('modern');
    await expect(html).toHaveAttribute('data-ui-style', 'modern');
    expect(await html.evaluate(root => getComputedStyle(root).getPropertyValue('--midone-ground').trim())).toBe('');
    await page.reload();
    await expect(html).toHaveAttribute('data-ui-style', 'modern');
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('Midone tab overflow picker opens the original authorized record and is absent from Modern', async ({ browser }, info) => {
  test.setTimeout(120_000);
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1366, height: 768 }, serviceWorkers: 'block' });
  try {
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'تفضيلات هذا الجهاز');
    await page.getByLabel('نمط الواجهة', { exact: true }).selectOption('midone');
    const titles: string[] = [];
    const routes: string[] = [];
    for (const index of [0, 1, 2, 3]) {
      await openNav(page, 'الأخبار');
      await page.locator('button[title="تحرير الخبر"]').nth(index).click();
      const title = page.locator('#news-headline-input');
      await expect(title).not.toHaveValue('');
      titles.push(await title.inputValue());
      routes.push(new URL(page.url()).pathname);
    }
    const bar = page.getByRole('navigation', { name: 'تبويبات مساحة العمل' });
    const picker = bar.getByRole('combobox', { name: 'الانتقال إلى تبويب مفتوح' });
    await expect(picker).toBeVisible();
    await picker.selectOption({ label: titles[0] });
    await expect(page).toHaveURL(new RegExp(routes[0] + '$'));
    await expect(bar.getByRole('button', { name: titles[0], exact: true })).toHaveAttribute('aria-current', 'page');
    await page.screenshot({ path: info.outputPath('midone-workspace-tabs.png') });
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'تفضيلات هذا الجهاز');
    await page.getByLabel('نمط الواجهة', { exact: true }).selectOption('modern');
    await expect(picker).toHaveCount(0);
    await expect(bar.getByRole('button', { name: titles[0], exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
});

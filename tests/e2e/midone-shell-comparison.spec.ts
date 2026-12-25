import { expect, test } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

test('Midone has a distinct editorial workspace while preserving the same news records, actions and broadcast shell', async ({ browser }, info) => {
  test.setTimeout(180_000);
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block',
  });
  const changeStyle = async (style: 'modern' | 'midone') => {
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'تفضيلات هذا الجهاز');
    await page.getByLabel('نمط الواجهة', { exact: true }).selectOption(style);
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', style);
  };
  const snapshot = async () => {
    await expect(page.locator('#workspace-navigation')).toBeVisible();
    await expect(page.locator('.app-scroll')).toBeVisible();
    await expect(page.locator('.workspace-loading')).toHaveCount(0);
    return page.evaluate(() => {
    const rail = document.querySelector('#workspace-navigation')!;
    const scroller = document.querySelector('.app-scroll')!;
    const rb = rail.getBoundingClientRect();
    const sb = scroller.getBoundingClientRect();
    return {
      railRadius: getComputedStyle(rail).borderRadius,
      railTop: Math.round(rb.top), workTop: Math.round(sb.top),
      navSelected: rail.querySelector('.nav-item[aria-current="page"]')?.textContent?.trim(),
      ids: Array.from(document.querySelectorAll('[data-news-list] tr[data-news-id]'), e => e.getAttribute('data-news-id')),
      palette: getComputedStyle(document.documentElement).getPropertyValue('--madar-signal-hue-offset').trim(),
    };
    });
  };
  try {
    await changeStyle('modern');
    await page.getByLabel('المظهر', { exact: true }).selectOption('light');
    for (const route of ['/', '/news', '/media', '/roster']) {
      await page.goto(route);
      await expect(page.locator('#app-main')).toBeVisible();
      await expect(page.locator('.workspace-loading')).toHaveCount(0);
      if (route === '/news') await expect(page.locator('[data-news-list] tr[data-news-id]').first()).toBeVisible();
      if (route === '/media') await expect(page.getByRole('region', { name: 'مواد مكتبة الوسائط' })).toBeVisible();
      if (route === '/roster') await expect(page.getByRole('combobox', { name: 'القسم', exact: true })).toBeVisible();
      if (route === '/') await expect(page.locator('.midone-dashboard-metric-cell').first()).toBeVisible();
      await page.screenshot({ path: info.outputPath(`modern-${route.slice(1) || 'dashboard'}.png`) });
    }
    await page.goto('/news');
    await expect(page.locator('[data-news-list] tr[data-news-id]').first()).toBeVisible();
    const modern = await snapshot();
    expect(modern.ids.length).toBeGreaterThan(0);
    await page.goto('/on-air');
    await expect(page.locator('#app-main')).toHaveAttribute('data-layout', 'broadcast');
    const baselineAir = await snapshot();
    await changeStyle('midone');
    for (const route of ['/', '/news', '/media', '/roster']) {
      await page.goto(route);
      await expect(page.locator('#app-main')).toBeVisible();
      await expect(page.locator('.workspace-loading')).toHaveCount(0);
      if (route === '/news') await expect(page.locator('[data-news-list] tr[data-news-id]').first()).toBeVisible();
      if (route === '/media') await expect(page.getByRole('region', { name: 'مواد مكتبة الوسائط' })).toBeVisible();
      if (route === '/roster') await expect(page.getByRole('combobox', { name: 'القسم', exact: true })).toBeVisible();
      if (route === '/') await expect(page.locator('.midone-dashboard-metric-cell').first()).toBeVisible();
      await page.screenshot({ path: info.outputPath(`midone-${route.slice(1) || 'dashboard'}.png`) });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
    }
    await page.goto('/news');
    await expect(page.locator('[data-news-list] tr[data-news-id]').first()).toBeVisible();
    const midone = await snapshot();
    expect(midone.ids).toEqual(modern.ids);
    expect(midone.navSelected).toEqual(modern.navSelected);
    expect(midone.railRadius).not.toBe(modern.railRadius);
    expect(midone.railTop).toBeGreaterThan(modern.railTop);
    expect(midone.workTop).toBeGreaterThan(modern.workTop);
    expect(midone.palette).toBe('44');
    await page.setViewportSize({ width: 1920, height: 1080 });
    await expect.poll(() => page.locator('.workspace-topbar').evaluate(node => node.getBoundingClientRect().height)).toBeLessThanOrEqual(80);
    await page.screenshot({ path: info.outputPath('midone-news-wide.png') });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/on-air');
    await expect(page.locator('#app-main')).toHaveAttribute('data-layout', 'broadcast');
    const midoneAir = await snapshot();
    expect(midoneAir.palette).toEqual(baselineAir.palette);
    expect(midoneAir.railRadius).toEqual(baselineAir.railRadius);
    expect(midoneAir.workTop).toEqual(baselineAir.workTop);
    await page.goto('/news');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('[data-news-list]')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
    await page.screenshot({ path: info.outputPath('midone-news-mobile.png') });
    expect(errors).toEqual([]);
  } finally { await close(); }
});

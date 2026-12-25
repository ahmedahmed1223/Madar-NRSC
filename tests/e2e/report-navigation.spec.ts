import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('reports use one persistent scoped navigation with independent URLs, history and reload', async ({ browser }, info) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', {
    serviceWorkers: 'block',
    beforeNavigate: async p => { await p.addInitScript(() => localStorage.setItem('nrcs-ui-style', 'midone')); },
  });
  try {
    await openNav(page, 'التقارير');
    const nav = page.getByRole('navigation', { name: 'أقسام التقارير' });
    await expect(nav).toBeVisible();
    for (const [name, path, region] of [
      ['منشئ التقارير المخصصة', 'custom', 'منشئ التقارير المخصصة'],
      ['الرقابة والجودة', 'quality', 'الرقابة والجودة'],
      ['الموارد البشرية', 'hr', 'نطاق تقرير الموارد البشرية'],
    ]) {
      await nav.getByRole('button', { name, exact: true }).click();
      await expect(page).toHaveURL(new RegExp('/reports/' + path + '$'));
      await expect(nav.getByRole('button', { name, exact: true })).toHaveAttribute('aria-current', 'page');
      await expect(page.getByRole('region', { name: region, exact: true })).toBeVisible();
      await expect(nav).toBeVisible();
      await page.reload();
      await expect(nav.getByRole('button', { name, exact: true })).toHaveAttribute('aria-current', 'page');
    }
    await page.goBack();
    await expect(page).toHaveURL(/\/reports\/quality$/);
    await expect(nav.getByRole('button', { name: 'الرقابة والجودة', exact: true })).toHaveAttribute('aria-current', 'page');
    await page.goForward();
    await expect(page).toHaveURL(/\/reports\/hr$/);
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      await expect(nav.getByRole('button', { name: 'الموارد البشرية', exact: true })).toBeVisible();
      await page.screenshot({ path: info.outputPath('report-nav-' + width + '.png') });
    }
    for (const [name, path] of [['تقارير سجل العمل', 'work-log'], ['تقرير استخدام المحددات', 'work-focus']]) {
      await nav.getByRole('button', { name, exact: true }).click();
      await expect(page).toHaveURL(new RegExp('/reports/' + path + '$'));
      await expect(nav.getByRole('button', { name, exact: true })).toHaveAttribute('aria-current', 'page');
      await page.reload();
      await expect(nav.getByRole('button', { name, exact: true })).toHaveAttribute('aria-current', 'page');
    }
    await page.getByRole('button', { name: 'جدول الدوام والتغطية', exact: true }).click();
    await expect(page).toHaveURL(/\/roster$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/reports\/work-focus$/);
    await nav.getByRole('button', { name: 'نظرة عامة', exact: true }).click();
    await expect(page).toHaveURL(/\/reports$/);
    await expect(page.getByRole('heading', { name: 'التقارير', exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('direct restricted report links cannot expose report content or menu choices', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'trainee@akhbar.tv', { serviceWorkers: 'block' });
  try {
    for (const [path, name, region] of [['hr', 'الموارد البشرية', 'نطاق تقرير الموارد البشرية'], ['quality', 'الرقابة والجودة', 'الرقابة والجودة'], ['custom', 'منشئ التقارير المخصصة', 'منشئ التقارير المخصصة']]) {
      await page.goto('/reports/' + path);
      await expect(page.locator('#app-main')).toBeVisible();
      await expect(page.getByRole('region', { name: region, exact: true })).toHaveCount(0);
      await expect(page.getByRole('navigation', { name: 'أقسام التقارير' }).getByRole('button', { name, exact: true })).toHaveCount(0);
    }
  } finally { await close(); }
});

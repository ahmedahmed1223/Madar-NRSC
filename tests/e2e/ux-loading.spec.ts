import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';
import { visitScreen } from './ux-navigation';

async function hold(page: Page, url: string, fail = false) {
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(url, async route => {
    await gate;
    if (fail) await route.fulfill({ status: 503, json: { error: 'تعذّر تحميل البيانات التجريبية' } });
    else await route.continue();
  }, { times: 1 });
  return release;
}

test('work log distinguishes slow, failed and retried loads from empty results', async ({ browser }, info) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
    serviceWorkers: 'block', viewport: { width: 390, height: 844 },
    beforeNavigate: async page => { await page.addInitScript(() => localStorage.setItem('nrcs-theme', 'dark')); },
  });
  const releases: (() => void)[] = [];
  try {
    const open = await hold(page, '**/api/v1/work-log?metadataOnly=1');
    releases.push(open);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await visitScreen(page, '/work-log');
    const loading = page.locator('#app-main .loading-preview:not(.workspace-loading)').filter({ hasText: 'جارٍ تحميل سجل العمل' });
    await expect(loading).toBeVisible();
    await expect(loading).toHaveAttribute('aria-busy', 'true');
    await expect(loading.locator('[aria-hidden=true]').first()).toHaveCSS('animation-name', 'none');
    await expect(loading.locator('button,input,select')).toHaveCount(0);
    open();
    await expect(loading).toHaveCount(0);
    const fail = await hold(page, '**/api/v1/work-log/rows?*', true);
    releases.push(fail);
    await page.getByRole('tab', { name: 'الإنجازات السابقة' }).click();
    await expect(loading).toBeVisible();
    await loading.scrollIntoViewIfNeeded();
    await expect(page.getByText(/لا توجد أعمال تطابق/)).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('work-log-loading.png') });
    fail();
    const retry = page.getByRole('tabpanel', { name: 'الإنجازات السابقة' }).getByRole('button', { name: 'إعادة المحاولة' });
    await expect(retry).toBeVisible();
    await expect(loading).toHaveCount(0);
    const response = page.waitForResponse(r => r.url().includes('/api/v1/work-log/rows?') && r.ok());
    await retry.click();
    await response;
    await expect(loading).toHaveCount(0);
    await expect(retry).toHaveCount(0);
    const mine = await hold(page, '**/api/v1/work-log/mine?*');
    releases.push(mine);
    await page.getByRole('tab', { name: 'تقرير إنجازي' }).click();
    const report = page.locator('#app-main .loading-preview').filter({ hasText: 'جارٍ تحميل تقرير الإنجاز' });
    await expect(report).toBeVisible();
    await expect(report.locator(':scope > [aria-hidden=true]')).toHaveCount(3);
    mine();
    await expect(report).toHaveCount(0);
  } finally { for (const release of releases) release(); await close(); }
});

test('lazy release screen shows an accessible loading state until the chunk arrives', async ({ browser }, info) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', {
    serviceWorkers: 'block', viewport: { width: 1280, height: 720 },
  });
  const release = await hold(page, '**/WhatsNewView-*.js');
  try {
    await page.waitForLoadState('networkidle');
    await page.goto('/whats-new', { waitUntil: 'domcontentloaded' });
    const state = page.locator('#app-main .workspace-loading.loading-preview');
    await expect(state).toContainText('جارٍ تحميل ما الجديد');
    const row = state.locator(':scope > [aria-hidden=true]').first();
    await expect(row).toHaveCSS('animation-name', 'madar-loading-preview');
    await expect(row).toHaveCSS('opacity', '1');
    await page.screenshot({ path: info.outputPath('whats-new-loading.png') });
    release();
    await expect(page.locator('#app-main article')).toHaveCount(4);
    await expect(state).toHaveCount(0);
  } finally { release(); await close(); }
});

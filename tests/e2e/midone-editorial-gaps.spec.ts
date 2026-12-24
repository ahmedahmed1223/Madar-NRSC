import { expect, test, type Locator, type Page } from '@playwright/test';
import { signIn } from './helpers';

async function midoneNight(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('nrcs-ui-style', 'midone');
    localStorage.setItem('nrcs-theme', 'dark');
  });
}

async function checkFit(page: Page, surface: Locator) {
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(surface).toBeVisible();
    await expect.poll(() => surface.evaluate(node => Math.max(
      document.documentElement.scrollWidth - document.documentElement.clientWidth,
      node.scrollWidth - node.clientWidth,
    ))).toBeLessThanOrEqual(2);
  }
}

test('Midone producer uses shared form pages and existing episode preparation tabs in dark RTL', async ({ browser }, info) => {
  test.setTimeout(150_000);
  const account = await signIn(browser, 'producer@akhbar.tv', {
    serviceWorkers: 'block', viewport: { width: 390, height: 844 }, beforeNavigate: midoneNight,
  });
  const { page } = account;
  try {
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'midone');
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.goto('/programs');
    await expect(page.locator('.midone-toolbar')).toBeVisible();
    const add = page.getByRole('button', { name: 'إضافة برنامج جديد', exact: true });
    await add.click();
    const form = page.locator('.midone-form-page');
    await expect(form.locator('#program-name-input')).toBeVisible();
    await checkFit(page, form);
    await page.screenshot({ path: info.outputPath('midone-program-form-dark.png') });
    await form.getByRole('button', { name: 'رجوع', exact: true }).click();
    await expect(form).toHaveCount(0);
    // Edit nothing and leave the existing lock protocol intact.
    await page.goto('/episodes/ep-101?stage=script');
    const preparation = page.locator('[data-midone-preparation="true"]');
    const nav = page.getByRole('navigation', { name: 'خطوات إعداد الحلقة' });
    await expect(nav.getByRole('button', { name: 'سكريبت المقدمة والأوتوكيو' })).toHaveAttribute('aria-pressed', 'true');
    await expect(preparation.locator('.midone-episode-script')).toBeVisible();
    await checkFit(page, preparation.locator('.midone-episode-script'));
    await page.screenshot({ path: info.outputPath('midone-script-dark.png') });
    for (const stage of ['QUESTIONS', 'GUESTS', 'PLAN']) {
      await page.locator('#episode-tab-' + stage).click();
      await expect(page.locator('#episode-tab-' + stage)).toHaveAttribute('aria-pressed','true');
      await checkFit(page, nav);
    }
    await page.locator('#episode-tab-RUNDOWN').click();
    await expect(page.locator('#app-main')).toHaveAttribute('data-layout', 'broadcast');
    await expect(preparation).toHaveCount(0);
    expect(account.errors).toEqual([]);
  } finally { await account.close(); }
});

test('Midone administrator opens a non-live bulletin drawer on narrow dark screens', async ({ browser }, info) => {
  test.setTimeout(150_000);
  const account = await signIn(browser,'admin@akhbar.tv',{
    serviceWorkers:'block', viewport:{width:390,height:844}, beforeNavigate:midoneNight,
  });
  const { page } = account;
  try {
    await page.goto('/bulletins');
    const launch = page.getByRole('button',{name:'نشرة جديدة',exact:true});
    await launch.click();
    const drawer = page.getByRole('dialog',{name:'نشرة جديدة',exact:true});
    await expect(drawer.locator('#bulletin-title')).toBeVisible();
    const form = drawer.locator('.midone-form-page');
    await checkFit(page,form);
    await expect(drawer.getByRole('button',{name:'إنشاء وفتح الرانداون',exact:true})).toBeVisible();
    await page.screenshot({ path: info.outputPath('midone-bulletin-form-dark.png') });
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    expect(account.errors).toEqual([]);
  } finally { await account.close(); }
});

test('Midone editor uses the existing writing toolbar and AI composer without publishing or generating', async ({ browser }, info) => {
  test.setTimeout(120_000);
  const account = await signIn(browser, 'editor@akhbar.tv', {
    serviceWorkers: 'block', viewport: { width: 390, height: 844 }, beforeNavigate: midoneNight,
  });
  const { page } = account;
  try {
    await page.goto('/news/new');
    const editor = page.locator('.midone-news-editor');
    await expect(editor.locator('#news-headline-input')).toBeVisible();
    const toolbar = page.getByRole('toolbar',{name:'إجراءات تحرير الخبر'});
    await checkFit(page, editor.locator('.midone-editor-heading'));
    await expect(toolbar).toBeVisible();
    await page.setViewportSize({width:390,height:844});
    await expect(toolbar).toBeVisible();
    await page.screenshot({ path: info.outputPath('midone-news-editor-dark.png') });
    // Open the existing assistant, never enter a prompt or call a provider.
    await page.goto('/');
    const launcher = page.locator('.aiw-launcher');
    await expect(launcher).toBeVisible();
    await launcher.click();
    const dock = page.locator('.aiw-dock[aria-label="مساحة مساعد مدار"]');
    await expect(dock.locator('.aiw-composer')).toBeVisible();
    await checkFit(page, dock);
    await page.screenshot({ path: info.outputPath('midone-ai-composer-dark.png') });
    await page.keyboard.press('Escape');
    expect(account.errors).toEqual([]);
  } finally { await account.close(); }
});
import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('switching and refreshing keep separate headline and body drafts; discard removes only the active tab', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await openNav(page, 'الأخبار');
    await page.getByRole('button', { name: 'إنشاء خبر جديد', exact: true }).click();
    const shell = page.getByRole('navigation', { name: 'مسودات الأخبار المفتوحة' });
    const title = page.locator('#news-headline-input');
    const body = page.locator('#news-body-editor [contenteditable=true]');
    await page.evaluate(() => {
      const native = window.setTimeout.bind(window);
      window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
        native(handler, timeout === 400 ? 60_000 : timeout, ...args)) as typeof window.setTimeout;
    });
    await title.fill('أخبار المسودة الأولى');
    await body.fill('نص مستقل للخبر الأول');
    await shell.getByRole('button', { name: 'مسودة جديدة', exact: true }).click();
    await expect(title).toHaveValue('');
    await title.fill('أخبار المسودة الثانية');
    await body.fill('نص مستقل للخبر الثاني');
    await shell.getByRole('button', { name: 'مسودة 1', exact: true }).click();
    await expect(title).toHaveValue('أخبار المسودة الأولى');
    await expect(body).toHaveText('نص مستقل للخبر الأول');
    page.removeAllListeners('dialog');
    page.on('dialog', dialog => void dialog.accept());
    await page.reload();
    await expect(title).toHaveValue('أخبار المسودة الأولى');
    const currentTab = shell.getByRole('button', { name: 'مسودة 1', exact: true });
    await expect(currentTab).toHaveAttribute('aria-current', 'true');
    await page.getByRole('button', { name: 'إلغاء إنشاء الخبر', exact: true }).first().click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'إلغاء الإنشاء' }).click();
    await expect(shell.getByRole('button', { name: 'مسودة 2', exact: true })).toBeVisible();
    await shell.getByRole('button', { name: 'مسودة 2', exact: true }).click();
    await expect(title).toHaveValue('أخبار المسودة الثانية');
    await expect(body).toHaveText('نص مستقل للخبر الثاني');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    await close();
  }
});

test('an address copied from another account does not restore or initialize its draft', async ({ browser }) => {
  const owner = await signIn(browser, 'editor@akhbar.tv');
  const other = await signIn(browser, 'journalist@akhbar.tv');
  try {
    await openNav(owner.page, 'الأخبار');
    await owner.page.getByRole('button', { name: 'إنشاء خبر جديد', exact: true }).click();
    await expect(owner.page).toHaveURL(/draft=draft-/);
    const { pathname, search } = new URL(owner.page.url());
    const refs = await owner.page.evaluate(() => Object.entries(sessionStorage).filter(([key]) => key.startsWith('madar-news-workspace:')));
    await other.page.evaluate(entries => entries.forEach(([key, value]) => sessionStorage.setItem(key, value)), refs);
    await other.page.goto(pathname + search);
    await expect(other.page.getByText('هذه المسودة ليست مفتوحة هنا')).toBeVisible();
    await expect(other.page.locator('#news-headline-input')).toHaveCount(0);
    await expect(other.page.getByRole('navigation', { name: 'مسودات الأخبار المفتوحة' })).toHaveCount(0);
  } finally {
    await Promise.all([owner.close(), other.close()]);
  }
});

test('a delayed save writes just one story and leaves the other draft open', async ({ browser }) => {
  // The test owns the sync response. Do not let a service worker bypass page.route in WebKit.
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block' });
  let releaseSave = () => {};
  try {
    const original = 'حفظ المسودة المؤجل ' + Date.now();
    const other = 'مسودة شقيقة تبقى في مكانها';
    await openNav(page, 'الأخبار');
    await page.getByRole('button', { name: 'إنشاء خبر جديد', exact: true }).click();
    const shell = page.getByRole('navigation', { name: 'مسودات الأخبار المفتوحة' });
    const title = page.locator('#news-headline-input');
    const body = page.locator('#news-body-editor [contenteditable=true]');
    await title.fill(original);
    await body.fill('يسجل النظام الخبر الأول ويترك الثاني في المحرر.');
    await shell.getByRole('button', { name: 'مسودة جديدة', exact: true }).click();
    await title.fill(other);
    await shell.getByRole('button', { name: 'مسودة 1', exact: true }).click();
    await expect(title).toHaveValue(original);
    let wrote = () => {};
    const writing = new Promise<void>(resolve => { wrote = resolve; });
    const paused = new Promise<void>(resolve => { releaseSave = resolve; });
    await page.route('**/api/v1/data/sync', async route => {
      if (!route.request().postData()?.includes(original)) { await route.continue(); return; }
      const response = await route.fetch();
      wrote();
      await paused;
      await route.fulfill({ response });
    });
    await page.getByRole('button', { name: 'حفظ كمسودة', exact: true }).click();
    await writing;
    await shell.getByRole('button', { name: 'مسودة 2', exact: true }).click();
    await expect(shell.getByRole('button', { name: 'مسودة 1', exact: true })).toBeDisabled();
    await expect(title).toHaveValue(other);
    releaseSave();
    await expect(shell.getByRole('button', { name: 'مسودة 1', exact: true })).toHaveCount(0);
    await expect(title).toHaveValue(other);
    await expect.poll(async () => {
      const { collections } = await (await page.request.get('/api/v1/data')).json();
      return collections.news.filter((row: { d: { title: string } }) => row.d.title === original).length;
    }).toBe(1);
  } finally {
    releaseSave();
    await close();
  }
});

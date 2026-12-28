import { expect, test } from '@playwright/test';
import JSZip from 'jszip';
import { readFile } from 'node:fs/promises';
import { clickNav, signIn } from './helpers';

test('a presenter opens either catalog directly and downloads only the Windows binary and public site origin', async ({ browser }, info) => {
  const { page, errors, close } = await signIn(browser, 'presenter@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await clickNav(page, 'ملقّن مدار');
    await expect(page).toHaveURL(/\/prompter-control$/);
    await expect(page.getByRole('heading', { name: 'ملقّن مدار', exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('desktop.png') });
    for (const [kind, label] of [['bulletin', 'النشرات'], ['episode', 'الحلقات']]) {
      const [tab] = await Promise.all([page.waitForEvent('popup'), page.getByRole('link', { name: 'فتح قائمة ' + label }).click()]);
      await expect(tab.locator('#catalog')).toBeVisible();
      await expect(tab.locator('#kind')).toHaveValue(kind);
      expect(new URL(tab.url()).searchParams.get('catalog')).toBe(kind);
      await tab.close();
    }
    await page.setViewportSize({ width: 360, height: 800 });
    const windows = page.getByRole('button', { name: /تنزيل.*ويندوز/ });
    await expect(windows).toBeVisible();
    await page.screenshot({ path: info.outputPath('mobile.png'), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    const file = Buffer.alloc(128);
    file.write('MZ');
    file.writeUInt32LE(64, 60);
    file.write('PE', 64);
    await page.route('**/downloads/MadarPrompter.exe', route => route.fulfill({ contentType: 'application/octet-stream', body: file }));
    const [download] = await Promise.all([page.waitForEvent('download'), windows.click()]);
    expect(download.suggestedFilename()).toBe('MadarPrompter-Portable.zip');
    const archive = await JSZip.loadAsync(await readFile(await download.path()));
    expect(Object.keys(archive.files).sort()).toEqual(['MadarPrompter.exe', 'madar-origin.json']);
    expect(await archive.file('MadarPrompter.exe')!.async('nodebuffer')).toEqual(file);
    expect(JSON.parse(await archive.file('madar-origin.json')!.async('text'))).toEqual({ version: 1, origin: new URL(page.url()).origin });
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('the prompter offers installation of its own scoped web app, with instructions when a prompt is unavailable', async ({ page }) => {
  await page.goto('/prompter/index.html?install=1');
  const dialog = page.getByRole('dialog', { name: /تثبيت الملقّن/ });
  await expect(dialog).toBeVisible({ timeout: 2000 });
  await expect(dialog).toContainText('الشاشة الرئيسية');
  const manifest = await page.locator('link[rel=manifest]').evaluate((link: HTMLLinkElement) => link.href);
  const app = await (await page.request.get(manifest)).json();
  expect(new URL(app.start_url, manifest).pathname).toBe('/prompter/index.html');
  expect(new URL(app.scope, manifest).pathname).toBe('/prompter/');
  expect(new URL(app.id, manifest).pathname).toBe('/prompter/');
  for (const icon of app.icons) expect((await page.request.get(new URL(icon.src, manifest).href)).ok()).toBe(true);
  await page.evaluate(() => {
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: async () => { document.body.dataset.prompted = 'yes'; },
      userChoice: Promise.resolve({ outcome: 'dismissed' }),
    });
    window.dispatchEvent(event);
  });
  await dialog.getByRole('button', { name: 'تثبيت الملقّن', exact: true }).click();
  await expect(page.locator('body')).toHaveAttribute('data-prompted', 'yes');
  await expect(dialog).toContainText('لم يكتمل التثبيت');
  await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
  await expect(dialog).toContainText('تم تثبيت');
});

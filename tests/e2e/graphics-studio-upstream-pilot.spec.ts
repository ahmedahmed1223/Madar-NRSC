import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import path from 'node:path';

// Run only with the pinned, isolated Studio development build implementing the draft protocol.
// This proves editable drafts, not export, approval or broadcast.
test.skip(process.env.E2E_GRAPHICS_STUDIO_UPSTREAM !== 'true', 'Requires the isolated upstream Studio fixture');

test('real Studio layers survive saving to Madar and reopening from the library', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const site = process.env.E2E_OGRAF_SITE;
    if (site) {
      // Only transport is substituted. Load the real production build at a separate origin.
      await page.route('https://studio.madar.invalid/**', async route => {
        const pathname = new URL(route.request().url()).pathname;
        const file = path.resolve(site, pathname === '/' ? 'index.html' : '.' + pathname);
        if (!file.startsWith(path.resolve(site) + path.sep)) return route.abort();
        await route.fulfill({ path: file, headers: {
          'Content-Security-Policy': "default-src 'self'; connect-src 'none'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src blob: data:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'",
        } }).catch(() => route.abort());
      });
    }
    await page.goto('/media/graphics-studio');
    await page.getByRole('button', { name: site ? 'تصميم في OGraf Studio' : 'مسودة جرافيك جديدة' }).click({ timeout: 10000 });
    const editor = page.frameLocator('iframe[title="محرر OGraf Studio"]');
    await editor.getByRole('button', { name: 'Add Rectangle', exact: true }).click({ timeout: 10000 });
    const layers = editor.getByText(/Layer stack \(1\)/).first();
    await expect(layers).toBeVisible();
    await editor.getByRole('button', { name: 'File', exact: true }).click({ timeout: 10000 });
    await editor.getByRole('menuitem', { name: 'Save draft to Madar', exact: true }).click({ timeout: 10000 });
    await expect(editor.getByText('Draft saved to Madar', { exact: true })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'حُفظت المسودة في مدار.' })).toBeVisible();

    await page.reload();
    await page.getByRole('button', { name: /مراجعة 1$/ }).click({ timeout: 10000 });
    await expect(layers).toBeVisible();
    await expect(editor.getByRole('dialog', { name: 'Start creating' })).toBeHidden();
    await editor.getByRole('button', { name: 'Add Rectangle', exact: true }).click({ timeout: 10000 });
    await expect(editor.getByText(/Layer stack \(2\)/).first()).toBeVisible();
    if (site) {
      await page.getByRole('button', { name: 'ملء شاشة التصميم' }).click();
      await page.getByRole('button', { name: 'حفظ المشروع في مدار' }).click();
      await expect(page.getByRole('status').filter({ hasText: 'حُفظت المسودة في مدار.' })).toBeVisible();
      await page.getByRole('button', { name: 'العودة إلى مساحة العمل' }).click();
      await expect(editor.getByText(/Layer stack \(2\)/).first()).toBeVisible();
    } else {
      await editor.getByRole('button', { name: 'File', exact: true }).click({ timeout: 10000 });
      await editor.getByRole('menuitem', { name: 'Save draft to Madar', exact: true }).click({ timeout: 10000 });
    }
    await expect(page.getByRole('button', { name: /مراجعة 2$/ })).toBeVisible();
  } finally {
    await close();
  }
});

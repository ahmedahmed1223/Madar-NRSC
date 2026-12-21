import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import path from 'node:path';
import { readFile } from 'node:fs/promises';

// Run only with the pinned, isolated Studio development build implementing the draft protocol.
// This proves editable drafts, not export, approval or broadcast.
test.skip(process.env.E2E_GRAPHICS_STUDIO_UPSTREAM !== 'true', 'Requires the isolated upstream Studio fixture');

test('private Studio frame runs an Arabic in, update, out and replay with no playout connection', async ({ page, baseURL }) => {
  const site = process.env.E2E_OGRAF_SITE;
  test.skip(!site, 'Requires the compiled Studio adapter for this test origin');
  const origin = 'https://studio.madar.invalid';
  const source = await readFile('tests/fixtures/ograf-output-rehearsal/arabic-two-items.ogs', 'utf8');
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === baseURL && url.pathname === '/') return route.fulfill({
      contentType: 'text/html',
      body: '<iframe src="' + origin + '/" sandbox="allow-same-origin allow-scripts"></iframe>',
    });
    if (url.origin !== origin || !site) return route.abort();
    const file = path.resolve(site, url.pathname === '/' ? 'index.html' : '.' + url.pathname);
    if (!file.startsWith(path.resolve(site) + path.sep)) return route.abort();
    await route.fulfill({ path: file, headers: { 'Content-Security-Policy': "connect-src 'none'" } });
  });
  await page.goto('/');
  for (const action of ['prepare', 'in', 'update', 'out', 'in', 'out']) {
    const guest = action === 'update' ? 'غزة' : 'القدس';
    const ok = await page.evaluate(({ source, action, origin, guest }) => new Promise<boolean>(resolve => {
      const request = crypto.randomUUID();
      function receive(event: MessageEvent) {
        if (event.origin !== origin || event.source !== window.frames[0] || event.data?.request !== request) return;
        window.removeEventListener('message', receive);
        resolve(event.data.ok);
      }
      window.addEventListener('message', receive);
      window.frames[0].postMessage({ type: 'madar.ograf.preview.v1', action, request, nonce: 'test',
        source: action === 'prepare' ? source : undefined, data: { guest, role: 'تجربة' } }, origin);
    }), { source, action, origin, guest });
    expect(ok).toBe(true);
    if (action === 'in' || action === 'update') {
      await expect(page.frameLocator('iframe').getByText(guest, { exact: true }).first()).toBeAttached();
    }
  }
});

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
    if (site) await test.step('convert both saved layers to a separate editable Madar draft', async () => {
      await page.getByRole('button', { name: 'تحويل إلى قالب مدار' }).click();
      const dialog = page.getByRole('alertdialog');
      await expect(dialog).toContainText('سيُنقل 2 من طبقات المشهد الرئيسي');
      await dialog.getByRole('button', { name: 'فتح النسخة' }).click();
      const timeline = page.getByRole('list', { name: 'الطبقات من الأمام إلى الخلف' });
      await expect(timeline.getByRole('listitem')).toHaveCount(2);
      await page.getByRole('textbox', { name: 'اسم القالب' }).fill('نسخة محلية');
      await page.getByRole('button', { name: 'حفظ المسودة', exact: true }).click();
      await expect(page.getByRole('button', { name: 'نسخة محلية · مراجعة 1' })).toBeVisible();
      await page.reload();
      await page.getByRole('button', { name: /مراجعة 2$/ }).click();
      await expect(editor.getByText(/Layer stack \(2\)/).first()).toBeVisible();
      await page.getByRole('button', { name: 'نسخة محلية · مراجعة 1' }).click();
      await expect(timeline.getByRole('listitem')).toHaveCount(2);
    });
  } finally {
    await close();
  }
});

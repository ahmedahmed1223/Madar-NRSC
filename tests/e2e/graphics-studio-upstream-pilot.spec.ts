import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';

// Run only with the pinned, isolated Studio development build implementing the draft protocol.
// The ZIP test inspects the exported archive without executing it or sending it for approval.
test.skip(process.env.E2E_GRAPHICS_STUDIO_UPSTREAM !== 'true', 'Requires the isolated upstream Studio fixture');
const fixture = 'tests/fixtures/ograf-output-rehearsal/arabic-two-items.ogs';
const origin = 'https://studio.madar.invalid';

async function serveStudio(page: Page, site: string, madar = new URL(page.url()).origin) {
  // Only transport is substituted. Load the real production build at a separate origin.
  const nginx = await readFile('integrations/ograf-studio/nginx.conf', 'utf8');
  const csp = nginx.match(/add_header Content-Security-Policy "([^"]+)"/)?.[1];
  if (!csp?.includes('MADAR_ORIGIN')) throw new Error('Missing Studio security policy');
  await page.route(origin + '/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    const file = path.resolve(site, pathname === '/' ? 'index.html' : '.' + pathname);
    if (!file.startsWith(path.resolve(site) + path.sep)) return route.abort();
    await route.fulfill({ path: file, headers: {
      'Content-Security-Policy': csp.replace('MADAR_ORIGIN', madar),
    } }).catch(() => route.abort());
  });
}

async function openFile(page: Page, buffer: Buffer) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'فتح .ogs', exact: true }).click();
  await (await chooser).setFiles({ name: 'sample.ogs', mimeType: 'application/octet-stream', buffer });
  await page.getByRole('alertdialog').getByRole('button', { name: 'فتح المشروع', exact: true }).click();
}

async function download(page: Page, name: string, suffix: RegExp) {
  const rejected = page.getByRole('alert').filter({ hasText: /تعذّر تجهيز الحزمة|تعذّر تنزيل التصميم|انتهت مهلة التصدير/ });
  const [file] = await Promise.all([
    Promise.race([
      page.waitForEvent('download', { timeout: 55_000 }),
      rejected.waitFor({ timeout: 55_000 }).then(() => { throw new Error('Studio rejected ' + name); }),
    ]),
    page.getByRole('button', { name, exact: true }).click(),
  ]);
  expect(file.suggestedFilename()).toMatch(suffix);
  return readFile(await file.path());
}

test('private Studio frame runs an Arabic in, update, out and replay with no playout connection', async ({ page, baseURL }) => {
  const site = process.env.E2E_OGRAF_SITE;
  test.skip(!site, 'Requires the compiled Studio adapter for this test origin');
  const source = await readFile(fixture, 'utf8');
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === baseURL && url.pathname === '/') return route.fulfill({
      contentType: 'text/html',
      body: '<iframe src="' + origin + '/" sandbox="allow-same-origin allow-scripts"></iframe>',
    });
    return route.abort();
  });
  await serveStudio(page, site!, baseURL);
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

test('approved library image is inserted into the active Studio project as a new layer', async ({ browser }) => {
  const site = process.env.E2E_OGRAF_SITE;
  test.skip(!site, 'Requires the upstream build');
  const owner = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { collections } = await (await owner.page.request.get('/api/v1/data')).json();
    const user = collections.users.find((row: { id: string }) => row.id === 'usr-2');
    const update = await owner.page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: {
      ops: [{ c: 'users', id: user.id, op: 'upsert', baseV: user.v, d: {
        ...user.d, stationId: 'gaza', departmentId: 'newsroom',
        customPermissions: ['media.view', 'media.upload', 'media.graphics_design'],
      } }],
    } });
    expect((await update.json()).results).toMatchObject([{ ok: true }]);
  } finally { await owner.close(); }
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await serveStudio(page, site!);
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 96;
      canvas.height = 64;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#148657';
      context.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL().split(',')[1];
    });
    const headers = { 'X-NRCS-Client': 'web' };
    const upload = await page.request.post('/api/v1/media/upload', {
      headers: { ...headers, 'Content-Type': 'image/png', 'X-File-Name': 'design.png' },
      data: Buffer.from(png, 'base64'),
    });
    expect(upload.ok()).toBe(true);
    const { data } = await upload.json();
    const id = 'studio-source-' + Date.now();
    const title = 'صورة الاستوديو ' + id;
    const setup = await page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'media', op: 'upsert', id, d: { ...data, id, title, fileName: 'design.png', mediaType: 'IMAGE', tags: [] } },
    ] } });
    expect((await setup.json()).results[0]).toMatchObject({ ok: true });
    await page.goto('/media/graphics-studio');
    const editor = page.frameLocator('iframe[title="محرر OGraf Studio"]');
    await editor.getByRole('button', { name: 'Add Rectangle', exact: true }).click();
    await expect(editor.getByText(/Layer stack \(1\)/).first()).toBeVisible();
    await page.getByRole('button', { name: 'صورة أو فيديو من المكتبة' }).click();
    await page.getByRole('button', { name: new RegExp(title) }).click();
    await page.getByRole('button', { name: 'إضافة نسخة إلى التصميم' }).click();
    await expect(page.getByText('أُضيفت الصورة كطبقة في التصميم.')).toBeVisible();
    await expect(editor.getByText(/Layer stack \(2\)/).first()).toBeVisible();
  } finally { await close(); }
});

test('real Studio layers survive saving to Madar and reopening from the library', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const site = process.env.E2E_OGRAF_SITE;
    if (site) await serveStudio(page, site);
    await page.goto('/media/graphics-studio');
    const editor = page.frameLocator('iframe[title="محرر OGraf Studio"]');
    await expect(page.getByRole('button', { name: 'مسودة جرافيك جديدة' })).toBeEnabled();
    await expect(page.getByLabel('اسم القالب', { exact: true })).toHaveCount(0);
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
      await page.getByRole('button', { name: 'نسخة في OGraf Studio', exact: true }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'فتح النسخة' }).click();
      await expect(editor.getByText(/Layer stack \(2\)/).first()).toBeVisible();
      const independent = JSON.parse((await download(page, 'تنزيل المشروع', /\.ogs$/)).toString());
      expect(independent.name).toBe('نسخة محلية');
      expect(independent.compositions[0].layers.map((item: { element: {type: string} }) => item.element.type))
        .toEqual(['rectangle', 'rectangle']);
    });
  } finally {
    await close();
  }
});

test('opens and edits a real .ogs before saving and exports only the saved template as OGraf ZIP', async ({ browser }) => {
  test.setTimeout(100_000);
  const site = process.env.E2E_OGRAF_SITE;
  test.skip(!site, 'Needs the pinned adapter build');
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await serveStudio(page, site!);
    await page.goto('/media/graphics-studio');
    const data = await readFile(fixture);
    const original = JSON.parse(data.toString());
    await openFile(page, data);
    const editor = page.frameLocator('iframe[title="محرر OGraf Studio"]');
    const publish = page.getByRole('button', { name: 'تصدير OGraf ZIP', exact: true });
    await expect(editor.getByText('Layer stack (' + original.compositions[0].layers.length + ')').first()).toBeVisible();
    await expect(publish).toBeDisabled();
    await editor.getByRole('button', { name: 'Add Rectangle', exact: true }).click();
    await page.getByText('ألوان وخامات من ملف').click();
    const png = await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = c.height = 8;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#126489';
      ctx.fillRect(0, 0, 8, 8);
      return c.toDataURL().split(',')[1];
    });
    await page.getByLabel('مصدر الألوان والخامات').setInputFiles({ name: 'color.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await page.getByRole('button', { name: 'تطبيق اللون', exact: true }).click();
    const modified = JSON.parse((await download(page, 'تنزيل المشروع', /\.ogs$/)).toString());
    expect(modified.compositions[0].layers.at(-1).element).toMatchObject({ type: 'rectangle', fill: '#126489' });
    expect(modified.id).toBe(original.id);
    expect(modified.compositions[0].layers).toHaveLength(original.compositions[0].layers.length + 1);
    expect(modified.compositions[0].dataFields.map((field: {key:string}) => field.key)).toEqual(['guest', 'role']);
    await page.getByRole('button', { name: 'حفظ المشروع في مدار' }).click();
    await expect(publish).toBeEnabled();
    const bytes = await download(page, 'تصدير OGraf ZIP', /\.ograf\.zip$/);
    const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
    expect(await zip.file('main.js')?.async('string')).toBeTruthy();
    const manifests = zip.file(/\.ograf\.json$/);
    expect(manifests).toHaveLength(1);
    const manifest = JSON.parse(await manifests[0].async('string'));
    expect(manifest.name).toBe(original.name);
    const saved = await download(page, 'تنزيل المشروع', /-v1\.ogs$/);
    expect(JSON.parse(saved.toString()).compositions[0].layers).toEqual(modified.compositions[0].layers);
    await openFile(page, saved);
    await expect(editor.getByText('Layer stack (' + modified.compositions[0].layers.length + ')').first()).toBeVisible();
    await expect(publish).toBeDisabled();
  } finally { await close(); }
});

test('downloads, saves and reopens both members of a set and extracts only the active .ogs', async ({ browser }) => {
  const site = process.env.E2E_OGRAF_SITE;
  test.skip(!site, 'Needs the pinned adapter build');
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await serveStudio(page, site!);
    await page.goto('/media/graphics-studio');
    const zip = new JSZip();
    const project = JSON.parse(await readFile(fixture, 'utf8'));
    const templates = ['a', 'b'].map(id => {
      const name = 'القالب ' + id;
      const projectId = 'project-' + id;
      const text = JSON.stringify({ ...project, id: projectId, name });
      const source = 'templates/' + id + '.ogs';
      zip.file(source, text);
      return { name, id, projectId, source, sha256: createHash('sha256').update(text).digest('hex') };
    });
    zip.file('manifest.json', JSON.stringify({ format: 'ograf-template-set', schemaVersion: 5, outputLayer: 0,
      id: 'sample-set', name: 'مجموعة اختبار', activeTemplateId: 'b', templates, controls: [], assetSlots: [], assets: [] }));
    await openFile(page, await zip.generateAsync({ type: 'nodebuffer' }));
    const extract = page.getByRole('button', { name: 'استخراج القالب النشط', exact: true });
    await expect(extract).toBeEnabled();
    const save = page.getByRole('button', { name: 'حفظ المجموعة في مدار', exact: true });
    await expect(save).toBeEnabled();
    await expect(page.getByRole('button', { name: 'تصدير OGraf ZIP' })).toHaveCount(0);
    const active = JSON.parse((await download(page, 'استخراج القالب النشط', /\.ogs$/)).toString());
    expect(active.name).toBe('القالب b');
    const downloaded = await JSZip.loadAsync(await download(page, 'تنزيل المجموعة', /\.ogs$/), { checkCRC32: true });
    const set = JSON.parse(await downloaded.file('manifest.json')!.async('string'));
    expect(set.templates.map((row: {id: string}) => row.id)).toEqual(['a', 'b']);
    for (const { source, sha256, projectId } of set.templates) {
      const text = await downloaded.file(source)!.async('string');
      expect(createHash('sha256').update(text).digest('hex')).toBe(sha256);
      expect(JSON.parse(text).id).toBe(projectId);
    }
    await save.click();
    await expect(page.getByText('حُفظت المسودة في مدار.', { exact: true })).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: 'مجموعة اختبار · مراجعة 1' }).click();
    await expect(extract).toBeEnabled();
    await expect(page.getByRole('button', { name: 'تصدير OGraf ZIP' })).toHaveCount(0);
    const reloaded = await JSZip.loadAsync(await download(page, 'تنزيل المجموعة', /\.ogs$/), { checkCRC32: true });
    const manifest = JSON.parse(await reloaded.file('manifest.json')!.async('string'));
    expect(manifest.templates.map((row: { id: string }) => row.id)).toEqual(['a', 'b']);
    expect(manifest.activeTemplateId).toBe('b');
    expect(JSON.parse((await download(page, 'استخراج القالب النشط', /\.ogs$/)).toString()).name).toBe('القالب b');
  } finally { await close(); }
});

test('a large Arabic Studio file survives server storage, reloading and an autosaved edit', async ({ browser }) => {
  const site = process.env.E2E_OGRAF_SITE;
  test.skip(!site, 'Needs the pinned adapter build');
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await serveStudio(page, site!);
    await page.goto('/media/graphics-studio');
    const project = JSON.parse(await readFile(fixture, 'utf8'));
    project.name = 'تصميم كبير للاختبار';
    project.description = 'مادة تجريبية '.repeat(56000);
    const bytes = Buffer.from(JSON.stringify(project));
    expect(bytes.length).toBeGreaterThan(1024 * 1024);
    await openFile(page, bytes);
    const save = page.getByRole('button', { name: 'حفظ المشروع في مدار', exact: true });
    const response = page.waitForResponse(res => res.url().includes('/project?revision=0') && res.request().method() === 'PUT');
    await save.click();
    expect((await response).status()).toBe(200);
    await expect(page.getByText('حُفظت المسودة في مدار.', { exact: true })).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: project.name + ' · مراجعة 1' }).click();
    const editor = page.frameLocator('iframe[title="محرر OGraf Studio"]');
    await expect(editor.getByText('Layer stack (' + project.compositions[0].layers.length + ')').first()).toBeVisible();
    const original = JSON.parse((await download(page, 'تنزيل المشروع', /-v1\.ogs$/)).toString());
    expect(original.description === project.description).toBe(true);
    await editor.getByRole('button', { name: 'Add Rectangle', exact: true }).click();
    await expect(page.getByRole('button', { name: project.name + ' · مراجعة 2' })).toBeVisible({ timeout: 15000 });
    await page.reload();
    await page.getByRole('button', { name: project.name + ' · مراجعة 2' }).click();
    await expect(editor.getByText('Layer stack (' + (project.compositions[0].layers.length + 1) + ')').first()).toBeVisible();
    const modified = JSON.parse((await download(page, 'تنزيل المشروع', /-v2\.ogs$/)).toString());
    expect(modified.description === project.description).toBe(true);
    expect(modified.id).toBe(project.id);
  } finally { await close(); }
});

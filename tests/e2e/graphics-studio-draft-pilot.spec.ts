import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { signIn } from './helpers';

// Run this spec alone via run-isolated.mjs with E2E_GRAPHICS_STUDIO_PILOT=true,
// APP_URL=https://madar.invalid and MADAR_OGRAF_STUDIO_URL=https://studio.madar.invalid/.
// Only the cross-origin editor is simulated. Certification has its own approval pilot.
const studio = 'https://studio.madar.invalid/';
const drafts = '/api/v1/graphics-studio/drafts';
const title = 'شارة تجربة حفظ الجرافيك';
test.skip(process.env.E2E_GRAPHICS_STUDIO_PILOT !== 'true', 'Opt-in isolated Studio host seam');

async function downloadSaved(page: Page, name: string, expected: Buffer | string, extension = '.ogs') {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'تنزيل النسخة المحفوظة · ' + name, exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toContain(name);
  expect(download.suggestedFilename().endsWith('-v1' + extension)).toBe(true);
  expect((await readFile(await download.path())).equals(Buffer.from(expected))).toBe(true);
}

function studioFrame(expectedParent: string, mode: 'ready' | 'failed' | 'wrongNonce' | 'missFirst' | 'legacy' = 'ready') {
  return `<!doctype html><meta charset="utf-8"><label>اسم المشروع<input disabled></label>
    <button disabled>حفظ من الاستوديو</button><button id="switch">فتح مشروع آخر</button><output></output><script>
      const button = document.querySelector('button'), output = document.querySelector('output'), input = document.querySelector('input');
      const expectedParent = ${JSON.stringify(expectedParent)};
      let session, missed, oversize = false;
      const mode = ${JSON.stringify(mode)};
      let project = {id:'fixture',name:${JSON.stringify(title)},mainCompositionId:'main',compositions:[{id:'main'}]};
      window.addEventListener('message', event => {
        if (event.origin !== expectedParent || event.source !== parent) return;
        const message = event.data;
        if (message.type === 'madar.ograf.session.v1') {
          if (mode === 'legacy' && session) return;
          session = message;
          if (mode === 'missFirst') {
            // Simulate the parent posting before Studio has registered its receiver.
            // Keep a test-only record to detect retries that lose identity or transferred bytes.
            const signature = JSON.stringify([message.nonce, message.revision,
              message.projectBytes ? new TextDecoder().decode(message.projectBytes) : null]);
            if (!missed) { missed = signature; return; }
            if (missed !== signature) throw Error('Studio session changed while connecting');
          }
          if (mode === 'failed') {
            parent.postMessage({type:'madar.ograf.open-failed.v1', nonce:session.nonce}, expectedParent);
            return;
          }
          if (mode === 'wrongNonce') {
            parent.postMessage({type:'madar.ograf.ready.v1', nonce:'wrong-nonce', packageExport:true}, expectedParent);
            save();
            return;
          }
          if (message.projectBytes) {
            project = JSON.parse(new TextDecoder().decode(message.projectBytes));
            output.textContent = 'أعيد فتح: ' + project.name + ' — ' + message.revision;
          }
          input.value = project.name;
          input.disabled = button.disabled = false;
          if (mode === 'legacy') return;
          parent.postMessage({type:'madar.ograf.ready.v1', nonce:session.nonce, packageExport:true}, expectedParent);
        } else if (message.type === 'madar.ograf.save.v1' && message.nonce === session?.nonce) {
          save();
        } else if (message.type === 'madar.ograf.ack.v1' && message.nonce === session?.nonce) {
          output.textContent = message.ok ? 'تأكيد الخادم: ' + message.revision : 'لم تحفظ المسودة';
          if (message.ok) session.revision = message.revision;
        }
      });
      input.oninput = () => {
        project.name = input.value;
        parent.postMessage({type:'madar.ograf.changed.v1', nonce:session.nonce}, expectedParent);
      };
      function save() {
        const bytes = new TextEncoder().encode((oversize ? ' '.repeat(1024 * 1024) : '') + JSON.stringify(project)).buffer;
        oversize = false;
        parent.postMessage({type:'madar.ograf.artifact.v1',nonce:session.nonce,baseRevision:session.revision,
          kind:'project',fileName:'fixture.ogs',bytes}, expectedParent, [bytes]);
      }
      if (mode === 'legacy') {
        const wrong = document.createElement('button');
        wrong.textContent = 'تعديل بجلسة أخرى';
        wrong.onclick = () => parent.postMessage({type:'madar.ograf.changed.v1', nonce:'wrong-nonce'}, expectedParent);
        const large = document.createElement('button');
        large.textContent = 'تجاوز الحد';
        large.onclick = () => { oversize = true; };
        document.body.append(wrong, large);
      }
      button.onclick = save;
      document.getElementById('switch').onclick = () => {
        project.id = 'anotherProject';
        parent.postMessage({type:'madar.ograf.changed.v1', nonce:session.nonce}, expectedParent);
      };
      </script>`;
}

test('author saves in a sandboxed Studio frame, reopens the same revision and a peer cannot see it', async ({ browser }) => {
  const author = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const peer = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const config = await author.page.request.get(drafts);
    expect(config.status()).toBe(200);
    expect((await config.json()).studioUrl, 'Set MADAR_OGRAF_STUDIO_URL for this isolated run').toBe(studio);
    const body = studioFrame(new URL(author.page.url()).origin);
    await author.page.route(studio + '**', route => route.request().url() === studio
      ? route.fulfill({ contentType: 'text/html; charset=utf-8', body,
        headers: { 'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'" } })
      : route.abort());
    await author.page.goto('/media');
    await author.page.getByRole('link', { name: 'استوديو الجرافيك', exact: true }).click();
    await expect(author.page).toHaveURL(/\/media\/graphics-studio$/);
    const locator = author.page.locator('iframe[title="محرر OGraf Studio"]');
    await expect(locator).toHaveAttribute('src', studio);
    await expect(locator).toHaveAttribute('sandbox', 'allow-same-origin allow-scripts');
    await expect(author.page.getByRole('button', { name: 'تصميم في OGraf Studio' })).toHaveCount(0);
    await expect(author.page.getByLabel('اسم القالب', { exact: true })).toHaveCount(0);
    const editor = locator.contentFrame();
    await expect(editor.getByLabel('اسم المشروع')).toBeEnabled();
    await expect(author.page.getByRole('button', { name: 'حفظ المشروع في مدار' })).toBeEnabled();
    expect((await (await author.page.request.get(drafts)).json()).items).toEqual([]);
    await editor.getByRole('button', { name: 'حفظ من الاستوديو' }).click();
    await expect(editor.locator('output')).toHaveText('تأكيد الخادم: 1');
    await expect(author.page.getByRole('status').filter({ hasText: 'حُفظت المسودة في مدار.' })).toBeVisible();
    await author.page.reload();
    await author.page.getByRole('button', { name: title + ' · مراجعة 1' }).click();
    await expect(editor.locator('output')).toHaveText('أعيد فتح: ' + title + ' — 1');
    const renamed = title + ' المعدّلة';
    await editor.getByLabel('اسم المشروع').fill(renamed);
    await author.page.getByRole('button', { name: 'مسودة جرافيك جديدة' }).click();
    await author.page.getByRole('alertdialog').getByRole('button', { name: 'البقاء هنا' }).click();
    await expect(editor.getByLabel('اسم المشروع')).toHaveValue(renamed);
    await author.page.getByRole('button', { name: 'حفظ المشروع في مدار' }).click();
    await expect(editor.locator('output')).toHaveText('تأكيد الخادم: 2');
    await expect(author.page.getByRole('button', { name: renamed + ' · مراجعة 2' })).toBeVisible();
    const { items } = await (await author.page.request.get(drafts)).json();
    expect(items).toMatchObject([{ name: renamed, revision: 2 }]);
    const path = drafts + '/' + encodeURIComponent(items[0].id);
    const stored = await (await author.page.request.get(path)).json();
    expect(stored.revision).toBe(2);
    expect(JSON.parse(stored.source)).toMatchObject({ name: renamed, mainCompositionId: 'main' });
    await expect(author.page.getByRole('button', { name: 'إرسال المراجعة المحفوظة للتصديق' })).toHaveCount(0);
    await expect(author.page.getByRole('heading', { name: 'القوالب المعتمدة' })).toBeVisible();
    await expect(author.page.getByText('لا توجد قوالب معتمدة في نطاقك.')).toBeVisible();
    await peer.page.goto('/media/graphics-studio');
    await expect(peer.page.getByRole('button', { name: 'مسودة جرافيك جديدة' })).toBeEnabled();
    await expect(peer.page.getByRole('button', { name: /شارة تجربة حفظ الجرافيك/ })).toHaveCount(0);
    expect((await peer.page.request.get(path)).status()).toBe(404);
    const autoTitle = 'شارة الحفظ التلقائي';
    await editor.getByLabel('اسم المشروع').fill(autoTitle);
    await expect(editor.locator('output')).toHaveText('تأكيد الخادم: 3', { timeout: 12_000 });
    const latest = await (await author.page.request.get(path)).json();
    expect(latest).toMatchObject({ revision: 3, name: autoTitle });
    const remote = { ...JSON.parse(latest.source), name: 'حفظ من جهاز آخر' };
    const otherSave = await author.page.request.put(path, { headers: { 'X-NRCS-Client': 'web' },
      data: { revision: 3, source: JSON.stringify(remote) } });
    expect(otherSave.status()).toBe(200);
    const writes: string[] = [];
    author.page.on('request', request => {
      if (request.method() === 'PUT' && request.url().endsWith(path)) writes.push(request.url());
    });
    await editor.getByLabel('اسم المشروع').fill('تعديل محلي');
    await expect(author.page.getByRole('alert').filter({ hasText: 'حُفظت مراجعة أحدث' })).toBeVisible({ timeout: 12_000 });
    await expect(editor.locator('output')).toHaveText('لم تحفظ المسودة');
    await expect(editor.getByLabel('اسم المشروع')).toHaveValue('تعديل محلي');
    expect((await (await author.page.request.get(path)).json())).toMatchObject({ revision: 4, name: remote.name });
    expect(writes).toHaveLength(1);
    expect([...author.errors, ...peer.errors]).toEqual([]);
  } finally {
    await peer.close();
    await author.close();
  }
});

test('an unverified host cannot save, and retry restores the requested revision without converting earlier templates', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  try {
    const source = JSON.stringify({ name: 'قالب سابق', schemaVersion: 1, aspectRatio: '16:9',
      layers: [{ id: 'shape', kind: 'shape', color: '#ffffff', width: 320, height: 48, x: 10, y: 20, startMs: 0, endMs: 1000 }] });
    const saved = JSON.stringify({ id: 'saved', name: 'قالب جديد', mainCompositionId: 'scene', compositions: [{ id: 'scene' }] });
    for (const [id, project] of [['legacy', source], ['modern', saved]]) {
      const result = await page.request.put(drafts + '/' + id, { headers: { 'X-NRCS-Client': 'web' },
        data: { revision: 0, source: project } });
      expect(result.status()).toBe(200);
    }
    const writes: string[] = [];
    page.on('request', request => {
      if (request.method() === 'PUT' && request.url().includes(drafts)) writes.push(request.url());
    });
    const host = new URL(page.url()).origin;
    let mode: 'ready' | 'failed' | 'wrongNonce' = 'wrongNonce';
    await page.route(studio + '**', route => route.fulfill({
      contentType: 'text/html; charset=utf-8', body: studioFrame(host, mode),
    }));
    await page.goto('/media/graphics-studio');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const retry = button('إعادة الاتصال بالاستوديو');
    const editor = page.frameLocator('iframe[title="محرر OGraf Studio"]');
    await expect(page.getByText('جارٍ الاتصال بمحرّر OGraf Studio…')).toBeVisible();
    await expect(button('حفظ المشروع في مدار')).toBeDisabled();
    await expect(retry).toBeVisible({ timeout: 22_000 });
    expect(writes).toEqual([]);
    mode = 'ready';
    await retry.click();
    await expect(editor.getByLabel('اسم المشروع')).toBeEnabled();
    await expect(page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).resolves.toBeLessThanOrEqual(1);
    await button('قالب سابق · مراجعة 1').click();
    await expect(page.getByLabel('اسم القالب', { exact: true })).toHaveValue('قالب سابق');
    await expect(button('نسخة في OGraf Studio')).toBeEnabled();
    mode = 'failed';
    await button('قالب جديد · مراجعة 1').click();
    await expect(page.getByRole('alert').filter({ hasText: 'لم تُعدّل المسودة الأصلية' })).toBeVisible();
    await expect(button('حفظ المشروع في مدار')).toBeDisabled();
    await expect(button('فتح وضع التوافق')).toHaveCount(0);
    mode = 'ready';
    await retry.click();
    await expect(editor.locator('output')).toHaveText('أعيد فتح: قالب جديد — 1');
    await editor.getByRole('button', { name: 'فتح مشروع آخر' }).click();
    await button('حفظ المشروع في مدار').click();
    await expect(page.getByRole('alert').filter({ hasText: 'تغيّر المشروع داخل المصمّم' })).toBeVisible();
    await expect(editor.locator('output')).toHaveText('لم تحفظ المسودة');
    await button('مسودة جرافيك جديدة').click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'تبديل المسودة' }).click();
    await expect(editor.getByLabel('اسم المشروع')).toHaveValue(title);
    await page.getByText('القوالب السابقة', { exact: true }).click();
    await button('مسودة بالمحرّر السابق').click();
    await expect(page.getByLabel('اسم القالب', { exact: true })).toHaveValue('شارة تعريف');
    await button('مسودة جرافيك جديدة').click();
    await expect(editor.getByLabel('اسم المشروع')).toHaveValue(title);
    expect(writes).toEqual([]);
    expect((await (await page.request.get(drafts + '/legacy')).json()).source).toBe(source);
    expect((await (await page.request.get(drafts + '/modern')).json()).source).toBe(saved);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('a late Studio listener can recover the initial session and saved bytes without reloading or saving', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const source = JSON.stringify({ id: 'late', name: 'مشروع متأخر', mainCompositionId: 'scene', compositions: [{ id: 'scene' }] });
    const path = drafts + '/late-listener';
    const saved = await page.request.put(path, { headers: { 'X-NRCS-Client': 'web' }, data: { revision: 0, source } });
    expect(saved.status()).toBe(200);
    const writes: string[] = [];
    page.on('request', request => {
      if (request.method() === 'PUT' && request.url().includes(drafts)) writes.push(request.url());
    });
    const body = studioFrame(new URL(page.url()).origin, 'missFirst');
    await page.clock.install();
    let release: () => void;
    const loading = new Promise<void>(resolve => { release = resolve; });
    let loads = 0;
    await page.route(studio + '**', async route => {
      if (route.request().url() !== studio) return route.abort();
      loads++;
      await loading;
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body });
    });
    await page.goto('/media/graphics-studio', { waitUntil: 'domcontentloaded' });
    const optIn = page.getByRole('button', { name: 'فتح وضع التوافق' });
    try {
      await expect.poll(() => loads).toBe(1);
      await page.clock.fastForward(20_000);
      await expect(page.getByText('جارٍ الاتصال بمحرّر OGraf Studio…')).toBeVisible();
      await page.clock.fastForward(45_000);
      await expect(page.getByRole('alert').filter({ hasText: 'طال تحميل الاستوديو' })).toBeVisible();
      await expect(optIn).toHaveCount(0);
      await downloadSaved(page, 'مشروع متأخر', source);
      expect(loads).toBe(1);
    } finally { release!(); }
    const editor = page.frameLocator('iframe[title="محرر OGraf Studio"]');
    await expect(editor.getByLabel('اسم المشروع')).toBeEnabled();
    await expect(page.getByRole('button', { name: 'حفظ المشروع في مدار' })).toBeEnabled();
    await expect(optIn).toHaveCount(0);
    expect(loads).toBe(1);
    await page.getByRole('button', { name: 'مشروع متأخر · مراجعة 1' }).click();
    await expect(editor.locator('output')).toHaveText('أعيد فتح: مشروع متأخر — 1');
    await expect(editor.getByLabel('اسم المشروع')).toHaveValue('مشروع متأخر');
    expect(loads).toBe(2);
    expect(writes).toEqual([]);
    expect((await (await page.request.get(path)).json()).source).toBe(source);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('private saved projects and sets download with Studio disabled without replacing unsaved work', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const headers = { 'X-NRCS-Client': 'web' };
  const settings = '/api/v1/graphics-studio/settings';
  const initial = await (await page.request.get(settings)).json();
  const configure = (enabled: boolean, revision: number) => page.request.put(settings, { headers, data: {
    revision, enabled, certificationEnabled: false, studioUrl: studio,
  } });
  let disabledRevision: number | undefined;
  try {
    const small = JSON.stringify({ id: 'recover', name: 'المشروع المحفوظ', mainCompositionId: 'one', compositions: [{ id: 'one' }] });
    const large = Buffer.from(JSON.stringify({ ...JSON.parse(small), name: 'المشروع الكبير', media: 'A'.repeat(1024 * 1024) }));
    const native = JSON.stringify({ name: 'قالب الأرشيف', schemaVersion: 1, aspectRatio: '16:9',
      layers: [{ id: 'shape', kind: 'shape', color: '#ffffff', width: 320, height: 48, x: 10, y: 20, startMs: 0, endMs: 1000 }] });
    const zip = new JSZip();
    const templatePath = 'templates/one.ogs';
    zip.file(templatePath, small);
    zip.file('manifest.json', JSON.stringify({ format: 'ograf-template-set', schemaVersion: 6,
      id: 'recover-set', name: 'مجموعة التغطية', controls: [], assetSlots: [], assets: [], activeTemplateId: 'one',
      templates: [{ id: 'one', name: 'المشروع المحفوظ', source: templatePath, projectId: 'recover',
        sha256: createHash('sha256').update(small).digest('hex') }] }));
    const set = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    for (const [id, source] of [['small', small], ['native', native]]) {
      const result = await page.request.put(drafts + '/recover-' + id, { headers, data: { revision: 0, source } });
      expect(result.status(), await result.text()).toBe(200);
    }
    for (const [id, data] of [['large', large], ['set', set]] as const) {
      const result = await page.request.put(drafts + '/recover-' + id + '/project?revision=0', {
        headers: { ...headers, 'Content-Type': 'application/octet-stream' }, data,
      });
      expect(result.status(), await result.text()).toBe(200);
    }
    const off = await configure(false, initial.revision);
    expect(off.status(), await off.text()).toBe(200);
    disabledRevision = (await off.json()).revision;
    const writes: string[] = [];
    page.on('request', request => {
      if (request.method() !== 'GET' && request.url().includes(drafts)) writes.push(request.url());
    });
    await page.goto('/media/graphics-studio');
    const name = page.getByLabel('اسم القالب', { exact: true });
    await name.fill('عمل محلي لم أحفظه');
    await expect(page.getByRole('button', { name: 'تنزيل النسخة المحفوظة · المشروع المحفوظ', exact: true })).toBeVisible({ timeout: 4_000 });
    await downloadSaved(page, 'المشروع المحفوظ', small);
    await downloadSaved(page, 'المشروع الكبير', large);
    await downloadSaved(page, 'مجموعة التغطية', set);
    await downloadSaved(page, 'قالب الأرشيف', native, '.madar.json');
    const changed = await page.request.put(drafts + '/recover-small', { headers, data: { revision: 1, source: small } });
    expect(changed.status()).toBe(200);
    const extra: string[] = [];
    page.on('download', file => extra.push(file.suggestedFilename()));
    await page.getByRole('button', { name: 'تنزيل النسخة المحفوظة · المشروع المحفوظ', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'تغيّرت مراجعة المسودة' })).toBeVisible();
    await expect(page.locator('iframe[title="محرر OGraf Studio"]')).toHaveCount(0);
    await expect(name).toHaveValue('عمل محلي لم أحفظه');
    expect([...extra, ...writes, ...errors]).toEqual([]);
  } finally {
    if (disabledRevision !== undefined) await configure(initial.enabled, disabledRevision);
    await close();
  }
});

test('legacy Studio needs operator opt-in and an authenticated change before a bounded manual save', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const body = studioFrame(new URL(page.url()).origin, 'legacy');
    await page.clock.install();
    let loads = 0;
    await page.route(studio + '**', route => {
      if (route.request().url() !== studio) return route.abort();
      loads++;
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body });
    });
    const writes: string[] = [];
    page.on('request', request => {
      if (request.method() === 'PUT' && request.url().includes(drafts)) writes.push(request.url());
    });
    await page.goto('/media/graphics-studio');
    const frame = page.locator('iframe[title="محرر OGraf Studio"]');
    const editor = frame.contentFrame();
    const optIn = page.getByRole('button', { name: 'فتح وضع التوافق', exact: true });
    const save = page.getByRole('button', { name: 'حفظ المشروع في مدار', exact: true });
    await expect(editor.getByLabel('اسم المشروع')).toBeEnabled();
    await expect(frame).toBeHidden();
    await expect(save).toBeDisabled();
    await expect(optIn).toHaveCount(0);
    await page.clock.fastForward(16_000);
    await expect(optIn).toBeVisible();
    await optIn.click();
    await expect(frame).toBeVisible();
    expect(loads).toBe(1);
    await expect(save).toBeDisabled();
    await editor.getByRole('button', { name: 'تعديل بجلسة أخرى' }).click();
    await editor.getByRole('button', { name: 'حفظ من الاستوديو' }).click();
    await expect(save).toBeDisabled();
    await editor.getByLabel('اسم المشروع').fill('حفظ يدوي متوافق');
    await expect(save).toBeEnabled();
    expect(writes).toEqual([]);
    const exportZip = page.getByRole('button', { name: 'تصدير OGraf ZIP' });
    await expect(exportZip).toBeDisabled();
    await save.click();
    await expect(editor.locator('output')).toHaveText('تأكيد الخادم: 1');
    expect(writes).toHaveLength(1);
    await expect(exportZip).toBeDisabled();
    const path = writes[0];
    const stored = await (await page.request.get(path)).json();
    expect(stored.revision).toBe(1);
    expect(JSON.parse(stored.source).name).toBe('حفظ يدوي متوافق');
    await editor.getByLabel('اسم المشروع').fill('تعديل بلا حفظ تلقائي');
    await expect(save).toBeEnabled();
    // Exercise the normal five-second autosave window on an existing revision.
    await page.clock.fastForward(6000);
    expect(writes).toHaveLength(1);
    await editor.getByRole('button', { name: 'تجاوز الحد' }).click();
    await save.click();
    await expect(editor.locator('output')).toHaveText('لم تحفظ المسودة');
    expect(writes).toHaveLength(1);
    expect((await (await page.request.get(path)).json()).source).toBe(stored.source);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

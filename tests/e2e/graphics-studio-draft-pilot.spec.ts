import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

// Run this spec alone via run-isolated.mjs with E2E_GRAPHICS_STUDIO_PILOT=true,
// APP_URL=https://madar.invalid and MADAR_OGRAF_STUDIO_URL=https://studio.madar.invalid/.
// Only the cross-origin editor is simulated. Certification has its own approval pilot.
const studio = 'https://studio.madar.invalid/';
const drafts = '/api/v1/graphics-studio/drafts';
const title = 'شارة تجربة حفظ الجرافيك';
test.skip(process.env.E2E_GRAPHICS_STUDIO_PILOT !== 'true', 'Opt-in isolated Studio host seam');

function studioFrame(expectedParent: string, mode: 'ready' | 'failed' | 'wrongNonce' = 'ready') {
  return `<!doctype html><meta charset="utf-8"><label>اسم المشروع<input disabled></label>
    <button disabled>حفظ من الاستوديو</button><button id="switch">فتح مشروع آخر</button><output></output><script>
      const button = document.querySelector('button'), output = document.querySelector('output'), input = document.querySelector('input');
      const expectedParent = ${JSON.stringify(expectedParent)};
      let session;
      let project = {id:'fixture',name:${JSON.stringify(title)},mainCompositionId:'main',compositions:[{id:'main'}]};
      window.addEventListener('message', event => {
        if (event.origin !== expectedParent || event.source !== parent) return;
        const message = event.data;
        if (message.type === 'madar.ograf.session.v1') {
          session = message;
          const mode = ${JSON.stringify(mode)};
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
        const bytes = new TextEncoder().encode(JSON.stringify(project)).buffer;
        parent.postMessage({type:'madar.ograf.artifact.v1',nonce:session.nonce,baseRevision:session.revision,
          kind:'project',fileName:'fixture.ogs',bytes}, expectedParent, [bytes]);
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

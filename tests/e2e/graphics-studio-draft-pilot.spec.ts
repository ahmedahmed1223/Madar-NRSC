import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

// Run this spec alone via run-isolated.mjs with E2E_GRAPHICS_STUDIO_PILOT=true,
// APP_URL=https://madar.invalid and MADAR_OGRAF_STUDIO_URL=https://studio.madar.invalid/.
// Only the cross-origin editor is simulated. Certification has its own approval pilot.
const studio = 'https://studio.madar.invalid/';
const drafts = '/api/v1/graphics-studio/drafts';
const title = 'شارة تجربة حفظ الجرافيك';
test.skip(process.env.E2E_GRAPHICS_STUDIO_PILOT !== 'true', 'Opt-in isolated Studio host seam');

function studioFrame(expectedParent: string) {
  return `<!doctype html><meta charset="utf-8"><label>اسم المشروع<input disabled></label>
    <button disabled>حفظ من الاستوديو</button><output></output><script>
      const button = document.querySelector('button'), output = document.querySelector('output'), input = document.querySelector('input');
      const expectedParent = ${JSON.stringify(expectedParent)};
      let session;
      let project = {id:'fixture',name:${JSON.stringify(title)},mainCompositionId:'main',compositions:[{id:'main'}]};
      window.addEventListener('message', event => {
        if (event.origin !== expectedParent || event.source !== parent) return;
        const message = event.data;
        if (message.type === 'madar.ograf.session.v1') {
          session = message;
          if (message.projectBytes) {
            project = JSON.parse(new TextDecoder().decode(message.projectBytes));
            output.textContent = 'أعيد فتح: ' + project.name + ' — ' + message.revision;
          }
          input.value = project.name;
          input.disabled = button.disabled = false;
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
    await author.page.getByRole('button', { name: 'تصميم في OGraf Studio' }).click();
    const locator = author.page.locator('iframe[title="محرر OGraf Studio"]');
    await expect(locator).toHaveAttribute('src', studio);
    await expect(locator).toHaveAttribute('sandbox', 'allow-same-origin allow-scripts');
    const editor = locator.contentFrame();
    await editor.getByRole('button', { name: 'حفظ من الاستوديو' }).click();
    await expect(editor.locator('output')).toHaveText('تأكيد الخادم: 1');
    await expect(author.page.getByRole('status').filter({ hasText: 'حُفظت المسودة في مدار.' })).toBeVisible();
    await author.page.reload();
    await author.page.getByRole('button', { name: title + ' · مراجعة 1' }).click();
    await expect(editor.locator('output')).toHaveText('أعيد فتح: ' + title + ' — 1');
    const renamed = title + ' المعدّلة';
    await editor.getByLabel('اسم المشروع').fill(renamed);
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
    expect([...author.errors, ...peer.errors]).toEqual([]);
  } finally {
    await peer.close();
    await author.close();
  }
});

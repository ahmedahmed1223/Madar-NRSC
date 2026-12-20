import { createServer, type Server } from 'node:http';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

// Run against development with MADAR_GRAPHICS_STUDIO_DRAFTS and VITE_MADAR_GRAPHICS_STUDIO_DRAFTS
// set to true, and VITE_MADAR_GRAPHICS_STUDIO_URL=http://127.0.0.1:4413/.
// This fixture verifies the host protocol and real storage, not upstream Studio or certification.
const port = 4413;
const title = 'شارة تجربة حفظ الجرافيك';
let studio: Server;
test.skip(process.env.E2E_GRAPHICS_STUDIO_PILOT !== 'true', 'Opt-in isolated Studio host seam');
test.beforeAll(async () => {
  studio = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><button disabled>حفظ من الاستوديو</button><output></output><script>
      const button = document.querySelector('button'), output = document.querySelector('output');
      const expectedParent = 'http://localhost:${Number(process.env.E2E_PORT || 3990)}';
      let session;
      window.addEventListener('message', event => {
        if (event.origin !== expectedParent || event.source !== parent) return;
        const message = event.data;
        if (message.type === 'madar.ograf.session.v1') {
          session = message;
          button.disabled = false;
          if (message.projectBytes) {
            output.textContent = 'أعيد فتح: ' + JSON.parse(new TextDecoder().decode(message.projectBytes)).name + ' — ' + message.revision;
          }
        } else if (message.type === 'madar.ograf.ack.v1' && message.nonce === session?.nonce) {
          output.textContent = message.ok ? 'تأكيد الخادم: ' + message.revision : 'لم تحفظ المسودة';
          if (message.ok) session.revision = message.revision;
        }
      });
      button.onclick = () => {
        const bytes = new TextEncoder().encode(JSON.stringify({id:'fixture',name:${JSON.stringify(title)},mainCompositionId:'main',compositions:[{id:'main'}]})).buffer;
        parent.postMessage({type:'madar.ograf.artifact.v1',nonce:session.nonce,baseRevision:session.revision,
          kind:'project',fileName:'fixture.ogs',bytes}, expectedParent, [bytes]);
      };
      </script>`);
  });
  await new Promise<void>((resolve, reject) => studio.once('error', reject).listen(port, '127.0.0.1', resolve));
});
test.afterAll(async () => {
  if (studio) await new Promise<void>((resolve, reject) => studio.close(error => error ? reject(error) : resolve()));
});

test('author saves in a sandboxed Studio frame, reopens the same revision and a peer cannot see it', async ({ browser }) => {
  const author = await signIn(browser, 'admin@akhbar.tv');
  const peer = await signIn(browser, 'editor@akhbar.tv');
  try {
    await author.page.goto('/media');
    await author.page.getByRole('link', { name: 'استوديو الجرافيك التجريبي' }).click();
    await expect(author.page).toHaveURL(/\/media\/graphics-studio$/);
    await author.page.getByRole('button', { name: 'مسودة جرافيك جديدة' }).click();
    const locator = author.page.locator('iframe[title="محرر OGraf Studio"]');
    await expect(locator).toHaveAttribute('sandbox', 'allow-same-origin allow-scripts');
    const editor = locator.contentFrame();
    await editor.getByRole('button', { name: 'حفظ من الاستوديو' }).click();
    await expect(editor.locator('output')).toHaveText('تأكيد الخادم: 1');
    await expect(author.page.getByRole('status').filter({ hasText: 'حُفظت المسودة في مدار.' })).toBeVisible();
    await author.page.reload();
    await author.page.getByRole('button', { name: title + ' · مراجعة 1' }).click();
    await expect(editor.locator('output')).toHaveText('أعيد فتح: ' + title + ' — 1');
    await editor.getByRole('button', { name: 'حفظ من الاستوديو' }).click();
    await expect(editor.locator('output')).toHaveText('تأكيد الخادم: 2');
    await author.page.getByRole('button', { name: 'إرسال المراجعة المحفوظة للتصديق' }).click();
    await expect(author.page.getByRole('status').filter({ hasText: 'أُرسلت المراجعة 2 للتصديق' })).toBeVisible();
    await expect(author.page.getByRole('heading', { name: 'القوالب المعتمدة' })).toBeVisible();
    await expect(author.page.getByText('لا توجد قوالب معتمدة في نطاقك.')).toBeVisible();
    await peer.page.goto('/media/graphics-studio');
    await expect(peer.page.getByRole('button', { name: 'مسودة جرافيك جديدة' })).toBeEnabled();
    await expect(peer.page.getByRole('button', { name: /شارة تجربة حفظ الجرافيك/ })).toHaveCount(0);
  } finally {
    await peer.close();
    await author.close();
  }
});

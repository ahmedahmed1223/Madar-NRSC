import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const code = 'const query = "Source";\nconsole.log(query);';
// Windows exposes CRLF through its system clipboard even when the source uses LF.
const clipboardText = (value: string) => process.platform === 'win32' ? value.replaceAll('\r\n', '\n') : value;
const text = '# موجز التحرير\n\nمعلومة 🌍 موثّقة. ثم https://unverified.example\n\n| المادة | Status |\n| --- | --- |\n| التقرير | Ready |\n\n```js\n' + code + '\n```';
const webResult = { searched: true, citations: [
  { title: 'مرجع أول', url: 'https://news.example/story', start: text.indexOf('معلومة'), end: text.indexOf(' ثم') },
  { title: 'مرجع ثان', url: 'https://data.example/story', start: text.indexOf('| التقرير'), end: text.indexOf('| Ready') + 7 },
] };

test('cited streamed and stored replies stay readable, retain exact copy, and fit a compact mobile viewport', async ({ browser }, info) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
  try {
    const now = new Date().toISOString();
    const thread = { id: 'ai-thread-' + 'a'.repeat(64), version: 1, title: 'موجز اختبار المصادر', state: 'active', createdAt: now, updatedAt: now };
    await page.route('**/api/v1/ai-workspace/threads**', route => {
      const path = new URL(route.request().url()).pathname;
      const data = path.endsWith('/turns') ? [{ id: 'ai-turn-' + 'b'.repeat(64), input: 'سؤال تجريبي', output: text, state: 'complete', createdAt: Date.now(), webResult }]
        : path.endsWith('/draft') ? { text: '', version: 0 } : route.request().method() === 'POST' ? thread : [thread];
      return route.fulfill({ json: { data } });
    });
    await page.route('**/api/v1/ai-workspace/generation*', route => route.fulfill({ json: { data: {
      enabled: true, allowedModels: [], defaultModel: null, requestKey: 'test', remoteContext: true,
      remoteRoutes: [{ provider: 'openai', model: 'sample', webSearch: true }],
    } } }));
    await page.route('**/api/v1/ai-workspace/temporary/review', route => route.fulfill({ json: { data: {
      confirmation: 'f'.repeat(64), instructionLabels: ['سياسة المؤسسة'], webSearch: route.request().postDataJSON().disclosure.webSearch, providerBilling: route.request().postDataJSON().disclosure.webSearch,
      messages: [{ role: 'system', content: 'سياسة الاختبار' }, { role: 'user', content: route.request().postDataJSON().text }],
    } } }));
    await page.route('**/api/v1/ai-workspace/temporary/generate', route => route.fulfill({ contentType: 'text/event-stream', body: [
      { type: 'accepted', model: 'sample', id: 'streamed-test', createdAt: Date.now() },
      { type: 'delta', text: text.slice(0, 70) }, { type: 'delta', text: text.slice(70) },
      { type: 'complete', webResult },
    ].map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') }));
    // Playwright WebKit has no clipboard permission API. Check the exact payload in that page only.
    if (browser.browserType().name() === 'webkit') {
      await page.evaluate(() => {
        let copied = '';
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
          writeText: async (value: string) => { copied = value; },
          readText: async () => copied,
        } });
      });
    } else {
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    }
    await page.locator('.aiw-launcher').click();
    const dock = page.locator('.aiw-dock');
    await dock.getByRole('button', { name: 'إنشاء محادثة جديدة', exact: true }).click();
    const reply = dock.locator('.aiw-message-assistant').last();
    const verify = async () => {
      await expect(reply.getByRole('heading', { name: 'موجز التحرير' })).toBeVisible();
      await expect(reply.getByRole('table')).toBeVisible();
      await expect(reply.getByText('Ready', { exact: true })).toBeVisible();
      await expect(reply.getByRole('link')).toHaveCount(2);
      for (const [index, source] of webResult.citations.entries()) {
        const link = reply.getByRole('link', { name: new RegExp(source.title) });
        await expect(link).toHaveAttribute('href', source.url);
        await expect(link).toHaveAttribute('rel', 'noreferrer noopener');
        await expect(link).toContainText(String(index + 1));
      }
      await expect(reply.locator('a[href="https://unverified.example"]')).toHaveCount(0);
      await expect(reply.locator('pre code')).toHaveText(code);
      await reply.getByRole('button', { name: 'نسخ الكود' }).click();
      await expect.poll(async () => clipboardText(await page.evaluate(() => navigator.clipboard.readText()))).toBe(code);
      await reply.getByRole('button', { name: 'نسخ الرد' }).click();
      await expect.poll(async () => clipboardText(await page.evaluate(() => navigator.clipboard.readText()))).toBe(text);
    };
    await verify();
    await dock.getByRole('button', { name: 'ملء الشاشة', exact: true }).click();
    await reply.locator('h2').scrollIntoViewIfNeeded();
    const pane = dock.locator('.aiw-messages');
    const tools = dock.getByRole('button', { name: 'أدوات ومقترحات المحادثة', exact: true });
    // A short reply should leave a useful reading pane, not a half-screen composer.
    await expect.poll(() => pane.evaluate(node => node.clientHeight)).toBeGreaterThanOrEqual(430);
    console.log('response pane @1440×900:', await pane.evaluate(node => node.clientHeight));
    await expect(tools).toHaveAttribute('aria-expanded', 'false');
    await tools.click();
    await expect(tools).toHaveAttribute('aria-expanded', 'true');
    await expect(dock.getByText('قوالب الطلبات', { exact: true })).toBeVisible();
    await expect(dock.getByRole('button', { name: 'اختصر الرد' })).toBeVisible();
    await tools.click();
    await expect(tools).toHaveAttribute('aria-expanded', 'false');
    await page.screenshot({ path: info.outputPath('rich-desktop.png') });
    for (const width of [768, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await expect.poll(async () => reply.evaluate(node => {
        const pane = node.parentElement!;
        const css = getComputedStyle(pane);
        const space = pane.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
        return node.getBoundingClientRect().width / space;
      })).toBeGreaterThanOrEqual(.9);
      await expect.poll(async () => reply.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
      await expect.poll(() => pane.evaluate(node => node.clientHeight)).toBeGreaterThanOrEqual(width === 768 ? 370 : 245);
      console.log(`response pane @${width}×844:`, await pane.evaluate(node => node.clientHeight));
      await expect(tools).toBeInViewport();
      await expect(dock.getByLabel('اكتب رسالتك')).toBeInViewport();
      await reply.locator('h2').scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`rich-${width}.png`) });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await dock.getByRole('button', { name: 'الوضع الحر' }).click();
    const options = dock.getByRole('button', { name: 'خيارات المحادثة' });
    await options.click();
    await dock.getByRole('checkbox', { name: 'محادثة مؤقتة' }).check();
    await options.click();
    const composer = dock.getByLabel('اكتب رسالة مؤقتة');
    await composer.fill('سؤال عام لاختبار المصادر');
    await composer.focus();
    // Chromium viewport reduction models space lost to a keyboard, not physical-keyboard acceptance.
    await page.setViewportSize({ width: 390, height: 420 });
    await expect(composer).toBeInViewport();
    const send = dock.getByRole('button', { name: 'إرسال', exact: true });
    await expect(send).toBeInViewport();
    await page.screenshot({ path: info.outputPath('rich-keyboard-390x420.png') });
    await send.click();
    await page.getByRole('dialog', { name: /مراجعة الإرسال/ }).getByRole('button', { name: 'تأكيد الإرسال' }).click({ timeout: 10_000 });
    await page.setViewportSize({ width: 390, height: 844 });
    await verify();
    await reply.locator('h2').scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('rich-streamed-mobile.png') });
    await reply.getByRole('table').scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('rich-streamed-table-mobile.png') });
    expect(errors).toEqual([]);
  } finally { await close(); }
});

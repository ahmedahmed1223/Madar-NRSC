import { expect, test } from '@playwright/test';
import { parseFeed } from '../../src/server/wires';
import { openNav, signIn } from './helpers';

test('previews an RSS body locally and creates only an attributed, editable draft on request', async ({ browser }) => {
  const feed = parseFeed(`<rss xmlns:content="urn:content"><channel><item><title>تقرير اختبار محلي</title><guid>local-wire</guid>
    <link>https://example.invalid/source</link><description>وصف قصير</description>
    <content:encoded><![CDATA[<p>الفقرة الأولى من المصدر</p><p>الفقرة الأخيرة &amp; التفاصيل</p><script>ignored()</script>]]></content:encoded>
    </item></channel></rss>`);
  const id = 'wire-local-fixture';
  const now = new Date().toISOString();
  const wire = { ...feed.items[0], id, sourceName: 'وكالة الاختبار', sourceId: 'test-source', publishedAt: now, fetchedAt: now };
  const unintended: string[] = [];
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
    beforeNavigate: async page => {
      await page.route('**/api/v1/data', async route => {
        const response = await route.fetch();
        const data = await response.json();
        data.collections.wires.unshift({ id, d: wire, v: 1, p: -1 });
        await route.fulfill({ response, json: data });
      });
      await page.route('https://example.invalid/**', route => { unintended.push('article'); return route.abort(); });
      page.on('request', request => {
        if (request.method() !== 'POST') return;
        if (/\/(generate|copilot)(\?|$)/.test(request.url())) unintended.push('generation');
        if (request.url().endsWith('/data/sync') && request.postDataJSON()?.ops?.some((op: { c: string }) => op.c === 'news')) unintended.push('save');
      });
    },
  });
  try {
    await openNav(page, 'المصادر');
    const card = page.locator('#wire-' + id);
    const preview = card.getByRole('button', { name: 'معاينة نص المادة' });
    await expect(preview).toHaveAttribute('aria-expanded', 'false');
    await preview.click();
    await expect(card.getByRole('button', { name: 'طي نص المادة' })).toHaveAttribute('aria-expanded', 'true');
    await expect(card).toContainText('متن من الخلاصة');
    await expect(card).toContainText('الفقرة الأخيرة & التفاصيل');
    await expect(card).not.toContainText('وصف قصير');
    await expect(page.locator('#news-body-editor')).toHaveCount(0);
    await card.getByRole('button', { name: 'تحرير خبر من المادة' }).click();
    const editor = page.locator('#news-body-editor [contenteditable="true"]').first();
    await expect(editor).toContainText('الفقرة الأولى من المصدر');
    await expect(editor).toContainText('الفقرة الأخيرة & التفاصيل');
    await expect(editor).toContainText('المصدر: وكالة الاختبار');
    await expect(editor).not.toContainText('ignored()');
    expect(unintended).toEqual([]);
  } finally {
    await close();
  }
});

test('shows the local body excerpt and attribution in assistant evidence without sending a wire as published news', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const read = async () => (await (await page.request.get('/api/v1/data')).json()).collections.settings[0];
  const original = await read();
  const configure = async (moduleAccess: typeof original.d.moduleAccess) => {
    const row = await read();
    const result = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'settings', id: row.id, baseV: row.v, op: 'upsert', d: { ...row.d, moduleAccess } }] } });
    expect((await result.json()).results[0].ok).toBe(true);
  };
  try {
    await configure({ ...original.d.moduleAccess, aiWorkspace: { mode: 'everyone' } });
    await page.reload();
    let generations = 0;
    await page.route(/\/generate(\?|$)/, route => { generations++; return route.abort(); });
    await page.route('**/api/v1/studio/evidence?*', async route => {
      const response = await route.fetch();
      const body = await response.json();
      body.data.items = [{ id: 'fixture-wire', version: 1, title: 'عنوان الخبر التجريبي', kind: 'wire',
        excerpt: 'تفاصيل من نص الخلاصة', source: 'وكالة الاختبار', canAttach: true, href: '/wires/fixture-wire' }];
      body.data.total = 1;
      await route.fulfill({ response, json: body });
    });
    await page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ }).click();
    const dock = page.locator('.aiw-dock[aria-label="مساحة مساعد مدار"]');
    await dock.getByRole('button', { name: 'المعرفة', exact: true }).click();
    const panel = dock.getByRole('region', { name: 'البحث في الأدلة' });
    await panel.getByLabel('ابحث في الأدلة').fill('الخلاصة');
    await panel.getByRole('button', { name: 'بحث', exact: true }).click();
    await expect(panel.getByText('تفاصيل من نص الخلاصة')).toBeVisible();
    await expect(panel.getByText(/وكالة الاختبار/)).toBeVisible();
    await expect(panel.getByText('عنوان الخبر التجريبي', { exact: true })).toBeVisible();
    await expect(panel.locator('input[type="checkbox"]:enabled')).toHaveCount(0);
    expect(generations).toBe(0);
  } finally {
    try { await configure(original.d.moduleAccess); } finally { await close(); }
  }
});

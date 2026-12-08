import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('the add-and-approve picker marks an existing newsroom story without offering a second add', async ({ browser }) => {
  const producer = await signIn(browser, 'producer@akhbar.tv');
  const editor = await signIn(browser, 'editor@akhbar.tv');
  const page = editor.page;
  try {
    const id = 'bul-qa-04-browser-' + Date.now();
    const now = new Date().toISOString();
    const data = await (await page.request.get('/api/v1/data')).json();
    const news = data.collections.news.find((row: { id: string }) => row.id === 'nws-1').d;
    expect(news.status).toMatch(/^(APPROVED|PUBLISHED)$/);
    const response = await producer.page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'bulletins', op: 'upsert', id, d: {
        id, title: 'نشرة بروفة منع التكرار', kind: 'MAIN', date: now.slice(0, 10), startTime: '10:00',
        plannedSeconds: 1200, anchors: [], status: 'PLANNING', editorId: 'usr-2', createdAt: now, updatedAt: now,
      } }] },
    });
    expect((await response.json()).results[0]).toMatchObject({ ok: true });

    // Prevent any fixture URL for optional demo media from leaving loopback.
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      return ['localhost', '127.0.0.1'].includes(url.hostname) ? route.continue() : route.abort();
    });
    await page.goto(`/bulletins/${id}`);
    const open = page.getByRole('button', { name: 'من غرفة الأخبار', exact: true });
    const form = page.locator('#form-page-root');
    const newsRow = form.getByRole('listitem').filter({ hasText: news.title });
    await open.click();
    await newsRow.getByRole('checkbox').check();
    await form.getByRole('button', { name: /إضافة واعتماد/ }).click();
    await expect(open).toBeVisible();

    const matched = async () => {
      const current = await (await page.request.get('/api/v1/data')).json();
      return current.collections.bulletinStories
        .filter((row: { d: { bulletinId: string; newsId: string } }) => row.d.bulletinId === id && row.d.newsId === news.id);
    };
    await expect.poll(async () => (await matched()).map((row: { d: { status: string } }) => row.d.status)).toEqual(['APPROVED']);

    await page.reload();
    await open.click();
    await expect(newsRow).toContainText('موجود في النشرة');
    await expect(newsRow.getByRole('checkbox')).toBeDisabled();
    await expect(form.getByRole('button', { name: /إضافة واعتماد/ })).toBeDisabled();
    await form.getByRole('button', { name: 'إلغاء', exact: true }).click();
    expect(await matched()).toHaveLength(1);
  } finally {
    await editor.close();
    await producer.close();
  }
});

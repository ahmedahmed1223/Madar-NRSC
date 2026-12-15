import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('the news desk creates an independent story and programme segment, then opens each existing link without duplication', async ({ browser }) => {
  test.setTimeout(110_000);
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await page.route('**/*', route => new URL(route.request().url()).hostname === 'localhost' ? route.continue() : route.abort());
    const read = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
    const initial = await read();
    const source = initial.news.find((r: { id: string }) => r.id === 'nws-1').d;
    const now = new Date().toISOString();
    const id = 'bul-from-news';
    const seed = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'bulletins', id, op: 'upsert', d: {
        id, title: 'نشرة إضافة خبر', kind: 'MAIN', date: now.slice(0, 10), startTime: '10:00',
        plannedSeconds: 1200, anchors: [], status: 'PLANNING', editorId: 'usr-2', createdAt: now, updatedAt: now,
      } }] },
    });
    expect((await seed.json()).results[0].ok).toBe(true);
    const open = async () => {
      await page.goto('/news/nws-1');
      await page.getByRole('button', { name: 'تحويل إلى قصة أو فقرة' }).click();
      return page.getByRole('region', { name: 'اختيار وجهة الخبر' });
    };
    for (const kind of ['story', 'episode']) {
      let firstUrl = '';
      for (let attempt = 0; attempt < 2; attempt++) {
        const picker = await open();
        if (kind === 'episode') {
          await picker.getByRole('button', { name: 'فقرة في برنامج' }).click();
          await expect(picker.locator('option[value="ep-101"]')).toHaveCount(0);
          await picker.getByLabel('حلقة البرنامج').selectOption('ep-102');
        } else {
          await picker.getByLabel('بحث في الوجهات').fill('اضافة خبر');
          await picker.getByLabel('النشرة المستهدفة').selectOption(id);
        }
        await picker.getByRole('button', { name: 'إضافة وفتح الرانداون' }).click();
        await expect(page).toHaveURL(kind === 'story' ? /\/bulletins\/bul-from-news\?story=.+/ : /\/episodes\/ep-102\/segments\/.+/);
        if (kind === 'story') await expect(page.getByTestId('story-editor')).toBeVisible();
        if (firstUrl) expect(page.url()).toBe(firstUrl);
        firstUrl = page.url();
      }
    }
    const after = await read();
    const stories = after.bulletinStories.filter((r: { d: { bulletinId: string } }) => r.d.bulletinId === id);
    expect(stories).toHaveLength(1);
    expect(stories[0].d).toMatchObject({ newsId: source.id, status: 'DRAFT', script: source.summary });
    const episode = after.episodes.find((r: { id: string }) => r.id === 'ep-102').d;
    const linked = episode.rundown.filter((s: { newsId: string }) => s.newsId === source.id);
    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatchObject({ segmentType: 'NEWS_ITEM', scriptText: source.summary, isCompleted: false });
    expect(episode.status).toBe('PREPARING');
    expect(after.news.find((r: { id: string }) => r.id === source.id).d).toEqual(source);
    expect(after.onAir).toEqual(initial.onAir);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

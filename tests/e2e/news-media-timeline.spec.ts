import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { localPlaybackServer } from './archivePlaybackFixture';
import { signIn } from './helpers';

test('news editor previews a local video, splits it, layers the trim and reopens the saved cut', async ({
  browser, browserName, baseURL,
}, info) => {
  const { page, errors, close } = await signIn(browser, 'editor@akhbar.tv', {
    viewport: { width: 1366, height: 768 }, serviceWorkers: 'block',
  });
  const native = process.platform === 'win32' && browserName === 'webkit';
  const extension = native ? 'mp4' : 'webm';
  const url = '/qa/news-timeline.' + extension;
  const bytes = readFileSync('tests/fixtures/archive-timing.' + extension);
  const proxy = native ? await localPlaybackServer(baseURL!, bytes, path => path === url) : undefined;
  try {
    if (!native) await page.route('**' + url, route => {
      const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? '');
      const first = Number(range?.[1] ?? 0);
      const last = Math.min(Number(range?.[2] || bytes.length - 1), bytes.length - 1);
      if (first > last) return route.fulfill({ status: 416 });
      return route.fulfill({
        contentType: 'video/webm', status: range ? 206 : 200,
        body: bytes.subarray(first, last + 1),
        headers: { 'Accept-Ranges': 'bytes', ...(range && { 'Content-Range': `bytes ${first}-${last}/${bytes.length}` }) },
      });
    });
    const id = 'news-timeline-' + Date.now();
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const video = { id: 'video-one', kind: 'link', title: 'اللقطة الميدانية', url, seconds: 4 };
    const seed = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'news', id, op: 'upsert', d: {
        id, authorId: user.id, title: 'معاينة التقرير الميداني', slug: id, status: 'DRAFT',
        categoryId: 'cat-1', priority: 'NORMAL', keywords: [], summary: '', sourceId: '',
        content: '<p>مسودة تجريبية لترتيب اللقطات.</p>', videos: [video], videoUrl: url,
      } }] },
    });
    expect((await seed.json()).results[0]).toMatchObject({ ok: true });
    const editor = (proxy?.url ?? '') + '/news/' + id;
    const tab = page.getByRole('tab', { name: 'المونتاج', exact: true });
    const cut = page.getByRole('region', { name: 'مونتاج المادة' });
    const clips = cut.getByRole('button', { name: /^تحديد المقطع اللقطة الميدانية/ });
    const preview = cut.getByRole('group', { name: 'معاينة الشريط الزمني' });
    await page.goto(editor);
    await tab.click();
    await cut.getByRole('combobox', { name: 'مصدر المقطع' }).selectOption({ label: 'فيديو · ' + video.title });
    await cut.getByRole('button', { name: 'إضافة إلى الشريط' }).click();
    await expect(clips).toHaveCount(1);
    await expect.poll(() => preview.locator('video').evaluate((node: HTMLVideoElement) => node.readyState)).toBeGreaterThanOrEqual(2);
    await expect(preview.locator('video')).toHaveJSProperty('muted', true);
    const slider = cut.getByRole('slider', { name: 'موضع المعاينة' });
    const seek = (ms: number) => slider.evaluate((node, position) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, String(position));
      node.dispatchEvent(new Event('input', { bubbles: true }));
    }, ms);
    await seek(2000);
    await expect.poll(() => preview.locator('video').evaluate((node: HTMLVideoElement) => node.currentTime)).toBeCloseTo(2, 1);
    await cut.getByRole('button', { name: 'تقسيم عند المؤشر' }).click();
    await expect(clips).toHaveCount(2);
    await expect(cut.getByLabel('القص من المصدر')).toHaveValue('2');
    await cut.getByRole('button', { name: 'تراجع عن تعديل المقاطع' }).click();
    await expect(clips).toHaveCount(1);
    await cut.getByRole('button', { name: 'إعادة تعديل المقاطع' }).click();
    await expect(clips).toHaveCount(2);
    await cut.getByLabel('البداية بالثواني').fill('1');
    await expect(cut.getByRole('alert')).toContainText('تداخل');
    await cut.getByLabel('طبقة المقطع').selectOption('1');
    await expect(cut.getByRole('alert')).toHaveCount(0);
    await seek(1500);
    await expect(preview.locator('video')).toHaveCount(2);
    await expect.poll(() => preview.locator('[data-layer="1"] video').evaluate((node: HTMLVideoElement) => node.currentTime)).toBeCloseTo(2.5, 1);
    for (const width of [1366, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(cut.getByRole('button', { name: 'تقسيم عند المؤشر' })).toBeVisible();
      expect(await cut.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await page.setViewportSize({ width, height: 1800 });
      await cut.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await info.attach('news-timeline-' + width, { body: await cut.screenshot({ path: info.outputPath('news-' + width + '.png'), animations: 'disabled' }), contentType: 'image/png' });
    }
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.getByRole('button', { name: 'حفظ وإغلاق', exact: true }).click();
    await expect(page).toHaveURL(/\/news$/);
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const saved = collections.news.find((row: { id: string }) => row.id === id).d;
    expect(saved.videos).toMatchObject([video]);
    expect(saved.mediaTimeline).toMatchObject([
      { sourceId: video.id, startMs: 0, inMs: 0, durationMs: 2000 },
      { sourceId: video.id, layer: 1, startMs: 1000, inMs: 2000, durationMs: 2000 },
    ]);
    await page.goto(editor);
    await tab.click();
    await expect(clips).toHaveCount(2);
    await cut.getByRole('button', { name: /^تحديد المقطع اللقطة الميدانية عند 0:01$/ }).click();
    await expect(cut.getByLabel('طبقة المقطع')).toHaveValue('1');
    await expect(cut.getByLabel('القص من المصدر')).toHaveValue('2');
    expect(errors).toEqual([]);
  } finally {
    try { await close(); } finally { proxy?.close(); }
  }
});

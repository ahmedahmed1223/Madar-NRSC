import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('transcript results distinguish exact playback cues from text-only access', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  const playable = { materialId: 'id:timed', title: 'مادة قابلة للتشغيل', state: 'active', canPlay: true, mediaKind: 'video' };
  const textOnly = { materialId: 'id:textonly', title: 'مادة نصية', state: 'active', canPlay: false, mediaKind: 'video' };
  const video = readFileSync('tests/fixtures/archive-timing.webm');
  const streams: string[] = [];
  try {
    await page.route('**/api/v1/media-archive/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/capabilities')) return route.fulfill({ json: { enabled: true, play: true, storage: false, transcript: true, binding: 'a'.repeat(64) } });
      if (path.endsWith('/facets')) return route.fulfill({ json: { categories: [], tags: [], types: [] } });
      if (path.endsWith('/materials')) return route.fulfill({ json: { items: [], nextCursor: null } });
      if (path.endsWith('/transcripts')) return route.fulfill({ json: { items: [{
        ...playable, matches: [{ text: 'في البداية', startMs: 0 }, { text: 'بعد البداية', startMs: 1250 }, { text: 'من دون توقيت', startMs: null }],
      }, { ...textOnly, matches: [{ text: 'توقيت من التفريغ فقط', startMs: 41375 }] }], nextCursor: null } });
      if (path.endsWith('/stream')) {
        streams.push(decodeURIComponent(path));
        const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? '');
        if (!range) return route.fulfill({ body: video, contentType: 'video/webm',
          headers: { 'Accept-Ranges': 'bytes', 'Content-Length': String(video.length) },
        });
        const start = Number(range[1]);
        const end = range[2] ? Math.min(Number(range[2]), video.length - 1) : video.length - 1;
        return route.fulfill({ status: 206, contentType: 'video/webm', body: video.subarray(start, end + 1),
          headers: { 'Accept-Ranges': 'bytes', 'Content-Range': 'bytes ' + start + '-' + end + '/' + video.length } });
      }
      if (decodeURIComponent(path).endsWith('/id:timed')) return route.fulfill({ json: playable });
      return route.fulfill({ status: 404, json: {} });
    });
    await page.goto('/media-archive');
    const archive = page.getByRole('region', { name: 'أرشيف الوسائط' });
    await archive.getByRole('button', { name: 'داخل التفريغ' }).click();
    await archive.getByRole('searchbox', { name: 'عبارة البحث' }).fill('البداية');
    await archive.getByRole('button', { name: 'بحث', exact: true }).click();
    const results = archive.getByRole('list', { name: 'نتائج الأرشيف' });
    const readable = results.getByRole('listitem').filter({ hasText: textOnly.title });
    await expect(readable.getByText('00:41.375', { exact: true })).toBeVisible();
    await expect(readable.getByText('التشغيل غير متاح لهذه المادة', { exact: true })).toBeVisible();
    await expect(readable.getByRole('button')).toHaveCount(1); // only the existing material details action
    await expect(results.getByText('التوقيت غير متاح', { exact: true })).toBeVisible();

    const zero = results.getByRole('button', { name: 'معاينة من 00:00' });
    await zero.click();
    const player = archive.locator('video');
    await expect.poll(() => player.evaluate(el => (el as HTMLVideoElement).readyState)).toBeGreaterThan(0);
    await expect.poll(() => player.evaluate(el => (el as HTMLVideoElement).currentTime)).toBe(0);
    // Selecting a second cue from the same result must seek without closing the preview first.
    const cue = results.getByRole('button', { name: 'معاينة من 00:01.250' });
    await cue.click();
    await expect.poll(() => player.evaluate(el => (el as HTMLVideoElement).currentTime)).toBeCloseTo(1.25, 2);
    await archive.getByRole('button', { name: 'إغلاق المعاينة' }).click();
    await expect(cue).toBeFocused();
    expect(streams.length).toBeGreaterThan(0);
    expect(streams.every(path => path.includes('/id:timed/'))).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await close();
  }
});

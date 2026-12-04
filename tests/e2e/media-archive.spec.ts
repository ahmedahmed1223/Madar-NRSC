import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('browses archive materials and attaches a timed reference without leaving the editor', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const video = readFileSync(resolve('tests/fixtures/archive-timing.webm'));
  const title = 'مقابلة من أرشيف الاختبار';
  const material = { materialId: 'id:fixture', title, state: 'archived', canPlay: true };
  const reference = { id: 'archive-reference', startMs: 1250, endMs: 4000, removable: true };
  let saved = false;
  let outage = true;
  try {
    await page.route('**/api/v1/media-archive/**', async route => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname.endsWith('/capabilities')) {
        return outage
          ? route.fulfill({ status: 503, json: { code: 'ARCHIVE_UNAVAILABLE' } })
          : route.fulfill({ json: { enabled: true, play: true, storage: true, transcript: true } });
      }
      if (pathname.endsWith('/facets')) return route.fulfill({ json: { categories: [], tags: [], types: [] } });
      if (pathname.endsWith('/storage/sources')) return route.fulfill({ json: { items: [] } });
      if (pathname.endsWith('/transcripts')) return route.fulfill({ json: { items: [{ ...material, matches: [{ text: 'تفريغ بلا وقت', startMs: null }] }], nextCursor: null } });
      if (pathname.endsWith('/materials')) return route.fulfill({ json: { items: [material], nextCursor: null } });
      if (pathname.endsWith('/thumbnail')) return route.fulfill({ status: 404, body: '' });
      if (pathname.endsWith('/stream')) {
        const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? '');
        if (!range) return route.fulfill({ body: video, contentType: 'video/webm' });
        const start = Number(range[1]);
        const end = range[2] ? Math.min(Number(range[2]), video.length - 1) : video.length - 1;
        return route.fulfill({ status: 206, contentType: 'video/webm', body: video.subarray(start, end + 1),
          headers: { 'Accept-Ranges': 'bytes', 'Content-Range': 'bytes ' + start + '-' + end + '/' + video.length } });
      }
      if (pathname.endsWith('/archive-reference') || pathname.endsWith('/id%3Afixture')) return route.fulfill({ json: material });
      if (pathname.includes('/attachments/news/')) {
        if (route.request().method() === 'POST') {
          expect(route.request().postDataJSON()).toEqual({ materialId: material.materialId, startMs: 1250, endMs: 4000 });
          saved = true;
          return route.fulfill({ status: 201, json: reference });
        }
        return route.fulfill({ json: { items: saved ? [reference] : [], editable: true } });
      }
      return route.fulfill({ status: 404, json: {} });
    });

    await page.goto('/media');
    await page.getByRole('navigation', { name: 'أقسام مكتبة الوسائط' }).getByRole('button', { name: 'الأرشيف', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'تعذّر الاتصال بالأرشيف' })).toBeVisible();
    outage = false;
    await page.getByRole('button', { name: 'إعادة الاتصال' }).click();
    const archive = page.getByRole('region', { name: 'أرشيف الوسائط' });
    await expect(archive.getByText(title, { exact: true })).toBeVisible();
    await archive.getByRole('button', { name: 'داخل التفريغ' }).click();
    await archive.getByRole('searchbox', { name: 'عبارة البحث' }).fill('تفريغ');
    await archive.getByRole('button', { name: 'بحث', exact: true }).click();
    await expect(archive.getByText('التوقيت غير متاح', { exact: true })).toBeVisible();
    await expect(archive.getByRole('button', { name: /^تشغيل من/ })).toHaveCount(0);

    const { collections } = await (await page.request.get('/api/v1/data')).json();
    await page.goto('/news/' + collections.news[0].id);
    const attachments = page.getByRole('region', { name: 'مرفقات الأرشيف' });
    await attachments.getByRole('button', { name: 'إرفاق من الأرشيف' }).click();
    const picker = page.getByRole('dialog', { name: 'إرفاق من أرشيف MediaDB' });
    await picker.getByRole('button', { name: 'التفاصيل والمعاينة' }).click();
    await picker.getByLabel('البداية بالثواني', { exact: true }).fill('1.25');
    await picker.getByLabel('النهاية بالثواني', { exact: true }).fill('4');
    await picker.getByRole('button', { name: 'معاينة التوقيت' }).click();
    await picker.getByRole('button', { name: 'إرفاق المادة' }).click();
    await expect(picker).toBeHidden();
    await expect(attachments.getByText('حُفظ المرفق.', { exact: true })).toBeVisible();
    await expect(attachments.getByText('من 1.25 ث', { exact: true })).toBeVisible();
    await attachments.getByRole('button', { name: 'فتح المرفق 1' }).click();
    const playback = attachments.locator('video');
    await expect(playback).toHaveAttribute('src', /attachments\/news\/[^/]+\/archive-reference\/stream$/);
    await expect.poll(() => playback.evaluate(element => (element as HTMLVideoElement).currentTime)).toBeCloseTo(1.25, 1);
    await playback.evaluate(async element => { await (element as HTMLVideoElement).play(); });
    await expect.poll(() => playback.evaluate(element => ({
      paused: (element as HTMLVideoElement).paused,
      atEnd: (element as HTMLVideoElement).currentTime >= 4,
    }))).toEqual({ paused: true, atEnd: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

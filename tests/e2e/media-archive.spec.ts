import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';
import { localPlaybackServer } from './archivePlaybackFixture';

test('browses archive materials and attaches a timed reference without leaving the editor', async ({ browser, browserName, baseURL }, testInfo) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const nativeMedia = process.platform === 'win32' && browserName === 'webkit';
  const video = readFileSync(resolve('tests/fixtures/archive-timing.' + (nativeMedia ? 'mp4' : 'webm')));
  const title = 'مقابلة من أرشيف الاختبار';
  const material = { materialId: 'id:fixture', title, state: 'archived', canPlay: true };
  const reference = { id: 'archive-reference', startMs: 1250, endMs: 4000, removable: true };
  let saved = false;
  let outage = true;
  const proxy = nativeMedia ? await localPlaybackServer(baseURL!, video, path =>
    path === '/api/v1/media-archive/materials/id:fixture/stream' ||
    (saved && /^\/api\/v1\/media-archive\/attachments\/news\/[^/]+\/archive-reference\/stream$/.test(path))) : undefined;
  const base = proxy?.url ?? '';
  try {
    await page.route('**/api/v1/media-archive/**', async route => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname.endsWith('/capabilities')) {
        return outage
          ? route.fulfill({ status: 503, json: { code: 'ARCHIVE_UNAVAILABLE' } })
          : route.fulfill({ json: { enabled: true, play: true, storage: true, transcript: true, binding: 'a'.repeat(64) } });
      }
      if (pathname.endsWith('/project-workspace')) return route.fulfill({ json: { href: 'https://archive.example.test/projects', binding: 'a'.repeat(64) } });
      if (pathname.endsWith('/facets')) return route.fulfill({ json: { categories: [], tags: [], types: [] } });
      if (pathname.endsWith('/storage/sources')) return route.fulfill({ json: { items: [] } });
      if (pathname.endsWith('/transcripts')) return route.fulfill({ json: { items: [{ ...material, matches: [{ text: 'تفريغ بلا وقت', startMs: null }] }], nextCursor: null } });
      if (pathname.endsWith('/materials')) return route.fulfill({ json: { items: [material], total: 1, nextCursor: null } });
      if (pathname.endsWith('/thumbnail')) return route.fulfill({ status: 404, body: '' });
      if (pathname.endsWith('/stream')) {
        if (nativeMedia) return route.continue();
        const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? '');
        if (!range) return route.fulfill({
          body: route.request().method() === 'HEAD' ? undefined : video, contentType: 'video/webm',
          headers: { 'Accept-Ranges': 'bytes', 'Content-Length': String(video.length) },
        });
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

    await page.goto(base + '/media');
    const libraryHeading = page.getByRole('heading', { name: 'مكتبة الوسائط', level: 1 });
    const librarySearch = page.getByRole('searchbox', { name: 'البحث في مكتبة الوسائط' });
    const switcher = page.getByRole('navigation', { name: 'مساحات الوسائط' });
    await expect(libraryHeading).toBeVisible();
    await expect(switcher.getByRole('link', { name: 'مكتبة الوسائط' })).toHaveAttribute('aria-current', 'page');
    await switcher.getByRole('link', { name: 'الأرشيف', exact: true }).click();
    await expect(page).toHaveURL(/\/media-archive$/);
    await expect(librarySearch).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'تعذّر الاتصال بالأرشيف' })).toBeVisible();
    outage = false;
    await page.getByRole('button', { name: 'إعادة الاتصال' }).click();
    const archive = page.getByRole('region', { name: 'أرشيف الوسائط' });
    await expect(archive.getByText(title, { exact: true })).toBeVisible();
    const size = archive.getByRole('combobox', { name: 'عدد النتائج في الصفحة' });
    const updatedPage = page.waitForRequest(request => {
      const url = new URL(request.url());
      return url.pathname.endsWith('/materials') && url.searchParams.get('limit') === '48';
    });
    await size.selectOption('48');
    await updatedPage;
    await archive.getByRole('combobox', { name: 'حالة المادة' }).selectOption('archived');
    await archive.getByRole('button', { name: 'مسح الفلاتر' }).click();
    await expect(archive.getByRole('combobox', { name: 'حالة المادة' })).toHaveValue('all');
    const itemPreview = archive.getByRole('button', { name: 'التفاصيل والمعاينة' });
    await itemPreview.click();
    const closePreview = archive.getByRole('button', { name: 'إغلاق المعاينة' });
    await expect(closePreview).toBeVisible();
    await expect(archive.getByText('فهرس الأرشيف · متاح للتشغيل', { exact: true })).toBeVisible();
    await expect(archive.getByRole('button', { name: 'إلحاق بمشروع خاص', exact: true })).toBeVisible();
    for (const width of [320, 390, 768, 1440, 1920, 2560]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect((await closePreview.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      if (width >= 1440) {
        const sidebar = (await page.locator('#workspace-navigation').boundingBox())!;
        expect(sidebar.x + sidebar.width).toBeLessThanOrEqual(width + 1);
      }
      if ([390, 1440, 1920, 2560].includes(width)) {
        await page.screenshot({ path: testInfo.outputPath('archive-' + width + '.png'), animations: 'disabled' });
      }
    }
    await closePreview.click();
    await expect(itemPreview).toBeFocused();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('#workspace-navigation')).toHaveAttribute('aria-hidden', 'true');
    await openNav(page, 'مكتبة الوسائط');
    await expect(librarySearch).toBeVisible();
    await expect(archive).toHaveCount(0);
    await page.goto(base + '/media-archive');
    await archive.getByRole('button', { name: 'داخل التفريغ' }).click();
    await archive.getByRole('searchbox', { name: 'عبارة البحث' }).fill('تفريغ');
    await archive.getByRole('button', { name: 'بحث', exact: true }).click();
    await expect(archive.getByText('التوقيت غير متاح', { exact: true })).toBeVisible();
    await expect(archive.getByRole('button', { name: /^تشغيل من/ })).toHaveCount(0);
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    await page.goto(base + '/news/' + collections.news[0].id);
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
    await openNav(page, 'الأرشيف');
    await archive.getByRole('button', { name: 'التفاصيل والمعاينة' }).click();
    await archive.getByRole('button', { name: 'فتح في مساحة المونتاج' }).click();
    await expect(page).toHaveURL(/\/media-projects\/archive%3Aa{64}%3Aid%3Afixture$/);
    await page.getByRole('button', { name: 'بدء مشروع بهذا المقطع' }).click();
    await expect(page.getByRole('list', { name: 'مقاطع الخط الزمني' })).toContainText(title);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(errors).toEqual([]);
  } finally { proxy?.close(); await close(); }
});

test('uses the archive source alias and previews archive images with read-only access', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX2sAAAAASUVORK5CYII=', 'base64');
  const material = { materialId: 'id:photo', title: 'صورة من غرفة الأخبار', state: 'archived', canPlay: false, mediaKind: 'image' };
  const storage = { id: 'id:storage-photo', name: 'صورة ميدانية.png', kind: 'file', relativePath: 'صور/صورة ميدانية.png', material: null };
  const notAvailable = { ...storage, id: 'id:missing', name: 'صورة بلا معاينة.png', relativePath: 'صور/صورة بلا معاينة.png' };
  const folder = { id: 'id:folder', name: 'صور', kind: 'folder', relativePath: 'صور', material: null };
  const source = { id: 'archive-source-fixture', label: 'الأرشيف السنوي السحابي' };
  const secondarySource = { id: 'other-source-fixture', label: 'مرجع إضافي' };
  const requestedFolders: string[] = [];
  try {
    await page.route('**/api/v1/media-archive/**', async route => {
      const url = new URL(route.request().url());
      const path = decodeURIComponent(url.pathname);
      if (path.endsWith('/capabilities')) return route.fulfill({ json: { enabled: true, storage: true, play: false } });
      if (path.endsWith('/facets')) return route.fulfill({ json: { categories: [], tags: [], types: [] } });
      if (path.endsWith('/materials')) return route.fulfill({ json: { items: [material], total: 1 } });
      if (path.endsWith('/materials/id:photo')) return route.fulfill({ json: material });
      if (path.endsWith('/storage/sources')) return route.fulfill({ json: { items: [secondarySource, source] } });
      if (path.endsWith('/storage/' + secondarySource.id + '/entries')) return route.fulfill({ json: { items: [] } });
      if (path.endsWith('/storage/' + source.id + '/entries')) {
        const folderId = url.searchParams.get('folder') || '';
        requestedFolders.push(folderId);
        return route.fulfill({ json: { items: folderId === folder.id ? [storage, notAvailable] : [folder] } });
      }
      if (path.endsWith('/id:photo/thumbnail') || path.endsWith('/id:storage-photo/thumbnail')) {
        return route.fulfill({ contentType: 'image/png', body: pixel });
      }
      return route.fulfill({ status: 404, json: {} });
    });
    await page.goto('/media-archive');
    const list = page.getByRole('list', { name: 'نتائج الأرشيف' });
    const loaded = (image: ReturnType<typeof page.locator>) => expect.poll(() => image.evaluate(element =>
      (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    const materialRow = list.getByRole('listitem').filter({ hasText: material.title });
    await loaded(materialRow.locator('img'));
    await materialRow.getByRole('button', { name: 'التفاصيل والمعاينة' }).click();
    await loaded(page.getByRole('img', { name: material.title }));
    await page.getByRole('button', { name: 'إغلاق المعاينة' }).click();
    await page.getByRole('button', { name: 'ملفات التخزين', exact: true }).click();
    const sourcePicker = page.getByRole('combobox', { name: 'مصدر التخزين', exact: true });
    await sourcePicker.selectOption({ label: source.label });
    await expect(sourcePicker).toHaveValue(source.id);
    await page.getByRole('button', { name: 'فتح المجلد' }).click();
    const breadcrumbs = page.getByRole('navigation', { name: 'مسار المجلد الحالي' });
    await expect(breadcrumbs.getByText(folder.name, { exact: true })).toBeVisible();
    await expect(page.getByText(source.id)).toHaveCount(0);
    const storageRow = list.getByRole('listitem').filter({ hasText: storage.name });
    await loaded(storageRow.locator('img'));
    expect(requestedFolders).toEqual(['', folder.id]);
    await expect(storageRow.getByText(storage.relativePath, { exact: true })).toBeVisible();
    await storageRow.getByRole('button', { name: 'معاينة' }).click();
    await loaded(page.getByRole('img', { name: storage.name }));
    await list.getByRole('listitem').filter({ hasText: notAvailable.name }).getByRole('button', { name: 'معاينة' }).click();
    await expect(page.getByText('لا تتوفر معاينة لهذه الصورة من مصدر التخزين.')).toBeVisible();
    await expect(page.locator('main video, main audio')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('filters and sorts only the loaded storage page and uses its authorized stream', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const file = (name: string, id: string, canPlay: boolean) => ({ id, kind: 'file', name, relativePath: name, canPlay, material: null });
  const entries = [
    file('لقطة 10.mp4', 'id:ten', true),
    { id: 'id:folder', kind: 'folder', name: 'تقارير', relativePath: 'تقارير', material: null },
    file('لقطة 2.mp4', 'id:two', true),
    file('بيان.txt', 'id:text', false),
  ];
  const pageCursors: string[] = [];
  try {
    await page.route('**/api/v1/media-archive/**', async route => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/capabilities')) return route.fulfill({ json: { enabled: true, storage: true, play: true } });
      if (url.pathname.endsWith('/facets')) return route.fulfill({ json: { categories: [], tags: [], types: [] } });
      if (url.pathname.endsWith('/storage/sources')) return route.fulfill({ json: { items: [{ id: 'annual', label: 'الأرشيف السنوي السحابي' }] } });
      if (url.pathname.endsWith('/storage/annual/entries')) {
        const cursor = url.searchParams.get('cursor') ?? '';
        pageCursors.push(cursor);
        return route.fulfill({ json: cursor ? { items: [entries[3]], nextCursor: null } : { items: entries, nextCursor: 'next-page' } });
      }
      if (url.pathname.endsWith('/stream')) return route.fulfill({ status: 403 });
      return route.fulfill({ json: { items: [] } });
    });
    await page.goto('/media-archive');
    await page.getByRole('button', { name: 'ملفات التخزين', exact: true }).click();
    const list = page.getByRole('list', { name: 'نتائج الأرشيف' });
    await expect(list.getByRole('listitem')).toHaveCount(4);
    await page.getByLabel('نوع العنصر').selectOption('video');
    await page.getByLabel('ترتيب الصفحة').selectOption('name-asc');
    const rows = list.getByRole('listitem');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('لقطة 2.mp4');
    await expect(rows.nth(1)).toContainText('لقطة 10.mp4');
    await expect(page.getByRole('status').filter({ hasText: '2 من 4' })).toBeVisible();
    await rows.first().getByRole('button', { name: 'معاينة' }).click();
    await expect(page.locator('video')).toHaveAttribute('src', '/api/v1/media-archive/storage/files/id%3Atwo/stream');
    await expect(page.getByRole('status').filter({ hasText: 'لا تسمح صلاحيات الأرشيف بتشغيل هذه المادة.' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'إعادة محاولة التشغيل' })).toBeVisible();
    await page.getByRole('button', { name: 'إغلاق المعاينة' }).click();
    await page.getByRole('button', { name: /التالي/ }).click();
    await expect(page.getByText('لا توجد عناصر من النوع المحدد في هذه الصفحة.')).toBeVisible();
    expect(pageCursors).toContain('next-page');
    await page.getByRole('button', { name: 'إعادة ضبط عرض الملفات' }).click();
    await expect(list.getByText('بيان.txt', { exact: false }).first()).toBeVisible();
    await list.getByRole('button', { name: 'معاينة' }).click();
    await expect(page.getByText('لا تتوفر معاينة لهذه الصيغة في الأرشيف.')).toBeVisible();
    await expect(page.locator('video')).toHaveCount(0);
  } finally { await close(); }
});

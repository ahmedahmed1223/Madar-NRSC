import { createServer, request as forward } from 'node:http';
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('finds Mashhad passages on demand, rechecks playback and preserves an exact source-bound deep link', async ({ browser, browserName, baseURL }) => {
  test.setTimeout(100_000);
  const account = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const { page } = account;
  page.setDefaultTimeout(10_000);
  const settings = async () => (await (await page.request.get('/api/v1/data')).json()).collections.settings[0];
  const original = await settings();
  const update = async (row: typeof original, moduleAccess: typeof original.d.moduleAccess) => {
    const response = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'settings', id: row.id, baseV: row.v, op: 'upsert', d: { ...row.d, moduleAccess } }] } });
    expect(response.ok()).toBe(true);
  };
  const source = 'a'.repeat(64);
  let binding = source;
  let canRead = true;
  let canPlay = true;
  let deny = false;
  const calls: URL[] = [];
  const sent: string[] = [];
  const material = { materialId: 'id:timed', title: 'نشرة ميدانية', state: 'active', canPlay: true, mediaKind: 'video' };
  const nativeMedia = process.platform === 'win32' && browserName === 'webkit';
  const video = readFileSync('tests/fixtures/archive-timing.' + (nativeMedia ? 'mp4' : 'webm'));
  const mediaType = nativeMedia ? 'video/mp4' : 'video/webm';
  const proxy = nativeMedia ? await localPlaybackServer(baseURL!, video, calls) : undefined;
  try {
    await update(original, { ...original.d.moduleAccess, aiWorkspace: { mode: 'everyone' } });
    await page.route('**/api/v1/media-archive/**', async route => {
      const url = new URL(route.request().url());
      if (nativeMedia && url.pathname.endsWith('/stream')) return route.continue();
      calls.push(url);
      const path = decodeURIComponent(url.pathname);
      // WebKit checks video metadata before requesting byte ranges.
      if (path.endsWith('/materials/id:timed/stream') && route.request().method() === 'HEAD') {
        return route.fulfill({ status: 200, headers: { 'Content-Type': mediaType, 'Content-Length': String(video.length), 'Accept-Ranges': 'bytes' } });
      }
      expect(route.request().method()).toBe('GET');
      if (path.endsWith('/capabilities')) return route.fulfill({ json: { enabled: true, storage: false, transcript: canRead, play: true, binding } });
      if (path.endsWith('/transcripts')) return deny
        ? route.fulfill({ status: 403, json: { code: 'ARCHIVE_FORBIDDEN', error: 'private diagnostics' } })
        : route.fulfill({ json: { items: [
          { ...material, matches: [{ text: 'أول المقابلة', startMs: 0 }, { text: 'من موقع الحدث', startMs: 1250 }, { text: 'فقرة مجهولة الوقت', startMs: null }] },
          { ...material, materialId: 'id:reader', title: 'قراءة فقط', canPlay: false, matches: [{ text: 'تفريغ نصي', startMs: 3_723_456 }] },
        ], nextCursor: null } });
      if (path.endsWith('/materials/id:timed')) return route.fulfill({ json: { ...material, canPlay } });
      if (path.endsWith('/materials/id:timed/stream')) {
        const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? '');
        if (!range) return route.fulfill({ body: video, contentType: mediaType, headers: { 'Accept-Ranges': 'bytes' } });
        const start = Number(range[1]);
        const end = range[2] ? Math.min(Number(range[2]), video.length - 1) : video.length - 1;
        return route.fulfill({ status: 206, contentType: mediaType, body: video.subarray(start, end + 1),
          headers: { 'Accept-Ranges': 'bytes', 'Content-Range': 'bytes ' + start + '-' + end + '/' + video.length } });
      }
      return route.fulfill({ status: 404, json: {} });
    });
    await page.goto(proxy?.url ?? '/');
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().includes('/ai-workspace/')) sent.push(request.url());
    });
    await page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ }).click();
    const dock = page.locator('.aiw-dock[aria-label="مساحة مساعد مدار"]');
    await dock.getByRole('button', { name: 'المعرفة', exact: true }).click();
    const panel = dock.getByRole('region', { name: 'تفريغات مشهد' });
    const field = panel.getByRole('searchbox');
    await field.fill('المقابلة');
    const search = panel.getByRole('button', { name: 'بحث في التفريغ' });
    expect(calls).toEqual([]);
    await search.click();
    await expect(panel.getByText('من موقع الحدث')).toBeVisible();
    const transcriptCalls = () => calls.filter(url => url.pathname.endsWith('/transcripts'));
    expect(transcriptCalls()).toHaveLength(1);
    expect(transcriptCalls()[0].searchParams.get('q')).toBe('المقابلة');
    expect(transcriptCalls()[0].searchParams.get('binding')).toBe(source);
    await expect(panel.getByText(material.title)).toBeVisible();
    await expect(panel.getByText('01:02:03.456', { exact: true })).toBeVisible();
    await expect(panel.getByText('التوقيت غير متاح')).toBeVisible();
    await expect(panel.getByRole('link')).toHaveCount(2);
    await expect(panel.getByRole('link', { name: /00:00/ })).toBeVisible();
    expect(calls.filter(url => url.pathname.endsWith('/stream'))).toEqual([]);
    canRead = false;
    await search.click();
    await expect(panel.getByRole('alert')).toContainText('غير متاح');
    await expect(panel.getByText(material.title)).toHaveCount(0);
    expect(transcriptCalls()).toHaveLength(1);
    canRead = true;
    deny = true;
    await search.click();
    await expect(panel.getByRole('alert')).toContainText('صلاحية');
    await expect(panel).not.toContainText('private diagnostics');
    deny = false;
    await search.click();
    const cue = panel.getByRole('link', { name: /00:01.250/ });
    const href = await cue.getAttribute('href');
    expect(decodeURIComponent(href!)).toBe('/media-archive/cue:' + source + ':1250:id:timed');
    expect(sent).toEqual([]);
    if (nativeMedia) {
      // Record the requested seek independently of Windows Media Foundation's playback clock.
      await page.evaluate(() => {
        const base = HTMLMediaElement.prototype;
        const original = Object.getOwnPropertyDescriptor(base, 'currentTime')!;
        Object.defineProperty(base, 'currentTime', {
          ...original, set(this: HTMLMediaElement, t: number) {
            original.set!.call(this, t);
            if (this instanceof HTMLVideoElement) this.dataset.testSeek = String(t);
          },
        });
      });
    }
    await cue.click();
    const preview = page.getByRole('region', { name: 'معاينة مرجع التفريغ' });
    await expect(preview.getByText(material.title)).toBeVisible();
    if (nativeMedia) {
      const movie = preview.locator('video');
      await expect(movie).toHaveAttribute('data-test-seek', '1.25');
      await expect.poll(() => movie.evaluate(el => {
        const v = el as HTMLVideoElement;
        return v.readyState >= 2 && !v.seeking && v.paused;
      })).toBe(true);
    }
    await expect.poll(() => preview.locator('video').evaluate(el => {
      const video = el as HTMLVideoElement;
      return video.readyState >= 2 && !video.seeking ? video.currentTime : -1;
    })).toBeCloseTo(1.25, 2);
    await expect(page).toHaveURL(new URL(href!, page.url()).href);
    const streams = () => calls.filter(url => url.pathname.endsWith('/stream'));
    expect(streams().length).toBeGreaterThan(0);
    expect(streams().every(url => url.searchParams.get('binding') === source)).toBe(true);
    const count = streams().length;
    canPlay = false;
    await page.reload();
    await expect(preview).toContainText('لا يتوفر تشغيل');
    expect(streams()).toHaveLength(count);
    binding = 'b'.repeat(64);
    const details = () => calls.filter(url => decodeURIComponent(url.pathname).endsWith('/materials/id:timed'));
    const loaded = details().length;
    await page.reload();
    await expect(page.getByRole('alert').filter({ hasText: 'ربط الأرشيف' })).toBeVisible();
    expect(details()).toHaveLength(loaded);
    expect(account.errors).toEqual([]);
  } finally {
    try { await update(await settings(), original.d.moduleAccess); }
    finally { proxy?.close(); await account.close(); }
  }
});

// Windows WebKit uses the native media stack, which cannot use a page.route
// byte stream. Keep it same-origin on loopback and serve real HTTP ranges.
async function localPlaybackServer(base: string, video: Buffer, calls: URL[]) {
  const origin = new URL(base);
  if (origin.hostname !== 'localhost') throw new Error('Local fixtures only');
  const server = createServer((req, res) => {
    const url = new URL(req.url!, origin);
    if (decodeURIComponent(url.pathname) === '/api/v1/media-archive/materials/id:timed/stream') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end();
      calls.push(url);
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
      const start = Number(range?.[1] ?? 0);
      const end = Math.min(Number(range?.[2] || video.length - 1), video.length - 1);
      if (start > end) return res.writeHead(416).end();
      res.writeHead(range ? 206 : 200, { 'Content-Type': 'video/mp4', 'Content-Length': end - start + 1,
        'Accept-Ranges': 'bytes', ...(range && { 'Content-Range': 'bytes ' + start + '-' + end + '/' + video.length }) });
      return res.end(req.method === 'HEAD' ? undefined : video.subarray(start, end + 1));
    }
    const request = forward({ hostname: '127.0.0.1', port: origin.port, method: req.method,
      path: url.pathname + url.search, headers: req.headers }, response => {
      res.writeHead(response.statusCode!, response.headers);
      response.pipe(res);
    });
    request.on('error', () => res.destroy());
    res.once('close', () => request.destroy());
    req.pipe(request);
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  return { url: 'http://localhost:' + address.port, close: () => { server.close(); server.closeAllConnections(); } };
}

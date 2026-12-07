import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';
import type { MonitorConfig, MonitorStation } from '../../src/shared/monitorRoom';

const endpoint = '/api/v1/monitor-room';
const headers = { 'X-NRCS-Client': 'web' };
const fixtureHost = 'https://newsroom-fixture.example.com/';

test('station monitoring saves channels, enforces access and keeps one stream on mobile', async ({ browser, request }) => {
  expect((await request.get(endpoint)).status()).toBe(401);
  for (const asset of ['player.js', 'hls.js']) {
    const response = await request.get('/api/v1/monitor-player/' + asset);
    expect(response.ok(), asset + ' returned ' + response.status()).toBe(true);
    expect(response.headers()['content-type']).toMatch(/javascript/);
  }
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const reader = await signIn(browser, 'journalist@akhbar.tv', { serviceWorkers: 'block' });
  const { page } = admin;
  try {
    const { data: stations } = await (await page.request.get(endpoint)).json() as { data: MonitorStation[] };
    expect(stations.some(station => station.canEdit)).toBe(true);
    await openNav(page, 'غرفة المراقبة');
    await expect(page).toHaveURL(/\/monitor-room$/);
    await page.getByRole('button', { name: 'إعدادات المراقبة' }).click();
    for (let index = 1; index <= 4; index++) {
      await page.getByRole('button', { name: 'إضافة قناة' }).click();
      await page.getByLabel('اسم القناة').last().fill('قناة ' + index);
      await page.getByLabel('رابط HTTPS').last().fill(fixtureHost + index + '.m3u8');
      if (index <= 3) await page.getByRole('checkbox', { name: 'عرض افتراضي' }).last().check();
    }
    const stationId = await page.getByRole('combobox', { name: 'المحطة' }).inputValue();
    const target = endpoint + '/' + stationId;
    await page.getByRole('button', { name: 'حفظ الإعدادات', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'قناة 3', exact: true })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: 'قناة 4', exact: true })).toBeDisabled();
    const { data } = await (await page.request.get(endpoint)).json() as { data: MonitorStation[] };
    const cfg = data.find(station => station.id === stationId)!.config;
    expect(cfg.revision).toBe(1);
    const write = (value: MonitorConfig) => page.request.put(target, { headers, data: value });
    expect((await write({ ...cfg, revision: 0 })).status()).toBe(409);
    expect((await write({ ...cfg, channels: cfg.channels.map(channel => ({ ...channel, url: 'http://localhost/stream' })) })).status()).toBe(400);
    expect((await reader.page.request.put(target, { headers, data: cfg })).status()).toBe(403);
    expect((await page.request.put(endpoint + '/unassigned-station', { headers, data: cfg })).status()).toBe(403);

    let manifestRequests = 0;
    await page.route(fixtureHost + '**', route => {
      manifestRequests++;
      const url = new URL(route.request().url());
      const cors = { 'access-control-allow-origin': '*' };
      if (url.pathname === '/segment.ts') {
        return route.fulfill({ headers: cors, contentType: 'video/mp2t',
          path: fileURLToPath(new URL('./fixtures/monitor-segment.ts.bin', import.meta.url)) });
      }
      const body = url.pathname === '/1.m3u8'
        ? '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.000,\nsegment.ts\n#EXT-X-ENDLIST\n'
        : 'malformed synthetic manifest';
      return route.fulfill({ status: 200, contentType: 'application/vnd.apple.mpegurl', headers: cors, body });
    });
    await page.getByRole('button', { name: 'تشغيل قناة 1', exact: true }).click();
    const hasHls = await page.frameLocator('iframe[title="بث قناة 1"]').locator('video').evaluate((video: HTMLVideoElement) => {
      const engine = (window as Window & { Hls?: { isSupported: () => boolean } }).Hls;
      return !!video.canPlayType('application/vnd.apple.mpegurl') || !!engine?.isSupported();
    });
    if (hasHls) {
      await expect(page.getByText('آخر اتصال ناجح', { exact: false })).toBeVisible();
    } else {
      await expect(page.getByText('هذا المتصفح لا يدعم تشغيل HLS.', { exact: false })).toBeVisible();
    }
    await page.getByRole('button', { name: 'تشغيل قناة 2', exact: true }).click();
    if (hasHls) {
      await expect(page.getByText('تعذّر تشغيل البث.', { exact: false }).first()).toBeVisible();
      await expect.poll(() => manifestRequests).toBeGreaterThan(0);
    } else {
      expect(manifestRequests).toBe(0);
    }
    const channelTwo = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'قناة 2', exact: true }) });
    await expect(channelTwo.getByText('newsroom-fixture.example.com', { exact: true })).toBeVisible();
    const initialFrame = await channelTwo.locator('iframe').elementHandle();
    const reconnect = channelTwo.getByRole('button', { name: 'إعادة اتصال قناة 2', exact: true });
    await reconnect.click();
    await expect.poll(() => initialFrame?.evaluate(node => node.isConnected)).toBe(false);
    await expect(reconnect).toBeFocused();
    await page.getByRole('button', { name: 'تشغيل صوت قناة 1' }).click();
    await page.getByRole('button', { name: 'تشغيل صوت قناة 2' }).click();
    await expect(page.getByRole('button', { name: 'تشغيل صوت قناة 1' })).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByRole('button', { name: 'كتم صوت قناة 2' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'كتم الكل' }).click();

    await page.setViewportSize({ width: 360, height: 800 });
    await expect(page.locator('iframe[src*="monitor-player"]')).toHaveCount(1);
    await expect(page.getByRole('combobox', { name: 'القناة النشطة' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    const primaryControl = await page.getByRole('button', { name: 'إيقاف قناة 1', exact: true }).boundingBox();
    const channelPicker = await page.getByRole('checkbox', { name: 'قناة 3', exact: true }).boundingBox();
    expect(primaryControl!.y).toBeLessThan(channelPicker!.y);
    await page.getByRole('checkbox', { name: 'قناة 3', exact: true }).uncheck();
    await page.getByRole('checkbox', { name: 'قناة 4', exact: true }).check();
    await page.reload();
    await expect(page.getByRole('checkbox', { name: 'قناة 4', exact: true })).toBeChecked();
    expect(admin.errors).toEqual([]);
    expect(reader.errors).toEqual([]);
  } finally {
    await reader.page.context().close();
    await page.context().close();
  }
});

test('monitor room and source settings stay readable in both themes on desktop and mobile', async ({ browser }, testInfo) => {
  const { page } = await signIn(browser, 'admin@akhbar.tv', { bypassCSP: true, serviceWorkers: 'block' });
  const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
  try {
    const { data } = await (await page.request.get(endpoint)).json() as { data: MonitorStation[] };
    const station = data.find(item => item.canEdit)!;
    const channel = { id: 'fb0b8085-8a8d-444a-a2da-9c979d45f98a', name: 'قناة اختبار المراقبة', format: 'hls', enabled: true, feedIds: [], url: fixtureHost + 'monitor.m3u8' };
    const saved = await page.request.put(endpoint + '/' + station.id, {
      headers, data: { ...station.config, channels: [channel], defaultIds: [channel.id] },
    });
    expect(saved.ok()).toBe(true);
    await page.goto('/monitor-room');
    await expect(page.getByRole('heading', { name: channel.name, exact: true })).toBeVisible();
    await page.addScriptTag({ content: axe });
    const issues: string[] = [];
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await expect.poll(() => page.locator('html').evaluate(node => ({
          dark: node.classList.contains('dark'), switching: node.classList.contains('theme-transition'),
        }))).toEqual({ dark: colorScheme === 'dark', switching: false });
        for (const screen of ['room', 'settings'] as const) {
          if (screen === 'settings') await page.getByRole('button', { name: 'إعدادات المراقبة' }).click();
          else {
            const luminance = async (element: ReturnType<typeof page.getByRole>) => element.evaluate(node => {
              const context = document.createElement('canvas').getContext('2d')!;
              context.fillStyle = getComputedStyle(node).backgroundColor;
              context.fillRect(0, 0, 1, 1);
              const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data, value => value / 255);
              return 0.2126 * r + 0.7152 * g + 0.0722 * b;
            });
            const panel = page.getByRole('region', { name: 'البث المباشر' });
            const panelLight = expect.poll(() => luminance(panel));
            if (colorScheme === 'dark') await panelLight.toBeLessThan(0.3);
            else await panelLight.toBeGreaterThan(0.8);
            expect(await luminance(page.getByText('البث متوقف', { exact: true }).locator('..'))).toBeLessThan(0.3);
          }
          if (process.env.MADAR_MONITOR_SCREENSHOTS === 'true') await page.screenshot({
            path: testInfo.outputPath(screen + '-' + colorScheme + '-' + width + '.png'),
            animations: 'disabled', fullPage: true,
          });
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
          const found = await page.evaluate(async () => {
            const result = await (window as unknown as { axe: { run: (scope: string, options: object) => Promise<{
              violations: { nodes: { target: string[]; failureSummary: string }[] }[];
            }> } }).axe.run('section[aria-labelledby="monitor-room-title"]', { runOnly: ['color-contrast'] });
            return result.violations.flatMap(issue => issue.nodes.map(node => node.target.join(' ') + ' ' + node.failureSummary));
          });
          issues.push(...found.map(issue => [screen, width, colorScheme, issue].join(' · ')));
          if (screen === 'settings') await page.getByRole('button', { name: 'رجوع إلى المراقبة' }).click();
        }
      }
    }
    expect(issues).toEqual([]);
  } finally {
    await page.context().close();
  }
});

test('linked RSS items support source filters, search and draft conversion', async ({ browser }) => {
  const { page, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { data } = await (await page.request.get(endpoint)).json() as { data: MonitorStation[] };
    const station = data.find(item => item.canEdit)!;
    const sources = ['الوكالة الأولى', 'الوكالة الثانية', 'مصدر غير مرتبط'].map((name, index) => ({
      id: 'monitor-rss-' + index, name, type: 'NEWS_AGENCY', reliabilityScore: 4,
      feedUrl: fixtureHost + 'feed-' + index + '.xml', feedEnabled: true,
    }));
    const seeded = await page.request.post('/api/v1/data/sync', { headers, data: {
      ops: sources.map(source => ({ c: 'sources', id: source.id, op: 'upsert', d: source })),
    } });
    expect((await seeded.json()).results.every((result: { ok: boolean }) => result.ok)).toBe(true);
    const result = await page.request.put(endpoint + '/' + station.id, { headers, data: {
      ...station.config, channels: [], defaultIds: [], feedIds: sources.slice(0, 2).map(source => source.id),
    } });
    expect(result.ok()).toBe(true);

    const titles = ['متابعة الموانئ', 'مؤتمر الطواقم', 'مادة غير مرتبطة'];
    await page.route('**/api/v1/data', async route => {
      const original = await route.fetch();
      const snapshot = await original.json();
      const now = new Date().toISOString();
      snapshot.collections.wires = sources.map((source, index) => {
        const id = 'monitor-wire-' + index;
        return { id, c: 'wires', v: snapshot.rev, p: index, d: {
          id, sourceId: source.id, sourceName: source.name, title: titles[index],
          summary: 'مادة اختبار من خلاصة المصدر', categories: [], publishedAt: now, fetchedAt: now,
        } };
      });
      await route.fulfill({ response: original, json: snapshot });
    });
    await page.goto('/monitor-room');
    await page.getByRole('combobox', { name: 'المحطة' }).selectOption(station.id);
    await expect(page.getByRole('heading', { name: titles[0] })).toBeVisible();
    await expect(page.getByRole('heading', { name: titles[2] })).toHaveCount(0);
    await page.getByRole('searchbox', { name: 'البحث في الخلاصات' }).fill('الموانئ');
    await expect(page.getByRole('heading', { name: titles[1] })).toHaveCount(0);
    await page.getByRole('searchbox', { name: 'البحث في الخلاصات' }).clear();
    await page.getByRole('combobox', { name: 'المصدر', exact: true }).selectOption(sources[1].id);
    await expect(page.getByRole('heading', { name: titles[1] })).toBeVisible();
    await expect(page.getByRole('heading', { name: titles[0] })).toHaveCount(0);
    await page.getByRole('button', { name: 'تحويل إلى مسودة خبر' }).click();
    await expect(page).toHaveURL(/\/news\/new$/);
    await expect(page.getByRole('textbox', { name: /العنوان الرئيسي للمادة الصحفية/ })).toHaveValue(titles[1]);
    expect(errors).toEqual([]);
  } finally {
    await page.context().close();
  }
});

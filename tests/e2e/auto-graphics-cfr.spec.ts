import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { ALL_FORMATS, BufferSource, EncodedPacketSink, Input } from 'mediabunny';
import { signIn } from './helpers';

test('portrait video keeps every frame at 25 and 30 fps despite a stalled renderer', async ({ browser, browserName }) => {
  test.skip(browserName !== 'chromium', 'Runs on the Chromium WebCodecs encoder');
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await page.goto('/media/auto-graphics');
    const work = page.locator('.ag-work');
    await work.getByRole('button', { name: 'الوضع الحر', exact: true }).click();
    const free = work.getByRole('region', { name: 'الوضع الحر' });
    await free.getByLabel('نص الفيديو').fill('المكتبة المتنقلة\nتبدأ جولتها الأسبوعية من الحي الشرقي\nخمسة أحياء تستقبل الفريق');
    await free.getByLabel('مصدر النص أو الصور').fill('مصدر الاختبار');
    await free.getByLabel('المقاس').selectOption('9:16');
    await free.getByLabel('مدة المشاهد بالثواني').fill('9');
    await free.getByRole('button', { name: 'إنشاء معاينة محلية' }).click();
    await free.getByRole('button', { name: 'تحرير الفيديو وتصديره' }).click();
    const encoders = () => page.evaluate(() => performance.getEntriesByType('resource')
      .filter(item => item.name.includes('/assets/fixedVideo-')).length);
    expect(await encoders()).toBe(0);
    for (const fps of [25, 30]) {
      const rate = work.getByLabel('معدل إطارات التصدير');
      if (fps === 30) await rate.selectOption('30');
      await page.evaluate(() => {
        const proto = CanvasRenderingContext2D.prototype;
        const original = proto.createRadialGradient;
        document.documentElement.removeAttribute('data-stall');
        let count = 0;
        proto.createRadialGradient = function (...args) {
          if (++count === 12) {
            proto.createRadialGradient = original;
            const until = performance.now() + 870;
            while (performance.now() < until) { /* simulate one long layout task */ }
            document.documentElement.dataset.stall = 'done';
          }
          return original.apply(this, args);
        };
      });
      const waiting = page.waitForEvent('download', { timeout: 25_000 });
      await work.getByRole('button', { name: /^تصدير الفيديو/ }).click();
      const download = await waiting;
      await expect(page.locator('html')).toHaveAttribute('data-stall', 'done');
      const path = test.info().outputPath('portrait-' + fps + '.' + download.suggestedFilename().split('.').pop());
      await download.saveAs(path);
      const input = new Input({ source: new BufferSource(await readFile(path)), formats: ALL_FORMATS });
      try {
        const video = await input.getPrimaryVideoTrack();
        expect(video).toBeTruthy();
        const times: number[] = [];
        for await (const packet of new EncodedPacketSink(video!).packets()) times.push(packet.timestamp);
        times.sort((a, b) => a - b);
        expect(times).toHaveLength(9 * fps);
        // WebM stores millisecond timecodes. Check every timestamp, not just the average.
        expect(Math.max(...times.map((time, i) => Math.abs(time - i / fps)))).toBeLessThan(0.00101);
        expect(await input.getPrimaryAudioTrack()).toBeNull();
        await expect(rate).toHaveValue(String(fps));
      } finally {
        input.dispose();
      }
    }
    expect(await encoders()).toBe(1);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('export closes the encoder on cancel and failure, then renders WebM with stereo audio', async ({ browser, browserName }) => {
  test.skip(browserName !== 'chromium', 'Requires Chromium WebCodecs');
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const downloads: string[] = [];
    page.on('download', file => downloads.push(file.suggestedFilename()));
    await page.goto('/media/auto-graphics');
    const work = page.locator('.ag-work');
    await page.evaluate(() => {
      const status = document.documentElement.dataset;
      const encoders = new Set<VideoEncoder>();
      window.VideoEncoder = class extends VideoEncoder {
        static isConfigSupported(config: VideoEncoderConfig) {
          return config.codec.startsWith('avc') ? Promise.resolve({ supported: false, config })
            : super.isConfigSupported(config);
        }
        encode(frame: VideoFrame, options?: VideoEncoderEncodeOptions) {
          encoders.add(this);
          status.active = String(encoders.size);
          return super.encode(frame, options);
        }
        close() {
          encoders.delete(this);
          status.active = String(encoders.size);
          super.close();
        }
      };
    });
    const submit = work.getByRole('button', { name: /^تصدير الفيديو/ });
    await submit.click();
    await expect(page.locator('html')).toHaveAttribute('data-active', '1');
    await work.getByRole('button', { name: /إلغاء التصدير/ }).click();
    await expect(page.locator('html')).toHaveAttribute('data-active', '0');
    await page.evaluate(() => {
      const proto = CanvasRenderingContext2D.prototype;
      const original = proto.createRadialGradient;
      let count = 0;
      proto.createRadialGradient = function (...args) {
        if (++count === 14) {
          proto.createRadialGradient = original;
          throw new Error('simulated render error');
        }
        return original.apply(this, args);
      };
    });
    await submit.click();
    await expect(work.getByText(/تعذّر إكمال التصدير/)).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-active', '0');
    expect(downloads).toEqual([]);
    await work.getByLabel('مدة الفيديو بالثواني').fill('6');
    // Local alignment marker, starting two seconds into the project.
    const wave = Buffer.alloc(16_044);
    wave.write('RIFF'); wave.writeUInt32LE(wave.length - 8, 4); wave.write('WAVEfmt ', 8);
    wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22);
    wave.writeUInt32LE(8000, 24); wave.writeUInt32LE(16000, 28);
    wave.writeUInt16LE(2, 32); wave.writeUInt16LE(16, 34);
    wave.write('data', 36); wave.writeUInt32LE(16_000, 40);
    for (let i = 0; i < 1600; i++) wave.writeInt16LE(Math.round(8000 * Math.sin(i * Math.PI / 8)), 44 + 2 * i);
    await work.getByLabel('ملف التعليق', { exact: true }).setInputFiles({ name: 'marker.wav', mimeType: 'audio/wav', buffer: wave });
    await expect(work.getByText('التعليق · marker.wav', { exact: true })).toBeVisible();
    await work.getByLabel('بدء التعليق عند الثانية').selectOption('2');
    await work.getByLabel('معدل إطارات التصدير').selectOption('30');
    const next = page.waitForEvent('download', { timeout: 25_000 });
    await submit.click();
    const file = await next;
    const path = test.info().outputPath('audio-30.webm');
    await file.saveAs(path);
    expect(downloads).toHaveLength(1);
    expect(file.suggestedFilename()).toMatch(/\.webm$/);
    const input = new Input({ source: new BufferSource(await readFile(path)), formats: ALL_FORMATS });
    try {
      const audio = await input.getPrimaryAudioTrack();
      expect(await audio?.getSampleRate()).toBe(48_000);
      expect(await audio?.getNumberOfChannels()).toBe(2);
      const video = await input.getPrimaryVideoTrack();
      let count = 0;
      for await (const packet of new EncodedPacketSink(video!).packets()) {
        expect(Math.abs(packet.timestamp - count++ / 30)).toBeLessThan(0.00101);
      }
      expect(count).toBe(180);
    } finally {
      input.dispose();
    }
    await expect(page.locator('html')).toHaveAttribute('data-active', '0');
    await page.evaluate(() => {
      const open = new Set<string>();
      const create = URL.createObjectURL, revoke = URL.revokeObjectURL;
      URL.createObjectURL = value => {
        const url = create(value);
        open.add(url);
        document.documentElement.dataset.urls = String(open.size);
        return url;
      };
      URL.revokeObjectURL = url => {
        open.delete(url);
        document.documentElement.dataset.urls = String(open.size);
        revoke(url);
      };
      const original = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        HTMLAnchorElement.prototype.click = original;
        throw new Error('simulated download error');
      };
    });
    const again = work.getByRole('button', { name: 'تنزيل الفيديو', exact: true });
    await again.click();
    await expect(work.getByText(/تعذّر التنزيل/)).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-urls', '0');
    const retry = page.waitForEvent('download');
    await again.click();
    expect((await readFile(await (await retry).path())).equals(await readFile(path))).toBe(true);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

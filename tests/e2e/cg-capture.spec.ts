import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test.use({ actionTimeout: 12_000 });

test('captures one selected display frame, stops sharing, and downloads a local PNG', async ({ browser }, info) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { page } = account;
    await page.addInitScript(() => {
      const captureState = { options: undefined as DisplayMediaStreamOptions | undefined, track: undefined as MediaStreamTrack | undefined };
      Object.assign(window, { captureState });
      Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
        value: async (options: DisplayMediaStreamOptions) => {
          captureState.options = options;
          const canvas = document.createElement('canvas');
          canvas.width = 640;
          canvas.height = 360;
          const stream = canvas.captureStream(8);
          captureState.track = stream.getVideoTracks()[0];
          const context = canvas.getContext('2d')!;
          const draw = () => {
            context.fillStyle = '#003641';
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.fillStyle = '#ffffff';
            context.font = '28px sans-serif';
            context.fillText('Madar CG · Test frame', 36, 185);
          };
          draw();
          const timer = window.setInterval(() => {
            if (captureState.track?.readyState === 'ended') window.clearInterval(timer);
            else draw();
          }, 125);
          return stream;
        },
      });
    });
    await page.route(/\/api\/v1\/cg(?:\/|$)/, route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/urgent')) return route.fulfill({ json: {
        items: [], fields: [], revision: 1, page: 0, pageCount: 1, total: 0,
      } });
      if (path !== '/api/v1/cg') return route.fulfill({ json: {} });
      return route.fulfill({ json: { canView: true, canConfigure: false, canEdit: false, canAir: false,
        stations: [{ id: 'gaza', name: 'غزة', configured: true, allowAir: false, modules: ['urgent'] }],
      } });
    });
    await page.goto('/breaking');
    await page.getByRole('button', { name: 'التقاط شاشة', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'معاينة لقطة الشاشة' });
    const preview = dialog.getByRole('img', { name: 'لقطة الشاشة المختارة' });
    await expect(preview).toBeVisible();
    await expect.poll(() => preview.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(640);
    expect(await page.evaluate(() => {
      const { options, track } = (window as unknown as {
        captureState: { options: DisplayMediaStreamOptions; track: MediaStreamTrack };
      }).captureState;
      return { options, state: track.readyState };
    })).toEqual({ options: { video: true, audio: false }, state: 'ended' });

    await page.screenshot({ path: info.outputPath('cg-screen-capture-preview.png') });
    const download = page.waitForEvent('download');
    await dialog.getByRole('link', { name: 'تنزيل PNG' }).click();
    const saved = await download;
    expect(saved.suggestedFilename()).toMatch(/^madar-screen-.*\.png$/);
    const bytes = await readFile((await saved.path())!);
    expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  } finally {
    await account.close();
  }
});

import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('service-mode graphics capture opens a JPEG in Madar without opening the bridge website', async ({ browser }) => {
  const { page, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const id = 'fe37d2ed39f14c008ae9bf8cb29ebe22';
    const receipt = 'test-capture-receipt';
    const jpeg = Buffer.from(await page.evaluate(() => document.createElement('canvas').toDataURL('image/jpeg').split(',')[1]), 'base64');
    const captures = '/api/v1/cg/gaza/output/captures';
    const shot = () => ({ id, state: 'ready', source: 'primary', kind: 'photo', completedAt: Date.now(), expiresAt: Date.now() + 60_000 });
    const requests: string[] = [];
    let popups = 0;
    page.on('popup', popup => { popups++; void popup.close(); });
    await page.route(/\/api\/v1\/cg(?:\/|$)/, route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === '/api/v1/cg') return route.fulfill({ json: { canConfigure: false, canEdit: true, canAir: true, canCapture: true,
        stations: [{ id: 'gaza', name: 'غزة', configured: true, allowAir: true, identityMode: 'service', captureEnabled: true,
          bridgeLiveUrl: 'https://bridge.example.test/live', modules: ['urgent', 'ticker'] }],
      } });
      if (path === captures) {
        requests.push(request.method());
        return route.fulfill({ json: { ...shot(), state: 'pending', captureReceipt: receipt } });
      }
      if (path === captures + '/' + id || path === captures + '/' + id + '/file') {
        requests.push(path.endsWith('/file') ? 'file' : 'status');
        expect(request.headers()['x-nrcs-capture']).toBe(receipt);
        return path.endsWith('/file') ? route.fulfill({ contentType: 'image/jpeg', body: jpeg }) : route.fulfill({ json: shot() });
      }
      if (path.endsWith('/urgent') || path.endsWith('/ticker/published')) return route.fulfill({ json: { items: [], fields: [], revision: 1, page: 0, pageCount: 1, total: 0 } });
      return route.fulfill({ json: {} });
    });
    await page.goto('/breaking');
    const capture = page.getByRole('button', { name: /التقاط صورة من البث/ });
    await expect(capture).toHaveCount(1);
    await expect(page.getByRole('link', { name: /التقاط صورة من البث/ })).toHaveCount(0);
    await capture.click();
    const dialog = page.getByRole('dialog', { name: 'صورة من خرج البث' });
    await expect(dialog.getByRole('img', { name: 'صورة ملتقطة من خرج البث' })).toBeVisible();
    await expect(dialog.getByText('المصدر الرئيسي')).toBeVisible();
    expect(requests).toEqual(['POST', 'status', 'file']);
    expect(popups).toBe(0);
    await page.keyboard.press('Escape');
    await page.getByRole('tab', { name: 'شريط الأخبار', exact: true }).click();
    await expect(capture).toHaveCount(1);
    expect(errors).toEqual([]);
  } finally {
    await page.context().close();
  }
});

test('linked broadcast capture polls for its JPEG and downloads the displayed image', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { page } = account;
    const capturePath = '/api/v1/cg/gaza/output/captures';
    const captureId = 'fe37d2ed39f14c008ae9bf8cb29ebe22';
    const jpeg = Buffer.from(await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 2;
      canvas.height = 2;
      return canvas.toDataURL('image/jpeg').split(',')[1];
    }), 'base64');
    let posts = 0;
    let reads = 0;
    let files = 0;
    let canCapture = true;

    await page.route(/\/api\/v1\/cg(?:\/|$)/, route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === '/api/v1/cg') return route.fulfill({ json: {
        canView: true, canConfigure: false, canEdit: true, canAir: true, canCapture: true,
        stations: [{ id: 'gaza', name: 'غزة', configured: true, allowAir: true, identityMode: 'linked',
          captureEnabled: true, bridgeLiveUrl: 'https://bridge.example.test/live', modules: ['urgent'] }],
      } });
      if (path.endsWith('/identity')) return route.fulfill({ json: {
        username: 'test', subject: 'madar:test', permissions: { urgent: 'air', capture: canCapture }, airEnabled: true,
      } });
      const pending = { id: captureId, state: 'pending', kind: 'photo', source: '', completedAt: 0, expiresAt: 0 };
      if (path === capturePath) {
        expect(request.method()).toBe('POST');
        expect(request.postData()).toBeNull();
        expect(request.headers()['x-newsroom-subject']).toBeUndefined();
        posts++;
        if (posts > 1) return route.fulfill({ status: 503, json: { code: 'capture_no_source', error: 'خرج البث غير متاح' } });
        return route.fulfill({ json: pending });
      }
      if (path === capturePath + '/' + captureId) {
        reads++;
        return route.fulfill({ json: reads === 1 ? pending : {
          ...pending, state: 'ready', source: 'backup', completedAt: Date.now(), expiresAt: Date.now() + 6_000,
        } });
      }
      if (path === capturePath + '/' + captureId + '/file') {
        expect(request.method()).toBe('GET');
        expect(request.headers()['x-nrcs-client']).toBe('web');
        files++;
        return route.fulfill({ contentType: 'image/jpeg', body: jpeg });
      }
      if (path.endsWith('/urgent')) return route.fulfill({ json: {
        items: [], fields: [], revision: 1, page: 0, pageCount: 1, total: 0,
      } });
      return route.fulfill({ json: {} });
    });

    await page.goto('/breaking');
    const capture = page.getByRole('button', { name: /التقاط صورة من البث/ });
    await expect(capture).toHaveCount(1);
    await expect(page.getByRole('link', { name: /التقاط صورة من البث/ })).toHaveCount(0);
    await capture.click();
    await expect(capture).toBeDisabled();
    await expect(page.getByText('جارٍ التقاط الصورة…')).toBeVisible();
    const preview = page.getByRole('img', { name: 'صورة ملتقطة من خرج البث' });
    await expect(preview).toBeVisible();
    await expect.poll(() => preview.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(2);
    await expect(preview).toHaveAttribute('src', /^blob:/);
    await expect(page.getByText('المصدر الاحتياطي', { exact: true })).toBeVisible();
    const downloadLink = page.getByRole('link', { name: 'تنزيل الصورة' });
    await expect(downloadLink).toHaveAttribute('href', (await preview.getAttribute('src'))!);
    const downloaded = page.waitForEvent('download');
    await downloadLink.click();
    expect((await downloaded).suggestedFilename()).toBe('broadcast-output.jpg');
    expect({ posts, reads, files }).toEqual({ posts: 1, reads: 2, files: 1 });
    await expect(page.getByText(/انتهت صلاحية الصورة/)).toBeVisible();
    await expect(preview).toHaveCount(0);
    await expect(downloadLink).toHaveCount(0);
    await page.getByRole('button', { name: 'التقاط صورة جديدة' }).click();
    await expect(page.getByText('خرج البث غير متاح')).toBeVisible();
    await expect(page.getByRole('button', { name: 'إعادة المحاولة' })).toBeEnabled();

    canCapture = false;
    await page.reload();
    await expect(page.getByRole('tab', { name: 'العواجل' })).toBeVisible();
    await expect(capture).toHaveCount(0);
    await expect(page.getByRole('link', { name: /التقاط صورة من البث/ })).toHaveCount(0);
    expect(account.errors).toEqual([]);
  } finally {
    await account.close();
  }
});

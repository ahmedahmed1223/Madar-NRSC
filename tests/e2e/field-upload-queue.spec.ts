import { mp3Fixture, sizedMp4Fixture } from '../uploadFixtures';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('queues multiple encrypted files offline, retains pause on reload, and resumes without duplicates', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'reporter@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  const connection = page.context();
  const fullSize = 2 * 1024 * 1024 + 51;
  const bytes = sizedMp4Fixture(fullSize, 197);
  const stamp = crypto.randomUUID();
  const longFile = 'field-' + stamp + '.mp4';
  const shortFile = 'paused-' + stamp + '.mp3';
  const chunks: number[] = [];
  let interrupted = false;
  let acknowledgeFirstChunk!: () => void;
  let releaseInterruptedRequest!: () => void;
  const firstChunkAcknowledged = new Promise<void>(resolve => { acknowledgeFirstChunk = resolve; });
  const holdInterruptedRequest = new Promise<void>(resolve => { releaseInterruptedRequest = resolve; });
  try {
    await page.route('**/api/v1/media/resumable/upl-*', async route => {
      if (route.request().method() !== 'PUT') { await route.continue(); return; }
      const offset = Number(route.request().headers()['x-upload-offset']);
      chunks.push(offset);
      if (!interrupted) {
        const ack = await route.fetch();
        expect(ack.ok()).toBeTruthy();
        interrupted = true;
        acknowledgeFirstChunk();
        await holdInterruptedRequest;
        await route.abort('connectionreset').catch(() => {});
        return;
      } else await route.continue();
    });
    await page.goto('/media/field-uploads');
    const queue = page.getByRole('region', { name: 'الرفع الميداني' });
    await expect(queue.getByRole('button', { name: 'إضافة ملفات' })).toBeEnabled();
    await connection.setOffline(true);
    await queue.getByLabel('ملفات الرفع الميداني', { exact: true }).setInputFiles([
      { name: longFile, mimeType: 'video/mp4', buffer: bytes },
      { name: shortFile, mimeType: 'audio/mpeg', buffer: mp3Fixture },
    ]);
    const first = queue.locator('li').filter({ hasText: longFile });
    const second = queue.locator('li').filter({ hasText: shortFile });
    await expect(first.getByText('بانتظار الرفع من هذا الجهاز', { exact: false })).toBeVisible();
    await expect(second.getByRole('button', { name: 'إيقاف مؤقت' })).toBeEnabled();
    await second.getByRole('button', { name: 'إيقاف مؤقت' }).click();
    await expect(second.getByText('متوقف مؤقتًا', { exact: false })).toBeVisible();
    await connection.setOffline(false);
    // Reload while the browser still holds the old claim after the server confirmed its first chunk.
    // The new page must recover without waiting for the lease timeout.
    await firstChunkAcknowledged;
    await page.reload();
    releaseInterruptedRequest();
    await expect(second.getByText('متوقف مؤقتًا', { exact: false })).toBeVisible();
    await expect.poll(() => chunks, { timeout: 17_000 }).toEqual([0, 2 * 1024 * 1024]);
    await expect(first.getByText('تم الرفع', { exact: false })).toBeVisible({ timeout: 32_000 });
    await expect(first.getByText('مكان الحفظ الفعلي', { exact: false })).toContainText('خادم مدار');
    expect(interrupted).toBeTruthy();
    await second.getByRole('button', { name: 'استئناف' }).click();
    await expect(second.getByText('تم الرفع', { exact: false })).toBeVisible();
    const result = await page.request.get('/api/v1/data');
    const catalog = (await result.json()).collections.media;
    const media = catalog.filter((entry: { d: { fileName: string } }) => entry.d.fileName === longFile);
    expect(media).toHaveLength(1);
    const binary = await page.request.get(media[0].d.url);
    expect(binary.ok()).toBeTruthy();
    expect((await binary.body()).equals(bytes)).toBeTruthy();
  } finally {
    releaseInterruptedRequest();
    await connection.setOffline(false);
    await close();
  }
});

test('recovers a half-copied upload after the browser storage quota is exhausted', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'reporter@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  const context = page.context();
  const name = 'recover-local-copy-' + crypto.randomUUID() + '.mp4';
  const bytes = sizedMp4Fixture(4 * 1024 * 1024 + 87, 31);
  const file = { name, mimeType: 'video/mp4', buffer: bytes };
  const uncaught: string[] = [];
  page.on('pageerror', error => uncaught.push(error.message));
  try {
    await page.goto('/media/field-uploads');
    const queue = page.getByRole('region', { name: 'الرفع الميداني', exact: true });
    const input = queue.getByLabel('ملفات الرفع الميداني', { exact: true });
    await expect(input).toBeEnabled();
    await context.setOffline(true);
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      let quotaReached = false;
      IDBObjectStore.prototype.put = function (value, key) {
        if (this.transaction.db.name === 'madar-field-media-v1' && this.name === 'chunks') {
          if (String(key).endsWith(':1') && !quotaReached) {
            quotaReached = true;
            throw new DOMException('Synthetic quota while writing the second encrypted chunk', 'QuotaExceededError');
          }
          this.transaction.addEventListener('complete', () => document.body.setAttribute('data-field-first-chunk-committed', 'true'), { once: true });
        }
        return put.call(this, value, key);
      };
    });
    await input.setInputFiles(file);
    const row = queue.locator('li').filter({ hasText: name });
    await expect(row).toContainText('مساحة الجهاز غير كافية. احتفظ بالملف الأصلي، وحرّر مساحة ثم أعد اختياره.');
    await expect(page.locator('body')).toHaveAttribute('data-field-first-chunk-committed', 'true');
    const remaining = await page.evaluate(() => new Promise<number>((resolve, reject) => {
      const open = indexedDB.open('madar-field-media-v1');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const count = open.result.transaction('chunks').objectStore('chunks').count();
        count.onerror = () => { open.result.close(); reject(count.error); };
        count.onsuccess = () => { open.result.close(); resolve(count.result); };
      };
    }));
    expect(remaining).toBe(0);

    // The injected storage failure occurs once, as if disk space was freed between attempts.
    await row.getByLabel('إعادة اختيار الملف').setInputFiles(file);
    await expect(row).toContainText('بانتظار الرفع من هذا الجهاز');
    await context.setOffline(false);
    await expect(row).toContainText('تم الرفع', { timeout: 25_000 });
    const response = await page.request.get('/api/v1/data');
    const media = (await response.json()).collections.media.filter((entry: { d: { fileName: string } }) => entry.d.fileName === name);
    expect(media).toHaveLength(1);
    expect((await (await page.request.get(media[0].d.url)).body()).equals(bytes)).toBe(true);
    expect(uncaught).toEqual([]);
  } finally {
    await context.setOffline(false);
    await close();
  }
});

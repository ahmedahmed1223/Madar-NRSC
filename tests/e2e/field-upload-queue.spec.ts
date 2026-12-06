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

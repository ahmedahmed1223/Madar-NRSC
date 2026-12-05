import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('queues multiple encrypted files offline, retains pause on reload, and resumes without duplicates', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'reporter@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  const connection = page.context();
  const fullSize = 2 * 1024 * 1024 + 51;
  const bytes = Buffer.alloc(fullSize, 197);
  const stamp = Date.now().toString(36);
  const longFile = 'field-' + stamp + '.mp4';
  const shortFile = 'paused-' + stamp + '.mp3';
  const chunks: number[] = [];
  let interrupted = false;
  try {
    await page.route('**/api/v1/media/resumable/upl-*', async route => {
      if (route.request().method() !== 'PUT') { await route.continue(); return; }
      const offset = Number(route.request().headers()['x-upload-offset']);
      chunks.push(offset);
      if (!interrupted) {
        const ack = await route.fetch();
        expect(ack.ok()).toBeTruthy();
        interrupted = true;
        await route.abort('connectionreset');
      } else await route.continue();
    });
    await page.goto('/media/field-uploads');
    const queue = page.getByRole('region', { name: 'الرفع الميداني' });
    await expect(queue.getByRole('button', { name: 'إضافة ملفات' })).toBeEnabled();
    await connection.setOffline(true);
    await queue.getByLabel('ملفات الرفع الميداني', { exact: true }).setInputFiles([
      { name: longFile, mimeType: 'video/mp4', buffer: bytes },
      { name: shortFile, mimeType: 'audio/mpeg', buffer: Buffer.from([16, 19, 22, 25]) },
    ]);
    const first = queue.locator('li').filter({ hasText: longFile });
    const second = queue.locator('li').filter({ hasText: shortFile });
    await expect(first.getByText('بانتظار الرفع من هذا الجهاز', { exact: false })).toBeVisible();
    await expect(second.getByRole('button', { name: 'إيقاف مؤقت' })).toBeEnabled();
    await second.getByRole('button', { name: 'إيقاف مؤقت' }).click();
    await expect(second.getByText('متوقف مؤقتًا', { exact: false })).toBeVisible();
    await connection.setOffline(false);
    await page.reload();
    await expect(second.getByText('متوقف مؤقتًا', { exact: false })).toBeVisible();
    await expect(first.getByText('تم الرفع', { exact: false })).toBeVisible({ timeout: 32_000 });
    await expect(first.getByText('مكان الحفظ الفعلي', { exact: false })).toContainText('خادم مدار');
    expect(interrupted).toBeTruthy();
    expect(chunks).toEqual([0, 2 * 1024 * 1024]);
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
    await connection.setOffline(false);
    await close();
  }
});

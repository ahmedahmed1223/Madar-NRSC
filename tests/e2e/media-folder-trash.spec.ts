import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const headers = { 'X-NRCS-Client': 'web' };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Ff6kAAAAASUVORK5CYII=', 'base64');

test('Istanbul media operator restores a folder and its original file from the library trash', async ({ browser }, info) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const collections = (await (await admin.page.request.get('/api/v1/data')).json()).collections;
  const member = collections.users.find((row: { d: { email: string } }) => row.d.email === 'media@akhbar.tv');
  const scoped = await admin.page.request.post('/api/v1/data/sync', { headers, data: { ops: [{ c: 'users', id: member.id, op: 'upsert', baseV: member.v,
    d: { ...member.d, stationId: 'istanbul' } }] } });
  expect((await scoped.json()).results[0].ok).toBe(true);
  const owner = await signIn(browser, 'media@akhbar.tv', { serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  const page = owner.page;
  try {
    await page.goto('/media');
    const folders = page.getByRole('region', { name: 'مجلدات الوسائط' });
    const folderName = 'مجلد إسطنبول لاختبار الاستعادة';
    const fileName = 'صورة اختبار الاستعادة';
    await folders.getByRole('button', { name: 'مجلد جديد', exact: true }).click();
    const form = page.getByRole('dialog', { name: 'مجلد وسائط جديد' });
    await form.getByLabel('اسم المجلد').fill(folderName);
    await form.getByRole('button').last().click();
    await expect(folders.getByRole('button', { name: folderName, exact: true })).toBeVisible();
    const rows = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
    const folder = () => rows().then(data => data.mediaFolders.find((row: { d: { name: string } }) => row.d.name === folderName));
    await expect.poll(async () => (await folder())?.d.stationId).toBe('istanbul');
    const folderId = (await folder()).id;
    const upload = await page.request.post('/api/v1/media/upload', { headers: { ...headers, 'Content-Type': 'image/png', 'X-File-Name': 'qa-folder.png' }, data: png });
    expect(upload.status(), await upload.text()).toBe(201);
    const url = (await upload.json()).data.url;
    const id = 'qa-folder-trash-original-file';
    const saved = await page.request.post('/api/v1/data/sync', { headers, data: { ops: [{ c: 'media', id, op: 'upsert', d: {
      id, title: fileName, fileName: 'qa-folder.png', mediaType: 'IMAGE', url, ownerId: member.id, uploadedById: member.id, folderId, tags: [] } }] } });
    expect((await saved.json()).results[0].ok).toBe(true);
    expect((await page.request.get(url)).body()).toBeDefined();
    await page.reload();
    await folders.getByRole('button', { name: folderName, exact: true }).click();
    // A live file prevents folder deletion even if the UI has only one record.
    await folders.getByRole('button', { name: 'حذف المجلد', exact: true }).click();
    await expect(page.getByText('انقل وسائط المجلد ومجلداته الفرعية قبل حذفه', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'نقل إلى سلة المحذوفات: ' + fileName, exact: true }).click();
    const fileConfirm = page.getByRole('alertdialog');
    await fileConfirm.getByRole('button', { name: 'نقل إلى سلة المحذوفات', exact: true }).click();
    await expect(page.getByRole('button', { name: 'معاينة المادة: ' + fileName, exact: true })).toHaveCount(0);
    const trash = async () => (await (await page.request.get('/api/v1/trash', { params: { section: 'media' } })).json()).data.items;
    await expect.poll(async () => (await trash()).some((item: { id: string }) => item.id === id)).toBe(true);
    await folders.getByRole('button', { name: 'حذف المجلد', exact: true }).click();
    await page.getByRole('alertdialog', { name: 'حذف المجلد' }).getByRole('button', { name: 'نقل إلى السلة' }).click();
    await expect.poll(async () => (await trash()).some((item: { id: string }) => item.id === folderId)).toBe(true);
    expect(await folder()).toBeUndefined();
    await page.goto('/trash/media');
    await expect(page.getByRole('button', { name: 'استعادة ' + folderName })).toBeVisible();
    await expect(page.getByText('مجلدات الوسائط', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'حذف نهائي ' + folderName })).toHaveCount(0);
    await page.getByRole('button', { name: 'استعادة ' + fileName }).click();
    await expect(page.getByRole('alert')).toContainText('استعد مجلد المادة من سلة المحذوفات أولًا');
    await page.screenshot({ path: info.outputPath('trash-protected-restore-mobile.png') });
    await page.getByRole('button', { name: 'استعادة ' + folderName }).click();
    await expect(page.getByRole('button', { name: 'استعادة ' + folderName })).toHaveCount(0);
    await page.getByRole('button', { name: 'استعادة ' + fileName }).click();
    await expect(page.getByRole('button', { name: 'استعادة ' + fileName })).toHaveCount(0);
    await page.goto('/media');
    await folders.getByRole('button', { name: folderName, exact: true }).click();
    await expect(page.getByRole('button', { name: 'معاينة المادة: ' + fileName, exact: true })).toBeVisible();
    const restored = (await rows()).media.find((row: { id: string }) => row.id === id);
    expect(restored.d.folderId).toBe(folderId);
    expect(restored.d.url).toBe(url);
    const file = await page.request.get(url);
    expect(file.status()).toBe(200);
    expect(await file.body()).toEqual(png);
    expect(owner.errors).toEqual([]);
  } finally {
    await owner.page.context().close();
    await admin.page.context().close();
  }
});

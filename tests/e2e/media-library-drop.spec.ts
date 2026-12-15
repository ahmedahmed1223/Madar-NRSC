import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { mp3Fixture } from '../uploadFixtures';
import { signIn } from './helpers';

test('previews dropped files before upload and preserves nested folders in the library', async ({ browser }, info) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    let started = 0;
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().includes('/api/v1/media/resumable')) started++;
    });
    await page.goto('/media');
    const target = page.getByRole('group', { name: 'إجراءات مكتبة الوسائط' });
    const dataTransfer = await page.evaluateHandle(bytes => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(bytes)], 'report.mp3', { type: 'audio/mpeg' }));
      transfer.items.add(new File(['text'], 'notes.txt', { type: 'text/plain' }));
      return transfer;
    }, Array.from(mp3Fixture));
    await target.dispatchEvent('dragover', { dataTransfer });
    await target.dispatchEvent('drop', { dataTransfer });
    const modal = page.getByRole('dialog', { name: 'رفع ملفات ومجلدات' });
    await expect(modal.getByText('1 ملف صالح · 1 مستبعد')).toBeVisible();
    await modal.getByRole('button', { name: 'إلغاء', exact: true }).click();
    expect(started).toBe(0);

    const directory = info.outputPath('dropFolder');
    const name = 'interview-' + Date.now() + '.mp3';
    await mkdir(join(directory, 'nested'), { recursive: true });
    await writeFile(join(directory, 'nested', name), mp3Fixture);
    const picker = page.getByLabel('مجلد المكتبة للرفع', { exact: true });
    await picker.setInputFiles(directory);
    await modal.getByText('1 ملف صالح · 0 مستبعد').click();
    await expect(modal.getByText('dropFolder/nested/' + name)).toBeVisible();
    await modal.getByRole('button', { name: /إضافة إلى قائمة الرفع/ }).click();
    await expect(modal.getByRole('button', { name: 'متابعة الرفع' })).toBeVisible();
    await expect(modal.getByRole('alert')).toHaveCount(0);
    await modal.getByRole('button', { name: 'إغلاق', exact: true }).last().click();
    await expect.poll(async () => {
      const { collections } = await (await page.request.get('/api/v1/data')).json();
      const media = collections.media.filter((r: { d: { fileName: string } }) => r.d.fileName === name);
      const folder = (id: string) => collections.mediaFolders.find((r: { id: string }) => r.id === id)?.d;
      const child = folder(media[0]?.d.folderId);
      return [media.length, child?.name, folder(child?.parentId)?.name];
    }, { timeout: 20000 }).toEqual([1, 'nested', 'dropFolder']);
    await picker.setInputFiles(directory);
    await modal.getByRole('button', { name: /إضافة إلى قائمة الرفع/ }).click();
    await expect(modal.getByText(/يوجد ملف بنفس الاسم والحجم/)).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

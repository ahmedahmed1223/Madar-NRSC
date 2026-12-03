import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('opens the watched folder from its address and manages a department alert on mobile', async ({ browser }) => {
  const session = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 360, height: 800 }, serviceWorkers: 'block' });
  const { page } = session;
  const watchRequests: unknown[] = [];
  try {
    await page.route('**/api/v1/storage/destinations**', async route => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/watch')) {
        watchRequests.push(route.request().postDataJSON());
        await route.fulfill({ json: { data: true } });
      } else if (url.pathname.endsWith('/activity')) {
        await route.fulfill({ json: { data: [{ id: '1', employee: 'مصور المحطة', action: 'STORAGE_FILE_DOWNLOAD',
          file: 'وردية/مواد المونتاج/مقابلة.mp4', at: '2026-12-03T13:00:00Z' }] } });
      } else if (url.pathname.endsWith('/destinations')) {
        await route.fulfill({ json: { data: [
          { id: 'dbx-news', label: 'تحرير المحطة', provider: 'dropbox', stationId: 'main', writable: true },
          { id: 'dbx-field', label: 'ملفات الميدان', provider: 'dropbox', stationId: 'main', writable: false },
        ] } });
      } else {
        const expected = 'وردية/مواد المونتاج';
        await route.fulfill({ json: { data: { entries: url.searchParams.get('folder') === expected
          ? [{ name: 'مقابلة.mp4', folder: false, size: 800, modifiedAt: '2026-12-03T13:00:00Z' }] : [],
          watches: watchRequests.length ? [{ path: expected, recipient: { type: 'department', id: 'montage' } }] : [],
        } } });
      }
    });
    await page.goto('/media/storage/dbx-news/' + encodeURIComponent('وردية/مواد المونتاج'));
    const dialog = page.getByRole('dialog', { name: 'مجلدات التخزين المتصلة' });
    await expect(dialog.getByText('مقابلة.mp4', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    await dialog.getByRole('combobox', { name: 'المستلم' }).selectOption('department');
    await dialog.getByRole('combobox', { name: 'القسم' }).selectOption('montage');
    await dialog.getByRole('button', { name: 'متابعة الملفات الجديدة' }).click();
    await expect(dialog.getByRole('button', { name: 'إيقاف المتابعة' })).toBeVisible();
    expect(watchRequests).toEqual([{ folder: 'وردية/مواد المونتاج', enabled: true, recipient: { type: 'department', id: 'montage' } }]);
    await dialog.getByRole('button', { name: 'سجل نشاط الموظفين' }).click();
    await expect(dialog.getByRole('region', { name: 'سجل نشاط الموظفين' }).getByText('مصور المحطة · تنزيل ملف')).toBeVisible();
    await dialog.getByRole('button', { name: 'إغلاق', exact: true }).last().click();
    await expect(page).toHaveURL(/\/media$/);
    await expect(dialog).toHaveCount(0);
  } finally {
    await session.close();
  }
});

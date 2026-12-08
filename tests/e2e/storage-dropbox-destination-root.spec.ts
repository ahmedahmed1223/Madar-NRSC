import { expect, test } from '@playwright/test';
import { openSettingsSection, signIn } from './helpers';

const endpoint = '**/api/v1/storage/destinations/configuration';

test('uses the Dropbox service root on mobile and only requests folder creation when explicitly saving', async ({ browser }) => {
  const session = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 360, height: 800 }, serviceWorkers: 'block' });
  const { page } = session;
  const remote = 'madar-account-dropbox-fixture';
  let saved = false;
  try {
    await page.route(endpoint, route => {
      if (route.request().method() === 'POST') {
        expect(route.request().postDataJSON()).toMatchObject({ remote, root: '/الأرشيف', createMissingRoot: true });
        saved = true;
        return route.fulfill({ status: 201, json: { data: { id: 'archive' } } });
      }
      return route.fulfill({ json: { data: {
        accounts: [{ remote, label: 'Dropbox الفريق', provider: 'dropbox', native: true }],
        stations: [{ id: 'gaza', name: 'غزة' }], destinations: [],
      } } });
    });
    await page.route(endpoint + '/dropbox-service-root', route => {
      expect(route.request().postDataJSON()).toEqual({ remote });
      return route.fulfill({ json: { data: { root: '/الأرشيف' } } });
    });
    await page.route(endpoint + '/test', route => {
      const options = route.request().postDataJSON();
      expect(options).toMatchObject({ remote, root: '/الأرشيف', createMissingRoot: false });
      return route.fulfill({ json: { data: { accountType: 'team', ...(options.check === 'write' ? { write: 'folder' } : { read: 'listing' }) } } });
    });
    await page.goto('/settings');
    await openSettingsSection(page, 'التخزين');
    await page.getByText('حسابات التخزين والوجهات المتصلة', { exact: true }).click();
    await page.getByRole('textbox', { name: 'اسم الوجهة', exact: true }).fill('أرشيف العمل');
    await page.getByRole('combobox', { name: 'حساب التخزين', exact: true }).selectOption(remote);
    await page.getByRole('combobox', { name: 'المحطة', exact: true }).selectOption('gaza');
    const root = page.getByRole('textbox', { name: 'مسار المجلد في الحساب', exact: true });
    await page.getByRole('button', { name: 'استخدام مجلد اتصال الخدمات', exact: true }).click();
    await expect(root).toHaveValue('/الأرشيف');
    const mkdir = page.getByRole('checkbox', { name: 'إنشاء مجلد الوجهة عند الحفظ إذا كان المسار غير موجود', exact: true });
    await expect(mkdir).toHaveCount(0);
    await page.getByRole('checkbox', { name: 'السماح بالرفع وإدارة الملفات لمن لديه الصلاحية', exact: true }).check();
    await mkdir.check();
    await page.getByRole('button', { name: 'فحص القراءة', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'حساب فريق: نجح عرض المجلد، ولم تتوفر عيّنة ملف' })).toBeVisible();
    await page.getByRole('button', { name: 'فحص إذن الكتابة', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'حساب فريق: إذن الكتابة متاح، ولا يظهر قيد القراءة فقط' })).toBeVisible();
    expect(saved).toBe(false);
    await page.getByRole('button', { name: 'إضافة وجهة', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'أُضيفت الوجهة' })).toBeVisible();
    expect(saved).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  } finally { await session.close(); }
});

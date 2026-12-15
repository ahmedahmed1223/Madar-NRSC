import { expect, test } from '@playwright/test';
import { openSettingsSection, signIn } from './helpers';

for (const { device, width, height } of [{ device: 'desktop', width: 1440, height: 900 }, { device: 'phone', width: 390, height: 844 }]) {
  test('independent storage destinations and visible action results on ' + device, async ({ browser }) => {
    // Keep the routed provider status deterministic across WebKit reloads.
    const admin = await signIn(browser, 'admin@akhbar.tv', { viewport: { width, height }, serviceWorkers: 'block' });
    const { page } = admin;
    const mediaTarget = device === 'desktop' ? 'dropbox' : 'nas';
    const backupTarget = device === 'desktop' ? 'nas' : 'gdrive';
    const scheduledBackups = device !== 'desktop';
    try {
      page.setDefaultTimeout(10_000);
      const status = (await (await page.request.get('/api/v1/storage/status')).json()).data;
      await page.route('**/api/v1/storage/status', route => route.fulfill({ json: {
        success: true, data: { ...status, dropbox: { ...status.dropbox, connected: true }, share: { ...status.share, mode: 'direct' } },
      } }));
      await page.route('**/api/v1/db/backup-status', route => route.fulfill({ json: {
        success: true, data: { primaryTarget: 'local', primaryConfigured: true, primaryDestinations: { dropbox: false, gdrive: true, nas: true } },
      } }));
      await page.route('**/api/v1/storage/dropbox/verify', route => route.fulfill({ json: {
        success: true, data: { credentials: 'verified', read: 'verified', write: 'missing_scope' },
      } }));
      await page.goto('/settings');
      await openSettingsSection(page, 'التخزين');
      const destinations = page.getByRole('tab', { name: 'الحسابات والوجهات' });
      const retention = page.getByRole('tab', { name: 'الحفظ والنسخ' });
      await expect(destinations).toHaveAttribute('aria-selected', 'true');
      await destinations.press('ArrowLeft');
      await expect(retention).toBeFocused();
      await expect(retention).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByRole('tabpanel', { name: 'الحفظ والنسخ' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.getByRole('combobox', { name: 'التخزين الأساسي للوسائط', exact: true }).selectOption(mediaTarget);
      await page.getByRole('combobox', { name: 'التخزين الأساسي للنسخ الاحتياطية', exact: true }).selectOption(backupTarget);
      const schedule = page.getByRole('checkbox', { name: 'تشغيل النسخ الاحتياطية المجدولة' });
      await schedule.setChecked(scheduledBackups);
      await destinations.click();
      await expect(page.getByRole('status').filter({ hasText: 'تعديلات التخزين بانتظار الحفظ' })).toBeVisible();
      await retention.click();
      await expect(page.getByRole('combobox', { name: 'التخزين الأساسي للوسائط', exact: true })).toHaveValue(mediaTarget);
      await page.getByRole('button', { name: 'حفظ إعدادات التخزين' }).click();
      await expect(page.getByRole('status').filter({ hasText: 'حُفظت إعدادات التخزين.' })).toBeVisible();
      const settings = (await (await page.request.get('/api/v1/data')).json()).collections.settings[0].d;
      expect(settings.storage).toMatchObject({
        primaryMedia: mediaTarget, primaryBackups: backupTarget, scheduledBackups,
      });
      await page.reload();
      await openSettingsSection(page, 'التخزين');
      await page.getByRole('tab', { name: 'الحفظ والنسخ' }).click();
      await expect(schedule).toHaveJSProperty('checked', scheduledBackups);
      await page.getByRole('tab', { name: 'اتصال الخدمات' }).click();
      await page.getByRole('button', { name: 'فحص أذونات القراءة والكتابة' }).click();
      const toast = page.getByRole('alert').filter({ hasText: 'الإذن غير ممنوح' });
      await expect(toast).toBeVisible();
      const viewport = page.viewportSize();
      const box = await toast.boundingBox();
      expect(box?.y).toBeGreaterThanOrEqual(0);
      expect(box && viewport && box.y + box.height <= viewport.height).toBe(true);
      await expect(page.getByText('التفويض الحالي لا يمنح كل أذونات نقل الملفات.')).toBeVisible();
      await page.getByRole('button', { name: 'فتح نموذج تجديد التفويض' }).click();
      await expect(page.getByRole('radio', { name: 'مساحة الفريق (Team Space)' })).toBeVisible();
    } finally {
      await admin.close();
    }
  });
}

test('allows disabling primary backups without disabling media storage', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1440, height: 900 } });
  const { page } = admin;
  try {
    page.setDefaultTimeout(10_000);
    await page.goto('/settings');
    await openSettingsSection(page, 'التخزين');
    await page.getByRole('tab', { name: 'الحفظ والنسخ' }).click();
    const media = page.getByRole('combobox', { name: 'التخزين الأساسي للوسائط', exact: true });
    const backups = page.getByRole('combobox', { name: 'التخزين الأساسي للنسخ الاحتياطية', exact: true });
    expect(await media.locator('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value))).not.toContain('none');
    const originalMedia = await media.inputValue();
    await backups.selectOption('none');
    const schedule = page.getByRole('checkbox', { name: 'تشغيل النسخ الاحتياطية المجدولة' });
    await expect(schedule).not.toBeChecked();
    await expect(schedule).toBeDisabled();
    await expect(page.getByText('النسخ التلقائي متوقف لعدم اختيار وجهة. اختر وجهة قبل إنشاء نسخة جديدة', { exact: false })).toBeVisible();
    await page.getByRole('button', { name: 'حفظ إعدادات التخزين' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'حُفظت إعدادات التخزين.' })).toBeVisible();
    const settings = (await (await page.request.get('/api/v1/data')).json()).collections.settings[0].d;
    expect(settings.storage).toMatchObject({ primaryMedia: originalMedia, primaryBackups: 'none', scheduledBackups: false });
    await page.goto('/database');
    await expect(page.getByRole('button', { name: 'نسخة احتياطية كاملة الآن', exact: true })).toBeDisabled();
    await expect(page.locator('#backup-destination-disabled')).toBeVisible();
  } finally { await admin.close(); }
});

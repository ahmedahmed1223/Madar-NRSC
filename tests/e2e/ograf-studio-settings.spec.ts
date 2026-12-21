import { expect, test } from '@playwright/test';
import { openSettingsSection, signIn } from './helpers';

test('OGraf settings preserve edits on refresh and require explicit save or discard', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const { page } = admin;
  const origin = 'https://studio.example.org';
  let state = { revision: 1, enabled: true, certificationEnabled: false, studioUrl: origin + '/',
    allowedOrigins: [origin], workerStatus: 'offline' };
  const writes: unknown[] = [];
  try {
    await page.route('**/api/v1/graphics-studio/settings', async route => {
      if (route.request().method() === 'PUT') {
        const data = route.request().postDataJSON();
        writes.push(data);
        if (data.revision !== state.revision) return route.fulfill({ status: 409, json: { error: 'conflict' } });
        state = { ...state, ...data, revision: state.revision + 1 };
      }
      return route.fulfill({ json: state });
    });
    await page.goto('/settings');
    await openSettingsSection(page, 'استوديو OGraf');
    const section = page.getByRole('region', { name: 'استوديو OGraf' });
    const input = section.getByLabel('عنوان محرّر OGraf');
    const certify = section.getByRole('checkbox', { name: 'السماح بإرسال القوالب للفحص المعزول' });
    const save = section.getByRole('button', { name: 'حفظ إعدادات الاستوديو' });
    await expect(certify).toBeDisabled();
    await input.fill('https://different.example.org/');
    await expect(save).toBeDisabled();
    await section.getByRole('button', { name: 'إلغاء التغييرات' }).click();
    await expect(input).toHaveValue(origin + '/');
    await input.fill(origin + '/editor');
    state.workerStatus = 'ready';
    await section.getByRole('button', { name: 'تحديث الحالة' }).click();
    await expect(certify).toBeEnabled();
    await expect(input).toHaveValue(origin + '/editor');
    await certify.check();
    expect(writes).toEqual([]);
    await save.click();
    await expect(section.getByText(/حُفظت إعدادات OGraf/)).toBeVisible();
    expect(writes).toEqual([{ revision: 1, enabled: true, certificationEnabled: true, studioUrl: origin + '/editor' }]);
    await page.setViewportSize({ width: 390, height: 844 });
    await section.getByRole('checkbox', { name: 'إتاحة المحرّر الخارجي للمصمّمين' }).uncheck();
    await expect(certify).not.toBeChecked();
    state.revision++;
    await save.click();
    await expect(section.getByRole('alert')).toContainText('تعذّر الحفظ');
    await expect(save).toBeDisabled();
    await section.getByRole('button', { name: 'تحميل آخر نسخة بدل تعديلاتي' }).click();
    await expect(certify).toBeChecked();
    await expect(save).toBeDisabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(admin.errors).toEqual([]);
  } finally {
    await admin.close();
  }
});

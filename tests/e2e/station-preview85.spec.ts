import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('M094 M100 previews station midnight and draft branding without changing saved settings', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    await openNav(page, 'الإعدادات');
    await page.getByRole('button', { name: /المؤسسة والفريق/ }).click();
    const name = page.locator('#station-name-input');
    const timezone = page.locator('#station-timezone-input');
    const before = [await name.inputValue(), await timezone.inputValue()];
    const zone = before[1] === 'Asia/Tokyo' ? 'Asia/Dubai' : 'Asia/Tokyo';
    await name.fill('مؤسسة بروفة محلية');
    await timezone.selectOption(zone);
    const sample = page.getByRole('region', { name: 'معاينة قبل الحفظ', exact: true });
    await expect(sample).toContainText('تقرير مؤسسة بروفة محلية · تنبيه من مؤسسة بروفة محلية · شاشة مؤسسة بروفة محلية');
    await expect(sample).toContainText('الاسم المحفوظ حاليًا · ' + before[0]);
    const row = sample.getByText(/مثال منتصف الليل/).locator('..');
    const day = await row.locator('bdi').first().innerText();
    const utc = new Date(Date.parse(day.slice(0, 10) + 'T00:00:00Z') - (zone === 'Asia/Tokyo' ? 9 : 4) * 3600000);
    await expect(row.locator('bdi').last()).toHaveText(utc.toISOString().slice(0, 16).replace('T', ' ') + ' UTC');
    page.on('dialog', dialog => void dialog.accept());
    await page.getByRole('button', { name: 'إلغاء التغييرات', exact: true }).click();
    await expect(name).toHaveValue(before[0]);
    await expect(timezone).toHaveValue(before[1]);
    await page.reload();
    await expect(name).toHaveValue(before[0]);
    await expect(timezone).toHaveValue(before[1]);
  } finally { await close(); }
});

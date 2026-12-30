import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('quick shift search stays open across focus changes and applies just the selected employee', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const { page } = account;
  try {
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    await page.goto('/roster');
    await page.getByRole('group', { name: 'أسبوع المناوبات' }).getByRole('button', { name: 'الأسبوع التالي' }).click();
    const day = page.getByRole('region', { name: 'مناوبات اليوم المختار' });
    const morning = day.getByRole('region', { name: 'الصباحية', exact: true });
    await morning.getByRole('button', { name: /^إضافة مناوب/ }).click();
    const picker = morning.getByRole('combobox', { name: 'اختر الموظف', exact:true });
    const search = morning.getByRole('button', { name: 'بحث بالاسم' });
    const dialog = page.getByRole('dialog', { name: 'بحث بالاسم' });
    await expect(picker).toBeFocused();
    await search.click();
    await expect(dialog).toBeVisible();
    const filter = dialog.getByRole('searchbox');
    await filter.fill('اسم غير موجود');
    await expect(dialog.getByText('لا يوجد اسم مطابق.')).toBeVisible();
    await filter.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(picker).toHaveValue('');
    await search.press('Enter');
    await expect(filter).toBeFocused();
    await filter.fill(user.fullName);
    await dialog.getByRole('button', { name: user.fullName }).click();
    await expect(dialog).toBeHidden();
    await expect(morning.getByRole('button', { name: user.fullName, exact: true })).toBeVisible();
    await expect(picker).toHaveCount(0);
    expect(account.errors).toEqual([]);
  } finally {
    await account.close();
  }
});

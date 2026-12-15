import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('monthly estimate is editable and independent of provider web billing and enforced caps', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 1360, height: 840 }, serviceWorkers: 'block',
  });
  try {
    const screen = page.locator('#settings-panel-ai-service');
    const amount = screen.getByLabel(/التقدير الشهري بالدولار/);
    const search = screen.getByRole('checkbox', { name: /السماح ببحث الويب/ });
    const review = screen.getByRole('button', { name: 'مراجعة إعدادات الخدمة' });
    const save = screen.getByRole('button', { name: 'تأكيد حفظ إعدادات الخدمة' });
    const hard = screen.getByRole('region', { name: 'ميزانية الإنفاق بالدولار' }).getByRole('textbox');
    await page.goto('/settings/ai');
    await expect(amount).toBeVisible();
    const meter = screen.getByRole('checkbox', { name: /تسجيل الاستهلاك وعرض الاستخدام الشخصي/ });
    if (!await meter.isChecked()) await meter.check();
    await expect(search).not.toBeChecked();
    await expect(amount).toHaveValue('');
    await amount.fill('10');
    await review.click();
    await save.click();
    await expect(screen.getByText(/حُفظت إعدادات الخدمة/)).toBeVisible();
    await page.reload();
    await expect(amount).toHaveValue('10');
    await expect(search).not.toBeChecked();
    await page.setViewportSize({ width: 390, height: 844 });
    await amount.fill('100');
    await search.check();
    await review.click();
    await save.click();
    await expect(screen.getByText(/حُفظت إعدادات الخدمة/)).toBeVisible();
    await page.reload();
    await expect(search).toBeChecked();
    await expect(amount).toHaveValue('100');
    await expect(hard).toHaveCount(2);
    for (const limit of await hard.all()) await expect(limit).toHaveValue('');
    expect(await screen.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  } finally { await close(); }
});

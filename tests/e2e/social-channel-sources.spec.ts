import { expect, test } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

test('social sources default to manual monitoring and WhatsApp prefills a wire observation', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    const probes: string[] = [];
    await page.route('**/api/v1/wires/test', route => {
      probes.push(route.request().url());
      return route.abort();
    });
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'الوكالات والمصادر');
    const settings = page.getByRole('button', { name: /^إعداد متابعة المصدر / }).first();
    await settings.click();
    const sourceName = (await settings.getAttribute('aria-label'))!.replace(/^إعداد متابعة المصدر /, '').replace(/ · RSS والقنوات$/, '');
    const mode = page.getByRole('combobox', { name: 'نوع المتابعة' });
    const profile = page.getByRole('link', { name: 'فتح المصدر في نافذة جديدة' });

    await mode.selectOption('x');
    const xAuto = page.getByRole('checkbox', { name: /تفعيل الجلب التلقائي من X/ });
    await expect(xAuto).not.toBeChecked();
    await page.getByLabel('رابط X', { exact: true }).fill('https://x.com/MadarNews');
    await expect(profile).toHaveAttribute('href', 'https://x.com/MadarNews');
    await expect(xAuto).not.toBeChecked();
    await expect(page.getByRole('button', { name: /اختبار X/ })).toHaveCount(0);

    await mode.selectOption('telegram');
    const telegram = page.getByLabel('رابط تيليجرام', { exact: true });
    await expect(telegram).toHaveValue('');
    await telegram.fill('https://t.me/MadarNews');
    await expect(profile).toHaveAttribute('href', 'https://t.me/MadarNews');
    await expect(page.getByRole('checkbox', { name: /جلب المواد تلقائيًا/ })).not.toBeChecked();

    await mode.selectOption('whatsapp');
    const channel = 'https://whatsapp.com/channel/0029MadarNews123';
    const whatsapp = page.getByLabel('رابط واتساب', { exact: true });
    await whatsapp.fill(channel);
    const editor = whatsapp.locator('..');
    await expect(editor.getByRole('checkbox')).toHaveCount(0);
    await expect(editor.getByRole('button', { name: /اختبار الرابط/ })).toHaveCount(0);
    await editor.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(whatsapp).not.toBeVisible();

    await page.goto('/wires');
    await page.getByText(/^قنوات ومنصات الرصد/).click();
    const picker = page.getByRole('combobox', { name: 'قناة الرصد', exact: true });
    await picker.selectOption({ label: sourceName + ' · واتساب · مصدر عام · رصد يدوي' });
    await expect(page.getByRole('link', { name: 'فتح القناة', exact: true })).toHaveAttribute('href', channel);
    await page.getByRole('button', { name: 'رصد منشور', exact: true }).click();
    const form = page.getByRole('form', { name: 'رصد يدوي' });
    await expect(form.getByLabel('القناة أو المنصة')).toHaveValue(sourceName);
    await expect(form.getByLabel('الوسيلة')).toHaveValue('SOCIAL');
    await expect(form.getByLabel('الرابط (اختياري)')).toHaveValue('');
    expect(probes).toEqual([]);
  } finally {
    await close();
  }
});

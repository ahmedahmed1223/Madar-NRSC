import { expect, test } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

test('suggested page stays inactive through preparation, save and reopen; API is reference only', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const probes: unknown[] = [];
    await page.route('**/api/v1/wires/test', route => {
      probes.push(route.request().postDataJSON());
      return route.fulfill({ json: { data: { title: 'معاينة محلية', itemCount: 0, sample: [] } } });
    });
    const sources = async () => (await (await page.request.get('/api/v1/data')).json()).collections.sources as { id: string; d: { name: string; feedUrl?: string; feedEnabled?: boolean; monitorTransport?: string } }[];
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'الوكالات والمصادر');
    const before = (await sources()).length;
    await page.getByText('دليل المصادر المقترحة', { exact: true }).click();
    await expect(page.getByRole('button', { name: /تعبئة نموذج إضافة .*ReliefWeb/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /نسخ رابط ReliefWeb/ })).toBeVisible();
    await page.getByRole('button', { name: 'تعبئة نموذج إضافة أوتشا | تحديثات الأرض الفلسطينية المحتلة' }).click();
    const name = 'أوتشا | تحديثات الأرض الفلسطينية المحتلة';
    const url = 'https://www.ochaopt.org/updates';
    await expect(page.getByLabel('اسم الوكالة أو المصدر')).toHaveValue(name);
    expect(await sources()).toHaveLength(before);
    await page.getByRole('button', { name: 'إضافة مصدر', exact: true }).click();
    await expect.poll(async () => (await sources()).find(row => row.d.name === name)?.d).toMatchObject({ feedUrl: url, feedEnabled: false, monitorTransport: 'web' });
    await page.getByRole('button', { name: `إعداد متابعة المصدر ${name} · RSS والقنوات` }).click();
    await expect(page.getByRole('checkbox', { name: 'تسجيل التغييرات بعد القراءة الأولى' })).not.toBeChecked();
    const mode = page.getByRole('combobox', { name: 'ما الذي تريد رصده في الصفحة؟' });
    await expect(mode).toHaveValue('page');
    await mode.selectOption('links');
    expect(probes).toEqual([]);
    await page.getByRole('button', { name: 'اختبار الرابط', exact: true }).click();
    await expect.poll(() => probes).toEqual([{ url, mode: 'web', webWatchMode: 'links' }]);
  } finally { await close(); }
});

test('shows Telegram, X and manual WhatsApp instructions in settings without activating them', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const mutations: string[] = [];
    page.on('request', req => {
      if (req.method() !== 'GET' && /\/admin\/sources\//.test(req.url())) mutations.push(req.url());
    });
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'الوكالات والمصادر');
    const telegram = page.getByRole('region', { name: 'بوت مصادر تيليجرام' });
    await expect(telegram).toContainText('@BotFather');
    await expect(telegram).toContainText('لا يُستورد الأرشيف السابق');
    await page.getByText('ربط X للمصادر', { exact: true }).click();
    await expect(page.getByText('لا يُعرض الرمز بعد حفظه.', { exact: false })).toBeVisible();
    await page.getByRole('button', { name: /إعداد متابعة المصدر.*RSS والقنوات/ }).first().click();
    await page.getByRole('combobox', { name: 'نوع المتابعة' }).selectOption('whatsapp');
    await expect(page.getByText(/لا يتصل مدار بحساب واتساب ولا يجلب منشورات القنوات تلقائيًا/)).toBeVisible();
    expect(mutations).toEqual([]);
  } finally { await close(); }
});

import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('reviews or rejects an explicit preference without saving it from a temporary chat', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const { page } = account;
  const headers = { 'X-NRCS-Client': 'web' };
  const base = '/api/v1/ai-workspace';
  const acceptedText = 'عناوين قصيرة وواضحة';
  const entries = async () => (await (await page.request.get(base + '/memory')).json()).data.items as { title: string; text: string }[];

  try {
    const settings = (await (await page.request.get('/api/v1/data')).json()).collections.settings[0];
    const applied = await page.request.post('/api/v1/data/sync', {
      headers,
      data: { ops: [{ c: 'settings', id: settings.id, baseV: settings.v, op: 'upsert',
        d: { ...settings.d, moduleAccess: { ...settings.d.moduleAccess, aiWorkspace: { mode: 'everyone' } } } }] },
    });
    expect((await applied.json()).results[0]).toMatchObject({ ok: true });
    await page.route('**/api/v1/ai-workspace/generation*', route => route.fulfill({
      json: { data: { enabled: true, allowedModels: ['qwen3:8b'], defaultModel: 'qwen3:8b', requestKey: Date.now() + '.synthetic' } },
    }));
    let responseNumber = 0;
    await page.route('**/api/v1/ai-workspace/**/generate*', route => route.fulfill({
      contentType: 'text/event-stream',
      body: [
        { type: 'accepted', model: 'qwen3:8b', id: 'synthetic-turn-' + (++responseNumber), createdAt: Date.now() },
        { type: 'delta', text: 'رد تجريبي' }, { type: 'complete' },
      ].map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''),
    }));

    await openNav(page, 'الرئيسية');
    await page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ }).click();
    const dock = page.locator('.aiw-dock[aria-label="مساحة مساعد مدار"]');
    const suggestion = dock.getByRole('region', { name: 'اقتراح تفضيل للذاكرة' });
    await dock.getByRole('button', { name: 'خيارات المحادثة' }).click();
    const temporary = dock.getByRole('checkbox', { name: 'محادثة مؤقتة' });
    const send = dock.getByRole('button', { name: 'إرسال', exact: true });
    const oldEntries = await entries();

    await temporary.check();
    await dock.getByLabel('اكتب رسالة مؤقتة').fill('تفضيلي: لا أحفظ هذا في محادثة مؤقتة.');
    await send.click({ timeout: 10_000 });
    await expect(dock.getByText('رد تجريبي', { exact: true })).toBeVisible();
    await expect(suggestion).toHaveCount(0);
    expect(await entries()).toEqual(oldEntries);

    await temporary.uncheck();
    const history = dock.getByRole('button', { name: 'عرض قائمة المحادثات' });
    if (await history.isVisible()) await history.click();
    const draftArrived = page.waitForResponse(response => /\/ai-workspace\/threads\/[^/]+\/draft$/.test(response.url()) && response.ok());
    await dock.getByRole('button', { name: 'إنشاء محادثة جديدة', exact: true }).click({ timeout: 10_000 });
    const input = dock.getByLabel('اكتب رسالتك', { exact: true });
    await draftArrived;
    await expect(input).toBeEnabled();
    await input.fill('تفضيلي: اجعل الرسالة الأولى للاختبار فقط.');
    await send.click({ timeout: 10_000 });
    await expect(suggestion).toBeVisible();
    await suggestion.getByRole('button', { name: 'تجاهل الاقتراح' }).click();
    await expect(suggestion).toHaveCount(0);
    expect(await entries()).toEqual(oldEntries);

    await input.fill('تفضيلي: ' + acceptedText);
    await send.click({ timeout: 10_000 });
    await expect(suggestion).toContainText(acceptedText);
    await suggestion.getByRole('button', { name: 'مراجعة للحفظ' }).click();
    const memory = dock.getByRole('region', { name: 'ذاكرتي الشخصية' });
    await expect(dock.getByRole('textbox', { name: 'اكتب رسالتك', exact: true })).toHaveCount(0);
    await expect(memory.getByRole('textbox', { name: 'النص', exact: false })).toHaveValue(acceptedText);
    await expect(memory.getByText('اقتراح بانتظار مراجعتك')).toBeVisible();
    expect(await entries()).toEqual(oldEntries);
    await memory.getByRole('textbox', { name: 'النص', exact: false }).fill(acceptedText + ' بالعربية');
    await memory.getByRole('button', { name: 'حفظ ملاحظة محلية', exact: true }).click({ timeout: 10_000 });
    await expect.poll(async () => (await entries()).map(entry => entry.text)).toContain(acceptedText + ' بالعربية');
    await expect(memory.getByText(/اقتراح تفضيل من رسالتك/)).toHaveCount(0);
    await expect(memory.getByText('اقتراح بانتظار مراجعتك')).toHaveCount(0);
    await memory.getByLabel('نوع الحفظ').selectOption('template');
    await memory.getByLabel('اسم القالب').fill('صيغة تقرير');
    await memory.getByRole('textbox', { name: 'النص' }).fill('اقترح صياغة افتتاحية قصيرة.');
    await memory.getByRole('button', { name: 'حفظ قالب الطلب' }).click();
    await expect(memory.getByRole('heading', { name: 'صيغة تقرير' })).toBeVisible();
    const one = await page.evaluate(() => (1).toLocaleString('ar'));
    await expect(memory.getByText(`التفضيلات المفعّلة ${one} · قوالب الطلب المفعّلة ${one}`, { exact: true })).toBeVisible();
    await dock.getByText('محادثة عامة', { exact: true }).last().click();
    await expect(input).toBeEnabled();
    await input.fill('مسودتي الأصلية');
    const tools = dock.getByRole('button', { name: 'أدوات ومقترحات المحادثة', exact: true });
    if (await tools.getAttribute('aria-expanded') === 'false') await tools.click();
    await dock.getByText('قوالب الطلبات', { exact: true }).click();
    await dock.getByLabel('اختر قالب طلب').selectOption({ label: 'صيغة تقرير' });
    await dock.getByRole('button', { name: 'إضافة إلى الرسالة' }).click();
    await expect(input).toHaveValue('مسودتي الأصلية\nاقترح صياغة افتتاحية قصيرة.');
    expect(account.errors).toEqual([]);
  } finally {
    const closeAssistant = page.getByRole('button', { name: 'إغلاق مساحة المساعد' });
    if (await closeAssistant.isVisible()) await closeAssistant.click({ timeout: 5_000 });
    await account.close();
  }
});

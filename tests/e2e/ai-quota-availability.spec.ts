import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const unavailable = 'تعذّر التحقق من رصيد المساعد.';
const statusBudget = { limit: 3, remaining: 3, resetsAt: '2035-06-04T00:00:00.000Z' };

async function openNewsCopilot(page: Page) {
  await page.goto('/news/new');
  await page.getByRole('textbox', { name: 'محتوى الخبر', exact: true }).fill('وصل أحمد الى المكان.');
  await page.getByText('أدوات الخبر', { exact: true }).click();
  await page.getByRole('button', { name: 'المساعد الذكي', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'المساعد التحريري الذكي لغرفة الأخبار' });
  await dialog.getByRole('button', { name: 'التدقيق الأسلوبي' }).click();
  return dialog;
}

test('mobile quota verification notice does not promise a reset and preserves local proofreading', async ({ browser }, testInfo) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 390, height: 900 }, serviceWorkers: 'block' });
  try {
    await page.route('**/api/v1/ai/status', route => route.fulfill({ json: { success: true, defaultProvider: 'openai',
      providers: [{ id: 'openai', model: 'training-only' }],
      budget: { ...statusBudget, remaining: 0, blocked: 'unverified-ledger' } } }));
    let requests = 0;
    await page.route('**/api/v1/ai/copilot', route => { requests++; return route.abort(); });
    const dialog = await openNewsCopilot(page);
    await expect(dialog.getByRole('status').filter({ hasText: unavailable })).toBeVisible();
    await expect(dialog.getByText(/يتجدد الحد عند منتصف الليل/)).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'توليد المقترحات' })).toBeDisabled();
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth && getComputedStyle(node).direction === 'rtl')).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('copilot-quota-blocked-390.png') });
    const local = dialog.getByRole('checkbox', { name: 'إبقاء المحتوى الحساس على هذا الجهاز' });
    await local.focus();
    await page.keyboard.press('Space');
    await expect(local).toBeChecked();
    await dialog.getByRole('button', { name: 'فحص النص محليًا' }).click();
    await expect(dialog.getByRole('region', { name: 'تصحيحات التدقيق المحلي' }).getByRole('checkbox', { name: /الى.*إلى/ })).toBeVisible();
    expect(requests).toBe(0);
  } finally { await close(); }
});

test('desktop distinguishes a lost quota check from genuine daily exhaustion', async ({ browser }, testInfo) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  try {
    await page.route('**/api/v1/ai/status', route => route.fulfill({ json: { success: true, defaultProvider: 'openai',
      providers: [{ id: 'openai', model: 'training-only' }], budget: statusBudget } }));
    let code = 503, requests = 0;
    await page.route('**/api/v1/ai/copilot', route => {
      requests++;
      return route.fulfill({ status: code, json: code === 503
        ? { success: false, code: 'AI_BUDGET_UNVERIFIED', error: 'synthetic internal status payload' }
        : { success: false, code: 'AI_DAILY_BUDGET', error: 'بلغت الحد اليومي لطلبات المساعد.' } });
    });
    let dialog = await openNewsCopilot(page);
    await expect(dialog.getByText(/يتجدد الحد عند منتصف الليل/)).toBeVisible();
    await dialog.getByRole('button', { name: 'توليد المقترحات' }).click();
    await expect(dialog.getByRole('status').filter({ hasText: unavailable })).toBeVisible();
    await expect(dialog.getByText(/midnight|منتصف الليل|synthetic internal/)).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'توليد المقترحات' })).toBeDisabled();
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth && getComputedStyle(node).direction === 'rtl')).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('copilot-quota-blocked-1440.png') });
    expect(requests).toBe(1);
    await page.keyboard.press('Escape');
    code = 429;
    await page.getByRole('button', { name: 'المساعد الذكي', exact: true }).click();
    dialog = page.getByRole('dialog', { name: 'المساعد التحريري الذكي لغرفة الأخبار' });
    await dialog.getByRole('button', { name: 'التدقيق الأسلوبي' }).click();
    await dialog.getByRole('button', { name: 'توليد المقترحات' }).click();
    await expect(dialog.getByRole('alert').filter({ hasText: 'بلغت الحد اليومي لطلبات المساعد.' })).toBeVisible();
    await expect(dialog.getByText(/يتجدد الحد عند منتصف الليل/)).toBeVisible();
    await expect(dialog.getByText(unavailable)).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'توليد المقترحات' })).toBeDisabled();
    expect(requests).toBe(2);
  } finally { await close(); }
});

test('after an interrupted reply the editor checks the same request before starting a new one', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await page.route('**/api/v1/ai/status', route => route.fulfill({ json: { success: true, defaultProvider: 'openai',
      providers: [{ id: 'openai', model: 'training-only' }], budget: statusBudget } }));
    const keys: string[] = [];
    await page.route('**/api/v1/ai/copilot', route => {
      keys.push(route.request().headers()['idempotency-key']);
      if (keys.length === 1) return route.abort();
      if (keys.length === 2) return route.fulfill({ status: 409, json: {
        success: false, code: 'AI_REQUEST_ALREADY_RESERVED', error: 'يمكنك بدء محاولة جديدة.',
      } });
      return route.fulfill({ json: { success: true, data: {
        type: 'PROOFREAD', notes: [], polishedContent: '<p>وصل أحمد إلى المكان.</p>',
      } } });
    });
    const dialog = await openNewsCopilot(page);
    const generate = dialog.getByRole('button', { name: 'توليد المقترحات' });
    await generate.click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await generate.click();
    await expect(dialog.getByRole('alert')).toHaveText('يمكنك بدء محاولة جديدة.');
    await generate.click();
    await expect(dialog.getByRole('button', { name: 'تطبيق النص المصوب' })).toBeVisible();
    expect(keys).toHaveLength(3);
    expect(keys[0]).toMatch(/^\d{13}\.[0-9a-f-]{36}$/);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  } finally { await close(); }
});

test('unknown attempt cost blocks provider dispatch and preserves local proofreading', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await page.route('**/api/v1/ai/status', route => route.fulfill({ json: { success: true, defaultProvider: 'openai',
      providers: [{ id: 'openai', model: 'training-only' }],
      budget: { ...statusBudget, remaining: 0, blocked: 'unverified-cost' } } }));
    let requests = 0;
    await page.route('**/api/v1/ai/copilot', route => { requests++; return route.abort(); });
    const dialog = await openNewsCopilot(page);
    await expect(dialog.getByRole('status').filter({ hasText: 'تعذّر تحديد تكلفة محاولة المساعد' })).toBeVisible();
    await expect(dialog.getByText(/يتجدد الحد عند منتصف الليل/)).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'توليد المقترحات' })).toBeDisabled();
    await dialog.getByRole('checkbox', { name: 'إبقاء المحتوى الحساس على هذا الجهاز' }).check();
    await dialog.getByRole('button', { name: 'فحص النص محليًا' }).click();
    await expect(dialog.getByRole('region', { name: 'تصحيحات التدقيق المحلي' })).toBeVisible();
    expect(requests).toBe(0);
  } finally { await close(); }
});

test('an unavailable default provider requires an explicit alternate selection before sending', async ({ browser }, info) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 390, height: 900 }, serviceWorkers: 'block' });
  try {
    await page.route('**/api/v1/ai/status', route => route.fulfill({ json: {
      success: true, defaultProvider: null, providers: [{ id: 'openrouter', model: 'synthetic-alternate' }], budget: statusBudget,
    } }));
    const attempts: unknown[] = [];
    await page.route('**/api/v1/ai/copilot', route => {
      attempts.push(route.request().postDataJSON());
      return route.fulfill({ json: { success: true, data: {
        type: 'PROOFREAD', notes: [], polishedContent: '<p>وصل أحمد إلى المكان.</p>',
      } } });
    });
    const dialog = await openNewsCopilot(page);
    const providers = dialog.getByRole('combobox', { name: 'مزوّد الذكاء الاصطناعي' });
    const generate = dialog.getByRole('button', { name: 'توليد المقترحات' });
    await expect(providers).toBeVisible();
    await expect(providers).toHaveValue('');
    await expect(generate).toBeDisabled();
    expect(attempts).toHaveLength(0);
    await dialog.screenshot({ path: info.outputPath('copilot-select-alternate-390.png') });
    await providers.selectOption('openrouter');
    await expect(dialog.getByText(/عند التوليد يُرسل إلى OpenRouter/)).toBeVisible();
    await generate.click();
    await expect(dialog.getByRole('button', { name: 'تطبيق النص المصوب' })).toBeVisible();
    expect(attempts).toEqual([expect.objectContaining({ provider: 'openrouter', mode: 'PROOFREAD' })]);
  } finally { await close(); }
});

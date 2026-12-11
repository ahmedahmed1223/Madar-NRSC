import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const endpoint = '**/api/v1/admin/ai/providers/openai/check';
const title = 'فحص اتصال OpenAI';
const action = 'فحص الاتصال';

async function simulateRuntime(page: Page, advertised?: string, reviewRequired = false) {
  await page.route('**/api/v1/admin/runtime', async route => {
    const response = await route.fetch();
    const body = await response.json();
    if (advertised === undefined) delete body.data.openAiConnectionCheck;
    else body.data.openAiConnectionCheck = advertised;
    body.data.openAiConnectionCheckReviewRequired = reviewRequired;
    await route.fulfill({ response, json: body });
  });
  await page.goto('/settings/ai');
  await expect(page.getByRole('heading', { name: 'إعدادات خدمة الذكاء الاصطناعي' })).toBeVisible();
}

test('mobile disabled or absent capability does not offer or send an OpenAI check', async ({ browser }, info) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    let sent = 0;
    await page.route(endpoint, route => { sent++; return route.abort(); });
    await simulateRuntime(page, 'disabled');
    const panel = page.getByRole('region', { name: title });
    await expect(panel.getByText('فحص الاتصال معطّل في إعدادات الخادم.')).toBeVisible();
    await expect(panel.getByRole('button', { name: action })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await panel.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('openai-check-disabled-390.png') });
    await page.unroute('**/api/v1/admin/runtime');
    await simulateRuntime(page, undefined);
    await expect(page.getByText('جارٍ التحقق من حالة المزوّدين…')).toHaveCount(0);
    await expect(panel).toHaveCount(0);
    expect(sent).toBe(0);
  } finally { await close(); }
});

test('admin explicitly triggers a metadata-only check and sees safe timeout, readiness and authorization statuses', async ({ browser }, info) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  try {
    let code = 200, reply = 'timeout';
    const submissions: unknown[] = [];
    await page.route(endpoint, route => {
      const request = route.request();
      expect(request.method()).toBe('POST');
      expect(request.headers()['x-nrcs-client']).toBe('web');
      submissions.push(request.postDataJSON());
      return route.fulfill({ status: code, json: code === 200
        ? { success: true, check: { provider: 'openai', capability: 'model-lookup', state: reply, data: 'internal detail' } }
        : { success: false, error: 'internal detail' } });
    });
    await simulateRuntime(page, 'available');
    const panel = page.getByRole('region', { name: title });
    const button = panel.getByRole('button', { name: action, exact: true });
    await expect(panel.getByText(/معرّف النموذج المضبوط/)).toContainText('لا يُرسل محتوى تحريريًا');
    expect(submissions).toEqual([]);
    await button.focus();
    await page.keyboard.press('Space');
    await expect(panel.getByRole('status')).toContainText('انتهت مهلة الفحص');
    expect(submissions).toEqual([{}]);
    reply = 'verified';
    await button.click();
    await expect(panel.getByRole('status')).toContainText('استجاب OpenAI للنموذج المضبوط');
    await panel.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('openai-check-verified-1440.png') });
    code = 404;
    await button.click();
    await expect(panel.getByRole('status')).toContainText('الفحص غير متاح على هذا الإصدار');
    await expect(button).toHaveCount(0);
    expect(submissions).toHaveLength(3);
    await page.reload();
    await expect(button).toBeVisible();
    code = 403;
    await button.click();
    await expect(panel.getByRole('status')).toContainText('لا تملك صلاحية فحص الاتصال');
    await expect(button).toHaveCount(0);
    await expect(panel).not.toContainText('internal detail');
    expect(submissions).toHaveLength(4);
  } finally { await close(); }
});

test('protected OpenAI probe waits for confirmation and replaces a stale review without sending content', async ({ browser }, info) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const profileId = '9a9dac9c-15b1-4aca-8884-c41d99db328b';
    let revision = 1;
    let previews = 0;
    const confirmations: unknown[] = [];
    await page.route(endpoint + '-review', route => {
      expect(route.request().postDataJSON()).toEqual({});
      previews++;
      return route.fulfill({ json: { success: true, data: {
        provider: 'openai', capability: 'model-lookup', model: 'fixture-model',
        profile: { id: profileId, revision },
        review: { expiresAt: Date.now() + 120_000, nonce: 'a'.repeat(32), proof: String(previews).repeat(64) },
      } } });
    });
    await page.route(endpoint, route => {
      confirmations.push(route.request().postDataJSON());
      if (confirmations.length === 1) {
        revision++;
        return route.fulfill({ status: 409, json: { success: false, code: 'AI_PROVIDER_CHECK_REVIEW_INVALID', error: 'private-fixture' } });
      }
      return route.fulfill({ json: { success: true, check: { provider: 'openai', capability: 'model-lookup', state: 'verified' } } });
    });
    await simulateRuntime(page, 'available', true);
    const panel = page.getByRole('region', { name: title });
    const review = panel.getByRole('button', { name: 'مراجعة الفحص' });
    const dialog = page.getByRole('dialog', { name: 'مراجعة فحص OpenAI' });
    await review.focus();
    await page.keyboard.press('Space');
    await expect(dialog.getByRole('button', { name: 'إلغاء' })).toBeFocused();
    await expect(dialog.getByText(profileId, { exact: true })).toBeVisible();
    await expect(dialog.getByText('fixture-model', { exact: true })).toBeVisible();
    await expect(dialog.getByText('١', { exact: true })).toBeVisible();
    await dialog.screenshot({ path: info.outputPath('openai-vault-review-390.png') });
    await page.keyboard.press('Escape');
    await expect(review).toBeFocused();
    expect(confirmations).toEqual([]);

    await review.click();
    await dialog.getByRole('button', { name: 'تأكيد الفحص' }).click();
    await expect(panel.getByRole('status')).toContainText('انتهت المراجعة أو تغيّر المرجع');
    await expect(panel).not.toContainText('private-fixture');
    await review.click();
    await expect(dialog.getByText('٢', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'تأكيد الفحص' }).click();
    await expect(panel.getByRole('status')).toContainText('استجاب OpenAI للنموذج المضبوط');
    expect(previews).toBe(3);
    expect(confirmations).toEqual(['2', '3'].map(value => ({
      review: { nonce: 'a'.repeat(32), proof: value.repeat(64), expiresAt: expect.any(Number) },
    })));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally { await close(); }
});

for (const fixture of [
  { provider: 'gemini', availability: 'geminiConnectionCheck', title: 'فحص اتصال Gemini',
    reviewTitle: 'مراجعة فحص Gemini', capability: 'model-lookup', state: 'verified', model: 'gemini-fixture',
    text: 'استجاب Gemini للنموذج المضبوط' },
  { provider: 'openrouter', availability: 'openRouterConnectionCheck', title: 'فحص مفتاح OpenRouter',
    reviewTitle: 'مراجعة فحص مفتاح OpenRouter', capability: 'key-authentication', state: 'key-accepted', model: undefined,
    text: 'قبل OpenRouter المفتاح. يقتصر الفحص على قبول المفتاح.' },
] as const) {
  test(fixture.title + ' uses review and shows only the verified capability', async ({ browser }, info) => {
    const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    try {
      await page.route('**/api/v1/admin/runtime', async route => {
        const response = await route.fetch();
        const body = await response.json();
        body.data[fixture.availability] = 'available';
        body.data[fixture.availability + 'ReviewRequired'] = true;
        await route.fulfill({ response, json: body });
      });
      const check = '**/api/v1/admin/ai/providers/' + fixture.provider + '/check';
      const review = { expiresAt: Date.now() + 120_000, nonce: 'b'.repeat(32), proof: 'c'.repeat(64) };
      const attempts: unknown[] = [];
      await page.route(check + '-review', route => route.fulfill({ json: { success: true, data: {
        provider: fixture.provider, capability: fixture.capability, model: fixture.model, review,
        profile: { id: '4276eb92-c526-4673-b6fd-b3131956d2d9', revision: 1 },
      } } }));
      await page.route(check, route => {
        attempts.push(route.request().postDataJSON());
        return route.fulfill({ json: { success: true, check: {
          provider: fixture.provider, capability: fixture.capability, state: fixture.state,
        } } });
      });
      await page.goto('/settings/ai');
      const panel = page.getByRole('region', { name: fixture.title, exact: true });
      await panel.getByRole('button', { name: 'مراجعة الفحص' }).click();
      const dialog = page.getByRole('dialog', { name: fixture.reviewTitle });
      if (fixture.model) await expect(dialog.getByText(fixture.model)).toBeVisible();
      else await expect(dialog.getByText('النموذج', { exact: true })).toHaveCount(0);
      expect(attempts).toEqual([]);
      await dialog.screenshot({ path: info.outputPath(fixture.provider + '-vault-review-390.png') });
      await dialog.getByRole('button', { name: 'تأكيد الفحص' }).click();
      await expect(panel.getByRole('status')).toContainText(fixture.text);
      expect(attempts).toEqual([{ review }]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    } finally { await close(); }
  });
}

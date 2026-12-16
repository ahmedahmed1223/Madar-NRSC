import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const thisDevice = 'https://fcm.googleapis.com/fcm/send/current-fixture';
const otherDevice = 'https://fcm.googleapis.com/fcm/send/other-fixture';

async function fixture(page: Page, options: { allowed?: boolean; registered?: boolean; scheduled?: boolean; accepted?: boolean; unavailable?: boolean } = {}) {
  const { allowed = true, registered = true, scheduled = true, accepted = true, unavailable = false } = options;
  await page.addInitScript(({ allowed, endpoint }) => {
    Object.defineProperty(Notification, 'permission', { configurable: true, get: () => allowed ? 'granted' : 'denied' });
    PushManager.prototype.getSubscription = async () => ({ endpoint }) as PushSubscription;
  }, { allowed, endpoint: thisDevice });
  await page.route('**/api/v1/notifications/delivery', route => route.fulfill({
    json: { data: { email: false, push: scheduled, publicKey: 'fixture', devices: [
      { endpoint: otherDevice, createdAt: '2026-01-01T00:00:00Z' },
      ...(registered ? [{ endpoint: thisDevice, createdAt: '2026-01-01T00:00:00Z' }] : []),
    ] } },
  }));
  const tests: unknown[] = [];
  await page.route(/\/api\/v1\/notifications\/test(?:-device)?$/, route => {
    tests.push({ url: new URL(route.request().url()).pathname, body: route.request().postDataJSON() });
    if (unavailable) return route.fulfill({ status: 404, json: { error: 'Not found' } });
    return route.fulfill({ json: { ok: true, accepted } });
  });
  await page.goto('/alerts');
  return { panel: page.getByRole('region', { name: 'الأجهزة والبريد' }), tests };
}

test('targets only current registered device, reports provider acceptance, and opens Xiaomi sound guidance', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const { panel, tests } = await fixture(page);
    await expect(panel.getByText('إذن المتصفح: مسموح')).toBeVisible();
    await expect(panel.getByText('اشتراك هذا الجهاز: مسجّل لدى مدار')).toBeVisible();
    await panel.getByRole('button', { name: 'إرسال تجربة لهذا الجهاز' }).click();
    await expect(panel.getByRole('status')).toContainText('لا يؤكد وصوله أو صدور صوت');
    expect(tests).toEqual([{ url: '/api/v1/notifications/test-device', body: { endpoint: thisDevice, trial: expect.stringMatching(/^trial-/) } }]);
    const first = (tests[0] as {body: {trial: string}}).body.trial;
    await panel.getByRole('button', { name: 'إرسال تجربة لهذا الجهاز' }).click();
    await panel.getByText('سجل التجارب على هذا الجهاز (2)').click();
    await panel.getByLabel('إفادتي').last().selectOption('silent');
    await page.goto('/?open=%2Falerts&deviceTest=' + first);
    await panel.getByText('سجل التجارب على هذا الجهاز (2)').click();
    await expect(panel.getByText(/فُتح رابط التجربة/)).toHaveCount(1);
    await expect(panel.getByLabel('إفادتي').last()).toHaveValue('silent');
    await expect(panel.getByLabel('إفادتي').first()).toHaveValue('');
    await panel.getByText('وصل التنبيه بلا صوت أو لم يظهر؟', { exact: true }).click();
    const device = panel.getByRole('combobox', { name: 'نوع الجهاز' });
    await device.selectOption('xiaomi');
    await expect(panel.getByText(/اضغط مطولًا على إشعار مدار/)).toBeVisible();
    await expect(panel.getByText(/«عام» إن ظهرت/)).toBeVisible();
    await expect(panel.getByRole('link', { name: 'دليل Xiaomi الرسمي' })).toHaveAttribute('href', 'https://www.mi.com/global/support/faq/details/KA-492686/');
    for (const [value, help] of [['samsung', 'إدارة فئات الإشعارات لكل تطبيق'], ['android', 'اضبطها على «تنبيه»'], ['ios', 'الشاشة الرئيسية'], ['desktop', 'إشعارات النظام']]) {
      await device.selectOption(value);
      await expect(panel.getByText(help, { exact: false }).last()).toBeVisible();
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('distinguishes granted but unregistered from queue disabled and never sends to other devices', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'journalist@akhbar.tv');
  try {
    const { panel, tests } = await fixture(page, { registered: false, scheduled: false });
    await expect(panel.getByText('إذن المتصفح: مسموح')).toBeVisible();
    await expect(panel.getByText('اشتراك هذا الجهاز: موجود في المتصفح ولم يُسجّل لدى مدار')).toBeVisible();
    await expect(panel.getByText('الإرسال التلقائي من الخادم: متوقف')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'إرسال تجربة لهذا الجهاز' })).toHaveCount(0);
    expect(tests).toEqual([]);
  } finally { await close(); }
});

test('does not turn non-acceptance or endpoint absence into success or a blast to all devices', async ({ browser }) => {
  for (const [options, output] of [
    [{ accepted: false }, 'لم تؤكد خدمة الدفع قبول التجربة لهذا الجهاز'],
    [{ unavailable: true }, 'لم يتوفر اختبار هذا الجهاز'],
  ] as const) {
    const { page, close } = await signIn(browser, 'journalist@akhbar.tv');
    try {
      const { panel, tests } = await fixture(page, options);
      await panel.getByRole('button', { name: 'إرسال تجربة لهذا الجهاز' }).click();
      await expect(panel.getByRole('alert')).toContainText(output);
      expect(tests).toEqual([{ url: '/api/v1/notifications/test-device', body: { endpoint: thisDevice, trial: expect.stringMatching(/^trial-/) } }]);
    } finally { await close(); }
  }
});

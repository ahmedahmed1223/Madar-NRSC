import { expect, test } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

test('reviews local settings, selects an allowed model, and keeps a temporary streamed chat transient', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const { page } = account;
  const headers = { 'X-NRCS-Client': 'web' };
  let settingsChanged = false;
  let originalModuleAccess: Record<string, unknown> = {};
  const streamedRequests: Array<{ model: string; text: string; useMemory: boolean; requestKey?: string; evidence?: unknown }> = [];
  const unexpectedProviderRequests: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1' && url.hostname !== '::1') {
      unexpectedProviderRequests.push(url.hostname);
    }
  });

  const setWorkspaceModule = async (moduleAccess: unknown) => {
    const data = await (await page.request.get('/api/v1/data')).json();
    const row = data.collections.settings[0];
    const result = await page.request.post('/api/v1/data/sync', {
      headers,
      data: { ops: [{ c: 'settings', id: row.id, baseV: row.v, op: 'upsert', d: { ...row.d, moduleAccess } }] },
    });
    expect(result.ok(), await result.text()).toBe(true);
    expect((await result.json()).results[0]).toMatchObject({ ok: true });
  };

  try {
    const initialData = await (await page.request.get('/api/v1/data')).json();
    originalModuleAccess = initialData.collections.settings[0].d.moduleAccess ?? {};
    await setWorkspaceModule({ ...originalModuleAccess, aiWorkspace: { mode: 'everyone' } });
    settingsChanged = true;

    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'الذكاء الاصطناعي');
    const localSettingsJump = page.getByRole('navigation', { name: 'الانتقال داخل القسم' });
    if (await localSettingsJump.isVisible().catch(() => false)) {
      await localSettingsJump.getByRole('button', { name: 'المحادثة المحلية', exact: true }).click();
    }
    const local = page.locator('section[aria-labelledby="ai-workspace-local-settings-title"]');
    await expect(local).toBeVisible();
    await expect(local.getByRole('checkbox', { name: 'إتاحة التوليد المحلي' })).not.toBeChecked();
    await expect(local.getByText(/السياسة غير محفوظة وتبدأ معطّلة/)).toBeVisible();

    const modelNames = local.getByLabel('النماذج المحلية المسموح بها');
    const defaultModel = local.getByLabel('النموذج الافتراضي');
    await modelNames.fill('qwen3:8b\nllama3.2:3b');
    await defaultModel.selectOption('llama3.2:3b');
    await expect(local.getByRole('button', { name: 'إلغاء التغييرات' })).toBeVisible();
    await local.getByRole('button', { name: 'مراجعة الحفظ' }).click();
    await expect(local.getByText('راجع التغيير قبل الحفظ')).toBeVisible();
    await local.getByRole('button', { name: 'العودة إلى التحرير', exact: true }).click();
    await expect(local.getByText('راجع التغيير قبل الحفظ')).toHaveCount(0);
    await expect(modelNames).toHaveValue('qwen3:8b\nllama3.2:3b');
    await local.getByRole('button', { name: 'إلغاء التغييرات', exact: true }).click();
    await expect(modelNames).toHaveValue('');
    await modelNames.fill('qwen3:8b\nllama3.2:3b');
    await defaultModel.selectOption('llama3.2:3b');
    expect((await (await page.request.get('/api/v1/admin/ai/workspace-local-settings')).json()).data.policy.allowedModels).toEqual([]);
    await local.getByRole('button', { name: 'مراجعة الحفظ' }).click();
    await local.getByRole('button', { name: 'تأكيد الحفظ' }).click();
    await expect(local.getByRole('status').filter({ hasText: 'حُفظت سياسة الخدمة المحلية' })).toBeVisible();
    const savedSettings = await (await page.request.get('/api/v1/admin/ai/workspace-local-settings')).json();
    expect(savedSettings.data.policy).toMatchObject({ enabled: false, allowedModels: ['qwen3:8b', 'llama3.2:3b'], defaultModel: 'llama3.2:3b' });

    await page.route('**/api/v1/ai-workspace/generation*', route => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: { enabled: true, allowedModels: ['qwen3:8b', 'llama3.2:3b'], defaultModel: 'llama3.2:3b', requestKey: `${Date.now()}.synthetic` } }),
    }));
    await page.route('**/api/v1/ai-workspace/**/generate*', async route => {
      if (!route.request().url().includes('/temporary/generate')) return route.abort();
      const body = route.request().postDataJSON() as { model: string; text: string; useMemory: boolean };
      streamedRequests.push(body);
      const now = Date.now();
      const frames = [
        { type: 'accepted', id: 'synthetic-temporary-turn', createdAt: now, model: body.model },
        { type: 'delta', text: 'رد اصطناعي محلي لا يغادر الاختبار.\n\nفقرة ثانية للاستبعاد.' },
        { type: 'complete' },
      ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('');
      await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' }, body: frames });
    });
    await page.route('http://127.0.0.1:11434/**', route => route.abort());
    await page.route('http://localhost:11434/**', route => route.abort());

    await openNav(page, 'الرئيسية');
    const launcher = page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ });
    await expect(launcher).toBeVisible();
    await launcher.click();
    const dock = page.locator('.aiw-dock[aria-label="مساحة مساعد مدار"]');
    await expect(dock.getByLabel('النموذج المحلي')).toHaveValue('llama3.2:3b');
    await dock.getByLabel('النموذج المحلي').selectOption('qwen3:8b');
    await dock.getByRole('checkbox', { name: 'محادثة مؤقتة' }).check();
    await expect(dock.getByText('مؤقتة · لن تُحفظ في سجل المحادثة')).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 720 });
    const prompt = 'اكتب ردًا تجريبيًا مؤقتًا.';
    await dock.getByLabel('اكتب رسالة مؤقتة').fill(prompt);
    const send = dock.getByRole('button', { name: 'إرسال', exact: true });
    await expect(send).toBeInViewport({ ratio: 0.95 });
    await send.click({ timeout: 10_000 });
    await expect(dock.getByText('رد اصطناعي محلي لا يغادر الاختبار.')).toBeVisible();
    expect(streamedRequests).toHaveLength(1);
    expect(streamedRequests[0]).toMatchObject({ model: 'qwen3:8b', text: prompt, useMemory: false });
    expect((await (await page.request.get('/api/v1/ai-workspace/threads')).json()).data).toEqual([]);

    const storedNews = (await (await page.request.get('/api/v1/data')).json()).collections.news;
    await dock.getByTitle('تصغير', { exact: true }).click();
    await openNav(page, 'الأخبار');
    await page.getByRole('button', { name: 'إنشاء خبر جديد', exact: true }).click();
    const body = page.locator('#news-body-editor [contenteditable=true]');
    await expect(body).toBeVisible();
    await body.fill('نص الخبر الأصلي.');
    await launcher.click();
    await dock.getByRole('button', { name: 'استخدام الرد في المحرر' }).click();
    const review = page.getByRole('dialog', { name: 'مراجعة إدراج المقترح' });
    await expect(review).toBeVisible();
    await review.getByRole('checkbox', { name: 'اختيار الفقرة 2' }).uncheck();
    await expect(review.getByRole('region', { name: 'مقارنة النص قبل وبعد' })).toBeVisible();
    await review.getByRole('button', { name: 'إدراج المحدد في المسودة' }).click();
    await expect(body).toContainText('نص الخبر الأصلي.');
    await expect(body).toContainText('رد اصطناعي محلي لا يغادر الاختبار.');
    await expect(body).not.toContainText('فقرة ثانية للاستبعاد.');
    const newsAfterInsertion = (await (await page.request.get('/api/v1/data')).json()).collections.news;
    expect(newsAfterInsertion).toEqual(storedNews);
    await openNav(page, 'الرئيسية');
    await page.reload();
    expect((await (await page.request.get('/api/v1/ai-workspace/threads')).json()).data).toEqual([]);
    expect(unexpectedProviderRequests).toEqual([]);
    expect(account.errors).toEqual([]);
  } finally {
    if (settingsChanged) await setWorkspaceModule(originalModuleAccess);
    await account.close();
  }
});

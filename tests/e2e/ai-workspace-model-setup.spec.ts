import { expect, test } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

test('an editor model is only copied to the chat policy after review and explicit save', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const saved: unknown[] = [];
    const version = 'a'.repeat(64);
    let policy = { revision: null, allowedModels: ['local'], defaultModel: 'local', enabled: false };
    await page.route('**/api/v1/ai/status', route => route.fulfill({ json: {
      success: true, configured: true, defaultProvider: 'openai', providers: [
        { id: 'google-account', model: 'personal' }, { id: 'gemini', model: 'sample-gemini' },
        { id: 'openai', model: 'sample-openai' }, { id: 'ollama', model: 'qwen3:8b' },
      ],
    } }));
    await page.route('**/api/v1/ai-workspace/generation', route => route.fulfill({ json: { data: {
      enabled: false, allowedModels: [], defaultModel: null, requestKey: 'test',
    } } }));
    await page.route('**/api/v1/admin/ai/workspace-local-settings', route => {
      if (route.request().method() === 'PUT') {
        const update = route.request().postDataJSON();
        saved.push(update);
        policy = { revision: null, ...update.values };
      }
      return route.fulfill({ json: { data: { policy, saved: true, serviceCloudDisabled: false, version } } });
    });
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'الذكاء الاصطناعي');
    const settings = page.locator('section[aria-labelledby="ai-workspace-local-settings-title"]');
    await expect(settings.getByText(/تفعيل أدوات التحرير لا يضيف نموذجًا للمحادثة/)).toBeVisible();
    const editorial = settings.getByLabel('نموذج التحرير المتاح');
    await expect(editorial).toHaveValue('openai/sample-openai');
    await expect(editorial.locator('option')).toHaveCount(3);
    await expect(settings.getByRole('button', { name: 'مراجعة الحفظ' })).toBeDisabled();
    const add = settings.getByRole('button', { name: 'إضافة نموذج التحرير للمحادثة' });
    await add.click();
    await expect(settings.getByLabel('معرّف النموذج')).toHaveValue('sample-openai');
    await expect(add).toBeDisabled();
    await settings.getByRole('button', { name: 'إلغاء التغييرات' }).click();
    await expect(settings.getByLabel('معرّف النموذج')).toHaveCount(0);
    await editorial.selectOption('ollama/qwen3:8b');
    await add.click();
    await expect(settings.getByLabel('النماذج المحلية المسموح بها')).toHaveValue('local\nqwen3:8b');
    await expect(settings.getByLabel('إتاحة التوليد المحلي')).not.toBeChecked();
    await expect(settings.getByLabel('النموذج الافتراضي')).toHaveValue('local');
    await settings.getByRole('button', { name: 'إلغاء التغييرات' }).click();
    await editorial.selectOption('gemini/sample-gemini');
    await add.click();
    await settings.getByRole('button', { name: 'مراجعة الحفظ' }).click();
    await expect(settings.getByText(/^النماذج الخارجية/)).toContainText('Gemini / sample-gemini');
    await expect(add).toBeDisabled();
    expect(saved).toHaveLength(0);
    await settings.getByRole('button', { name: 'تأكيد الحفظ' }).click();
    await expect(settings.getByText(/حُفظت سياسة المحادثة/)).toBeVisible();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ expectedVersion: version, values: {
      enabled: false, allowedModels: ['local'], defaultModel: 'local',
      remote: { routes: [{ provider: 'gemini', model: 'sample-gemini' }], allowContext: false },
    } });
    await expect(settings.getByText(/لا يتاح أي نموذج محادثة لهذا الحساب/)).toBeVisible();
  } finally { await close(); }
});

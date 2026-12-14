import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import type { ModuleAccessSettings } from '../../src/shared/moduleAccess';

test('admin can remove and restore every AI workspace entry while keeping the editorial copilot', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const editor = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block' });
  const { page } = editor;
  const read = async () => (await (await admin.page.request.get('/api/v1/data')).json()).collections.settings[0];
  const initial = (await read()).d.moduleAccess as ModuleAccessSettings | undefined;
  const setAccess = async (moduleAccess?: ModuleAccessSettings) => {
    const row = await read();
    const response = await admin.page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'settings', id: row.id, op: 'upsert', baseV: row.v, d: { ...row.d, moduleAccess } }] },
    });
    expect(response.ok(), await response.text()).toBe(true);
    expect((await response.json()).results[0]).toMatchObject({ ok: true });
  };
  const access: ModuleAccessSettings = { ...initial, editorialAi: { mode: 'everyone' } };
  delete access.aiWorkspace;
  const launcher = page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ });
  const shortcut = page.getByRole('group', { name: 'محادثة مع مساعد مدار' });
  const dock = page.locator('.aiw-dock[aria-label="مساحة مساعد مدار"]');
  const expectHidden = async () => {
    await expect(launcher).toHaveCount(0);
    await expect(shortcut).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^(غرفة AI — |إظهار )?مساعد مدار$/, includeHidden: true })).toHaveCount(0);
    await page.keyboard.press('Alt+Shift+A');
    await expect(dock).toHaveCount(0);
  };
  const openCopilot = async () => {
    await page.goto('/news/new');
    await page.getByText('أدوات الخبر', { exact: true }).click();
    await page.getByRole('button', { name: 'المساعد الذكي', exact: true }).click();
    const modal = page.getByRole('dialog', { name: 'المساعد التحريري الذكي لغرفة الأخبار' });
    await expect(modal.getByRole('button', { name: 'التدقيق الأسلوبي' })).toBeVisible();
    return modal.getByText(/^إدارة قوالبي/);
  };
  const requests: string[] = [];
  try {
    await page.route(/\/api\/v1\/ai\/status(?:\?.*)?$/, route => route.fulfill({ json: {
      defaultProvider: 'openai', providers: [{ id: 'openai', model: 'test' }],
    } }));
    await page.route('**/api/v1/ai/copilot', route => route.fulfill({ json: { data: {
      type: 'IDEAS', suggestions: [{ title: 'اقتراح تجريبي', reason: 'للمراجعة' }],
    } } }));
    await setAccess(access);
    await page.goto('/news-preparation');
    await expect(launcher).toBeVisible();
    await expect(shortcut).toBeVisible();
    await setAccess({ ...access, aiWorkspace: { mode: 'disabled' } });
    await expectHidden();
    page.on('request', request => {
      if (request.url().includes('/api/v1/ai-workspace/')) requests.push(request.url());
    });
    await page.getByRole('button', { name: 'تحدث مع المساعد' }).click();
    const conversation = page.getByRole('region', { name: 'المحادثة مع المساعد' });
    await conversation.getByLabel('طلبك للمساعد').fill('اقتراح محلي لتجربة الإتاحة');
    await conversation.getByRole('button', { name: 'إرسال', exact: true }).click();
    await expect(conversation.getByRole('button', { name: 'تابع هذا الرد' })).toBeVisible();
    await expect(conversation.getByRole('button', { name: 'متابعة في مساعد مدار الموحّد' })).toHaveCount(0);
    await expect(await openCopilot()).toHaveCount(0);
    await expectHidden();
    expect(requests).toEqual([]);
    await setAccess({ ...access, aiWorkspace: { mode: 'everyone' } });
    await expect(await openCopilot()).toBeVisible();
    await page.goto('/news-preparation');
    await expect(shortcut).toBeVisible();
    await expect(launcher).toBeVisible();
    expect(editor.errors).toEqual([]);
  } finally {
    try { await setAccess(initial); }
    finally { await Promise.all([editor.close(), admin.close()]); }
  }
});

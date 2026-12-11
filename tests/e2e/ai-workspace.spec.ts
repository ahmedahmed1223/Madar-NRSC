import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('keeps private drafts through presentation changes and navigation while leaving the air screen clear', async ({ browser }, info) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const editor = await signIn(browser, 'editor@akhbar.tv');
  const producer = await signIn(browser, 'producer@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const headers = { 'X-NRCS-Client': 'web' };
  const getSettings = async () => (await (await admin.page.request.get('/api/v1/data')).json()).collections.settings[0];
  const initial = await getSettings();
  const setModule = async (value: { mode: 'everyone' } | undefined) => {
    const row = await getSettings();
    const moduleAccess = { ...row.d.moduleAccess, aiWorkspace: value };
    const result = await admin.page.request.post('/api/v1/data/sync', {
      headers, data: { ops: [{ c: 'settings', id: row.id, baseV: row.v, op: 'upsert', d: { ...row.d, moduleAccess } }] },
    });
    expect(result.ok(), await result.text()).toBe(true);
    expect((await result.json()).results[0]).toMatchObject({ ok: true });
  };
  const launcher = (account: typeof editor) => account.page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ });
  let enabled = false;
  try {
    await expect(launcher(editor)).toHaveCount(0);
    await setModule({ mode: 'everyone' });
    enabled = true;
    await expect(launcher(editor)).toBeVisible();
    await launcher(editor).focus();
    const before = await launcher(editor).boundingBox();
    await editor.page.keyboard.press('Alt+ArrowUp');
    expect((await launcher(editor).boundingBox())?.y).toBeLessThan(before!.y);
    await launcher(editor).click();
    const dock = editor.page.locator('.aiw-dock[aria-label="مساحة مساعد مدار"]');
    await dock.getByRole('button', { name: 'إنشاء محادثة جديدة' }).click();
    const input = dock.getByLabel('اكتب رسالتك');
    const draft = 'مسودة اختبار تظهر عبر الصفحات والأجهزة.';
    await expect(input).toBeEnabled();
    await input.fill(draft);
    await dock.getByRole('button', { name: 'ملء الشاشة', exact: true }).click();
    await expect(input).toHaveValue(draft);
    await dock.getByTitle('تصغير', { exact: true }).click();
    await openNav(editor.page, 'الأخبار');
    await launcher(editor).click();
    await expect(input).toHaveValue(draft);
    await dock.getByRole('button', { name: 'حفظ المسودة', exact: true }).click();
    await expect(dock.getByRole('button', { name: 'حفظ المسودة', exact: true })).toHaveCount(0);
    const { data: threads } = await (await editor.page.request.get('/api/v1/ai-workspace/threads')).json();
    expect(threads).toHaveLength(1);
    expect((await producer.page.request.get('/api/v1/ai-workspace/threads/' + threads[0].id + '/draft')).status()).toBe(404);
    await editor.page.reload();
    await launcher(editor).click();
    const openHistory = dock.getByRole('button', { name: 'عرض قائمة المحادثات' });
    if (await openHistory.isVisible()) await openHistory.click();
    await dock.getByRole('button', { name: 'محادثة جديدة', exact: true }).click();
    await expect(input).toHaveValue(draft);
    await editor.page.goto('/on-air');
    await expect(editor.page.locator('main')).toBeAttached();
    await expect(launcher(editor)).toHaveCount(0);
    await expect(dock).toHaveCount(0);
    await expect(launcher(producer)).toBeVisible();
    await launcher(producer).click();
    const mobileDock = producer.page.locator('.aiw-dock[aria-label="مساحة مساعد مدار"]');
    await expect(mobileDock).toBeVisible();
    await mobileDock.getByRole('button', { name: 'عرض قائمة المحادثات' }).click();
    await expect(mobileDock.getByText('لا توجد محادثات هنا بعد.')).toBeVisible();
    const rect = await mobileDock.boundingBox();
    expect(rect!.x).toBeGreaterThanOrEqual(0);
    expect(rect!.x + rect!.width).toBeLessThanOrEqual(390);
    await producer.page.screenshot({ path: info.outputPath('ai-workspace-mobile.png'), animations: 'disabled' });
    expect(editor.errors).toEqual([]);
    expect(producer.errors).toEqual([]);
  } finally {
    if (enabled) await setModule(initial.d.moduleAccess?.aiWorkspace);
    await Promise.all([admin.close(), editor.close(), producer.close()]);
  }
});

import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('a coordinator reviews local stages, restores a paused job and never starts a provider', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const headers = { 'X-NRCS-Client': 'web' };
  const modelCalls: string[] = [];
  page.on('request', request => {
    if (request.url().includes('/generate') || request.url().includes(':11434')) modelCalls.push(request.url());
  });
  try {
    const settings = (await (await page.request.get('/api/v1/data')).json()).collections.settings[0];
    const moduleAccess = { ...settings.d.moduleAccess, aiWorkspace: { mode: 'everyone' }, editorialAi: { mode: 'everyone' } };
    const update = await page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'settings', id: settings.id, baseV: settings.v, op: 'upsert', d: { ...settings.d, moduleAccess } },
    ] } });
    expect((await update.json()).results[0].ok).toBe(true);
    const path = '/api/v1/admin/ai/workspace-local-settings';
    const { data } = await (await page.request.get(path)).json();
    expect(data.serviceCloudDisabled).toBe(true);
    const policy = await page.request.put(path, { headers, data: {
      expectedVersion: data.version, values: { enabled: true, allowedModels: ['fixture'], defaultModel: 'fixture' },
    } });
    expect(policy.ok(), await policy.text()).toBe(true);

    const center = page.getByRole('region', { name: 'مركز أعمال الوكلاء' });
    const click = (name: string) => center.getByRole('button', { name, exact: true }).click();
    const open = async () => {
      await page.reload();
      await page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ }).click();
      await page.getByRole('button', { name: 'الوكلاء', exact: true }).click();
      await expect(center).toBeVisible();
    };
    await open();
    await center.getByLabel('المهمة', { exact: true }).fill('مراجعة المصادر قبل التسجيل');
    await center.getByRole('checkbox', { name: 'الباحث' }).check();
    await center.getByRole('checkbox', { name: 'المحرر' }).check();
    await center.getByRole('checkbox', { name: /اقترح طلبًا/ }).check();
    await click('حفظ الخطة للمراجعة');
    await click('اعتماد الخطة والبدء');
    await expect(center.locator('p').filter({ hasText: /^استخرج محاور البحث/ })).toBeVisible();
    await center.getByText('إعداد اقتراح محلي للمرحلة').click();
    await expect(center.getByLabel('النموذج المحلي')).toHaveValue('fixture');
    await expect(center.getByRole('button', { name: 'توليد مخرج للمراجعة' })).toBeEnabled();
    expect(modelCalls).toEqual([]);
    const stage = center.getByRole('textbox', { name: 'مخرج المرحلة', exact: true });
    await stage.fill('مقترح أول');
    const picker = center.getByRole('combobox', { name: /المهام المحفوظة/ });
    const firstPlan = await picker.inputValue();
    await picker.selectOption('');
    await expect(stage).toHaveCount(0);
    await picker.selectOption(firstPlan);
    await expect(stage).toHaveValue('مقترح أول');
    await click('تحديث السجل');
    await expect(stage).toBeEnabled();
    await expect(stage).toHaveValue('مقترح أول');
    const saved = center.getByText('مسودة خاصة محفوظة في حسابك. لم تُسلّم للمراجعة.');
    await click('حفظ كمسودة خاصة');
    await expect(saved).toBeVisible();
    await open();
    await expect(stage).toHaveValue('مقترح أول');
    await expect(saved).toBeVisible();
    await expect(center.getByRole('button', { name: 'اعتماد مخرج المرحلة' })).toHaveCount(0);
    expect(await page.evaluate(() => [localStorage, sessionStorage].some(storage =>
      Object.values(storage).some(value => String(value).includes('مقترح أول'))))).toBe(false);
    const pathRuns = '/api/v1/ai-workspace/agent-runs';
    const original = (await (await page.request.get(pathRuns)).json()).data[0];
    const newer = await page.request.post(pathRuns + '/' + firstPlan, { headers, data: {
      action: 'draft', revision: original.revision, draftScope: original.draftScope, text: 'مقترح من نافذة أخرى',
    } });
    expect(newer.ok()).toBe(true);
    await stage.fill('تعديل قديم لم يُعتمد');
    await click('حفظ كمسودة خاصة');
    await expect(center.getByRole('alert')).toContainText('تغيّرت المهمة أو المرحلة');
    await click('تحديث السجل');
    await expect(stage).toHaveValue('مقترح من نافذة أخرى');
    await click('حذف المسودة');
    await click('تأكيد حذف المسودة');
    await expect(stage).toHaveValue('');
    await open();
    await expect(stage).toHaveValue('');
    await stage.fill('مقترح أول');
    await click('حفظ كمسودة خاصة');
    await expect(saved).toBeVisible();
    await click('حفظ المخرج للمراجعة');
    await click('إيقاف مؤقت');
    await expect(center.getByRole('button', { name: 'استئناف' })).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await open();
    await expect(center.getByText('مقترح أول')).toBeVisible();
    await expect(center.getByRole('button', { name: 'اعتماد مخرج المرحلة' })).toHaveCount(0);
    await click('استئناف');
    await click('إعادة المحاولة');
    await expect(stage).toHaveValue('');
    await stage.fill('مقترح مصحح');
    await click('حفظ المخرج للمراجعة');
    await click('اعتماد مخرج المرحلة');
    await expect(center.getByText(/1 من 2 مراحل معتمدة/)).toBeVisible();
    await expect(center.getByText('مقترح مصحح', { exact: true })).toBeVisible();
    const preview = center.locator('details').filter({ hasText: 'إعداد اقتراح محلي للمرحلة' });
    await preview.locator('summary').click();
    await expect(preview).toContainText('مقترح مصحح');
    await expect(preview).not.toContainText('مقترح أول');
    expect(await center.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await stage.fill('مسودة المرحلة الثانية');
    await click('حفظ كمسودة خاصة');
    await expect(saved).toBeVisible();
    await open();
    await expect(stage).toHaveValue('مسودة المرحلة الثانية');
    await click('إلغاء المهمة');
    await click('تأكيد إلغاء المهمة');
    await expect(center.getByText(/ملغاة · 1 من 2 مراحل معتمدة/)).toBeVisible();
    await open();
    await expect(center.getByText(/ملغاة · 1 من 2 مراحل معتمدة/)).toBeVisible();
    await expect(stage).toHaveCount(0);
    expect(await (await page.request.get('/api/v1/ai-workspace/agent-runs')).text()).not.toContain('مسودة المرحلة الثانية');
    expect(modelCalls).toEqual([]);
  } finally {
    const dismiss = page.getByRole('button', { name: 'إغلاق مساحة المساعد' });
    if (await dismiss.isVisible()) await dismiss.click();
    await close();
  }
});

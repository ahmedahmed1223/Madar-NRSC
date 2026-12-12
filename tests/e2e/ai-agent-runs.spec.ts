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
    const stage = center.getByLabel('مخرج المرحلة', { exact: true });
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
    await center.getByLabel('مخرج المرحلة', { exact: true }).fill('مقترح مصحح');
    await click('حفظ المخرج للمراجعة');
    await click('اعتماد مخرج المرحلة');
    await expect(center.getByText(/1 من 2 مراحل معتمدة/)).toBeVisible();
    await expect(center.getByText('مقترح مصحح', { exact: true })).toBeVisible();
    const preview = center.locator('details').filter({ hasText: 'إعداد اقتراح محلي للمرحلة' });
    await preview.locator('summary').click();
    await expect(preview).toContainText('مقترح مصحح');
    await expect(preview).not.toContainText('مقترح أول');
    expect(await center.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await click('إلغاء المهمة');
    await click('تأكيد إلغاء المهمة');
    await expect(center.getByText(/ملغاة · 1 من 2 مراحل معتمدة/)).toBeVisible();
    expect(modelCalls).toEqual([]);
  } finally {
    const dismiss = page.getByRole('button', { name: 'إغلاق مساحة المساعد' });
    if (await dismiss.isVisible()) await dismiss.click();
    await close();
  }
});

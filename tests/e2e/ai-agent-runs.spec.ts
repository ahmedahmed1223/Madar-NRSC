import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { openNav, signIn } from './helpers';

async function enableCoordinator(page: Page) {
  const headers = { 'X-NRCS-Client': 'web' };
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
}

test('a coordinator reviews local stages, restores a paused job and never starts a provider', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const headers = { 'X-NRCS-Client': 'web' };
  const modelCalls: string[] = [];
  page.on('request', request => {
    if (request.url().includes('/generate') || request.url().includes(':11434')) modelCalls.push(request.url());
  });
  try {
    await enableCoordinator(page);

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
    await expect(center.getByRole('button', { name: 'نسخ طلب الدور وفتح المحادثة' })).toBeDisabled();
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
    let savedRequests = 0;
    await page.route('**/agent-runs/' + firstPlan, async route => {
      savedRequests++;
      expect((await route.fetch()).ok()).toBe(true);
      await route.abort();
    }, { times: 1 });
    await click('حفظ كمسودة خاصة');
    await expect(center.getByRole('alert')).toContainText('لم يتأكد الحفظ');
    await expect(center.getByRole('button', { name: 'حفظ كمسودة خاصة' })).toBeDisabled();
    await click('تحديث السجل');
    expect(savedRequests).toBe(1);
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
    await expect(center.getByRole('checkbox', { name: /اختيار مخرج/ })).toHaveCount(0);
    expect(modelCalls).toEqual([]);
  } finally {
    const dismiss = page.getByRole('button', { name: 'إغلاق مساحة المساعد' });
    if (await dismiss.isVisible()) await dismiss.click();
    await close();
  }
});

test('a stranded local stage remains read-only until explicit recovery without another generation', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await enableCoordinator(page);
    const base = '/api/v1/ai-workspace/agent-runs';
    const id = randomUUID();
    const now = Date.now();
    const run = { id, task: 'التحقق من انقطاع التوليد', agents: ['researcher'], suggestions: false, attemptLimit: 1,
      revision: 3, draftScope: 'a'.repeat(64), phase: 'active', index: 0, paused: false, attempts: [],
      confirmedAt: now - 1000, updatedAt: now, generations: [
        { id: randomUUID(), agent: 'researcher', startedAt: now, state: 'running', model: 'fixture' },
      ] };
    let observedAt = now + 100;
    const requests: unknown[] = [];
    await page.route('**/generate*', route => { requests.push('generate'); return route.abort(); });
    await page.route('**' + base, route => route.fulfill({ json: { data: [run], observedAt, next: null } }));
    await page.route('**' + base + '/' + id, route => {
      requests.push(route.request().postDataJSON());
      return route.fulfill({ json: { data: { ...run, revision: 4, draftScope: 'b'.repeat(64),
        generations: [{ ...run.generations[0], state: 'interrupted' }] } } });
    });
    await page.reload();
    await page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ }).click();
    await page.getByRole('button', { name: 'الوكلاء', exact: true }).click();
    const center = page.getByRole('region', { name: 'مركز أعمال الوكلاء' });
    const stage = center.getByRole('textbox', { name: 'مخرج المرحلة', exact: true });
    const recover = center.getByRole('button', { name: 'إغلاق المحاولة المنقطعة' });
    await expect(stage).toBeDisabled();
    await expect(recover).toHaveCount(0);
    await expect(center.getByText('إعداد اقتراح محلي للمرحلة')).toHaveCount(0);
    observedAt = now + 151_000;
    await center.getByRole('button', { name: 'تحديث السجل' }).click();
    await expect(recover).toBeEnabled();
    expect(requests).toEqual([]);
    await recover.click();
    await expect(stage).toBeEnabled();
    await expect(stage).toHaveValue('');
    await expect(center.getByText(/بعد استنفاد محاولات التوليد/)).toBeVisible();
    await expect(center.getByText('إعداد اقتراح محلي للمرحلة')).toHaveCount(0);
    expect(requests).toEqual([{ action: 'recover', revision: 3, draftScope: run.draftScope }]);
  } finally {
    const dismiss = page.getByRole('button', { name: 'إغلاق مساحة المساعد' });
    if (await dismiss.isVisible()) await dismiss.click();
    await close();
  }
});

test('an approved stage opens a draft preview only after a fresh scoped read, without publishing the material', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const headers = { 'X-NRCS-Client': 'web' };
  try {
    await enableCoordinator(page);
    const base = '/api/v1/ai-workspace/agent-runs';
    const id = randomUUID();
    const job = base + '/' + id;
    const modelCalls: string[] = [];
    await page.route('**/generate*', route => { modelCalls.push(route.request().url()); return route.abort(); });
    const created = await page.request.post(base, { headers, data: { id, task: 'مراجعة مراحل الخبر',
      agents: ['researcher', 'editor'], suggestions: false, attemptLimit: 2 } });
    expect(created.status()).toBe(201);
    let revision = 1;
    const step = async (action: string, text?: string) => {
      const response = await page.request.post(job, { headers, data: { action, revision, text } });
      expect(response.status()).toBe(200);
      revision = (await response.json()).data.revision;
    };
    await step('confirm');
    await step('submit', 'مرجع لا نريد إدراجه');
    await step('approve');
    await step('submit', 'مخرج أُعيد للمحاولة');
    await step('retry');
    await step('submit', 'صياغة الخبر المختارة');
    await step('approve');
    const originalNews = (await (await page.request.get('/api/v1/data')).json()).collections.news;
    await page.reload();
    await openNav(page, 'الأخبار');
    await page.getByRole('button', { name: 'إنشاء خبر جديد', exact: true }).click();
    const body = page.locator('#news-body-editor [contenteditable=true]');
    await body.fill('نص الخبر الأصلي.');
    await page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ }).click();
    await page.getByRole('button', { name: 'الوكلاء', exact: true }).click();
    const center = page.getByRole('region', { name: 'مركز أعمال الوكلاء' });
    const timeline = center.getByRole('region', { name: 'سجل المراحل والمحاولات' });
    await expect(timeline.getByRole('checkbox')).toHaveCount(2);
    const choice = timeline.getByRole('checkbox', { name: 'اختيار مخرج المحرر' });
    const preview = timeline.getByRole('button', { name: /معاينة المحدد في المسودة/ });
    await expect(preview).toBeDisabled();
    await choice.check();
    await timeline.getByRole('button', { name: 'معاينة مسودة تكليف (1)' }).click();
    const cardPreview = center.getByRole('region', { name: 'مسودة تكليف' });
    await expect(cardPreview).toContainText('صياغة الخبر المختارة');
    await expect(cardPreview).not.toContainText('مخرج أُعيد للمحاولة');
    await expect(cardPreview).not.toContainText('مرجع لا نريد إدراجه');
    await cardPreview.getByRole('button', { name: 'إغلاق المعاينة' }).click();
    const review = page.getByRole('dialog', { name: 'مراجعة إدراج المقترح' });
    await page.route('**' + job, async route => {
      const response = await route.fetch();
      const json = await response.json();
      json.data.revision++;
      await route.fulfill({ response, json });
    }, { times: 1 });
    await preview.click();
    await expect(center.getByRole('alert')).toContainText('تغيّرت المهمة أو صلاحياتها');
    await expect(review).toHaveCount(0);
    await center.getByRole('button', { name: 'تحديث السجل' }).click();
    await expect(choice).toBeEnabled();
    await expect(choice).not.toBeChecked();
    await choice.check();
    await preview.click();
    await expect(review).toBeVisible();
    await expect(review).toContainText('صياغة الخبر المختارة');
    await expect(review).not.toContainText('مرجع لا نريد إدراجه');
    await expect(review).not.toContainText('مخرج أُعيد للمحاولة');
    await expect(body).not.toContainText('صياغة الخبر المختارة');
    await review.getByRole('button', { name: 'إدراج المحدد في المسودة' }).click();
    await expect(body).toContainText('صياغة الخبر المختارة');
    await expect(body).toContainText('نص الخبر الأصلي.');
    expect((await (await page.request.get('/api/v1/data')).json()).collections.news).toEqual(originalNews);
    expect((await (await page.request.get(job)).json()).data.revision).toBe(revision);
    expect(modelCalls).toEqual([]);
  } finally { await close(); }
});

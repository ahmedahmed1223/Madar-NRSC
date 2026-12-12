import { expect, test } from '@playwright/test';
import { openSettingsSection, signIn } from './helpers';

test('creates a disabled private rule draft and previews it without sending anything or changing the task', async ({ browser }) => {
  const { page } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const taskId = 'rule-create-ui-proof';
  const title = 'مهمة تجريبية لمعاينة المسودة الجديدة';
  const headers = { 'X-NRCS-Client': 'web' };
  const endpoint = '/api/v1/task-rule-drafts';
  try {
    const { user } = (await (await page.request.get('/api/v1/auth/me')).json());
    const scopedFixture = await page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'tasks', id: taskId, op: 'upsert', d: { id: taskId, title, status: 'IN_PROGRESS', priority: 'NORMAL',
        creatorId: user.id, assigneeId: user.id, departmentId: 'newsroom', stationId: 'gaza', dueDate: '2000-01-01T12:00:00.000Z' } },
    ] } });
    expect((await scopedFixture.json()).results[0]).toMatchObject({ ok: true });
    const read = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
    const before = await read();
    const previous = before.tasks.find((row: { id: string }) => row.id === taskId);
    await page.goto('/settings');
    await openSettingsSection(page, 'قوائم الإنتاج');
    await page.getByText('معاينة مسودات قواعد المهام', { exact: true }).click();
    const panel = page.getByRole('region', { name: 'معاينة مسودات قواعد المهام' });
    await panel.getByText('إنشاء مسودة قاعدة', { exact: true }).click();
    await panel.getByRole('combobox', { name: 'الحدث', exact: true }).selectOption('task.deadline_passed');
    await panel.getByRole('checkbox', { name: 'تذكير المكلّف', exact: true }).check();
    const savedPromise = page.waitForResponse(response => response.url().includes(endpoint + '/') && response.url().endsWith('/versions') &&
      response.request().method() === 'POST');
    await panel.getByRole('button', { name: 'حفظ المسودة', exact: true }).click();
    const saved = await savedPromise;
    expect(saved.ok()).toBe(true);
    const body = await saved.json();
    expect(body).toMatchObject({ executionEnabled: false, version: { revision: 1,
      rule: { event: 'task.deadline_passed', actions: ['assignee_reminder'] } } });
    await expect(panel.getByRole('combobox', { name: 'المسودة', exact: true })).toHaveValue(body.draftId);
    await panel.getByRole('combobox', { name: 'مهمة للمحاكاة', exact: true }).selectOption(taskId);
    await panel.getByRole('button', { name: 'معاينة هذا الإصدار', exact: true }).click();
    await expect(panel.getByText('لم يُنفّذ أي إجراء.', { exact: true })).toBeVisible();
    await panel.getByRole('button', { name: 'تعديل الإصدار وحفظ نسخة جديدة' }).click();
    await expect(panel.getByRole('combobox', { name: 'المسودة', exact: true })).toBeDisabled();
    await expect(panel.getByRole('combobox', { name: 'الإصدار المحفوظ' })).toBeDisabled();
    await expect(panel.getByRole('button', { name: 'معاينة هذا الإصدار' })).toBeDisabled();
    await panel.getByRole('combobox', { name: /حالة المهمة/ }).selectOption('TODO');
    await panel.getByRole('checkbox', { name: 'عند عدم تحقق الشروط', exact: true }).check();
    await panel.getByRole('checkbox', { name: 'بديل · تذكير المكلّف', exact: true }).check();
    await panel.getByRole('checkbox', { name: 'بديل · طلب موافقة', exact: true }).check();
    await panel.getByRole('button', { name: 'تقديم طلب موافقة في المسار البديل' }).click();
    await panel.getByRole('button', { name: 'حفظ إصدار جديد' }).click();
    await expect(panel.getByRole('combobox', { name: 'الإصدار المحفوظ' })).toHaveValue('2');
    await expect(panel.getByRole('combobox', { name: 'المسودة', exact: true })).toHaveValue(body.draftId);
    await panel.getByRole('button', { name: 'معاينة هذا الإصدار' }).click();
    await expect(panel.getByText(/المسار البديل.*الشرط 1/)).toBeVisible();
    await expect(panel.getByText(/كان سيُطلب اعتماد بشري/)).toBeVisible();
    await expect(panel.getByRole('button', { name: 'محاكاة الخطوة التالية' })).toHaveCount(0);
    await panel.getByRole('button', { name: 'محاكاة الموافقة' }).click();
    await expect(panel.getByText('الخطوة 2 من 2')).toBeVisible();
    await panel.getByRole('button', { name: 'معاينة هذا الإصدار' }).click();
    await expect(panel.getByText('الخطوة 2 من 2')).toBeVisible();
    await panel.getByRole('button', { name: 'محاكاة الخطوة التالية' }).click();
    await expect(panel.getByText('اكتملت المحاكاة.')).toBeVisible();
    await panel.getByRole('button', { name: 'إعادة المحاكاة من البداية' }).click();
    await panel.getByRole('button', { name: 'محاكاة الرفض' }).click();
    await expect(panel.getByText('توقفت المحاكاة بعد الرفض.')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'محاكاة الخطوة التالية' })).toHaveCount(0);
    await panel.getByRole('combobox', { name: 'الإصدار المحفوظ' }).selectOption('1');
    await expect(panel.getByText(/المسار البديل/)).toHaveCount(0);
    const after = await read();
    expect(after.tasks.find((row: { id: string }) => row.id === taskId)).toEqual(previous);
    expect(after.notifications).toEqual(before.notifications);
  } finally { await page.context().close(); }
});

test('retries an unacknowledged save with the same draft and operation IDs', async ({ browser }) => {
  const { page } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const requests: { url: string; body: string | null; status: number }[] = [];
  try {
    await page.route('**/api/v1/task-rule-drafts/*/versions', async route => {
      const response = await route.fetch();
      requests.push({ url: route.request().url(), body: route.request().postData(), status: response.status() });
      if (requests.length === 1) await route.abort('failed');
      else await route.fulfill({ response });
    });
    await page.goto('/settings');
    await openSettingsSection(page, 'قوائم الإنتاج');
    await page.getByText('معاينة مسودات قواعد المهام', { exact: true }).click();
    const panel = page.getByRole('region', { name: 'معاينة مسودات قواعد المهام' });
    await panel.getByText('إنشاء مسودة قاعدة', { exact: true }).click();
    await panel.getByRole('checkbox', { name: 'تذكير المكلّف', exact: true }).check();
    await panel.getByRole('button', { name: 'حفظ المسودة', exact: true }).click();
    const retry = panel.getByRole('button', { name: 'إعادة محاولة الحفظ', exact: true });
    await expect(retry).toBeVisible();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.status).toBeLessThan(300);
    await expect(panel.getByRole('combobox', { name: 'الحدث', exact: true })).toBeDisabled();
    const response = page.waitForResponse(r => r.url() === requests[0]?.url && r.request().method() === 'POST');
    await retry.click();
    const payload = await (await response).json();
    expect(payload).toMatchObject({ executionEnabled: false, version: { revision: 1 } });
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({ url: requests[0]?.url, body: requests[0]?.body });
    await expect(panel.getByRole('combobox', { name: 'المسودة', exact: true })).toHaveValue(payload.draftId);
  } finally { await page.context().close(); }
});

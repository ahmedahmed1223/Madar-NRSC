import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { openSettingsSection, signIn } from './helpers';

const endpoint = '/api/v1/task-rule-drafts';
const headers = { 'X-NRCS-Client': 'web' };
const name = 'معاينة مسودات قواعد المهام';

test('replays the selected private version against a scoped task without any side effects', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const { page } = admin;
  const draft = randomUUID();
  const taskId = 'e2e-task-rule-preview';
  const taskTitle = 'مهمة تدريبية فائتة الموعد';
  try {
    const { results } = await (await page.request.post('/api/v1/data/sync', { headers, data: { ops: [{
      c: 'tasks', id: taskId, op: 'upsert', d: { id: taskId, title: taskTitle, status: 'IN_PROGRESS',
        priority: 'NORMAL', assigneeId: 'usr-3', departmentId: 'newsroom', dueDate: '2000-01-01T08:00:00Z', stationId: 'beirut' },
    }] } })).json();
    expect(results).toMatchObject([{ ok: true }]);
    const makeVersion = (expectedRevision: number, action: string) => page.request.post(endpoint + '/' + draft + '/versions', {
      headers, data: { requestId: randomUUID(), expectedRevision, rule: { event: 'task.deadline_passed', conditions: [], actions: [action] } },
    });
    expect((await makeVersion(0, 'assignee_reminder')).ok()).toBe(true);
    expect((await makeVersion(1, 'department_escalation')).ok()).toBe(true);
    const readCollections = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
    const before = await readCollections();
    const requests: string[] = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname.startsWith(endpoint)) requests.push(request.method());
    });
    await page.goto('/settings');
    await openSettingsSection(page, 'قوائم الإنتاج');
    expect(requests).toEqual([]);
    await page.getByText(name, { exact: true }).click();
    const panel = page.getByRole('region', { name });
    await panel.getByRole('combobox', { name: 'المسودة', exact: true }).selectOption(draft);
    const versions = panel.getByRole('combobox', { name: 'الإصدار المحفوظ' });
    await expect(versions).toHaveValue('2');
    await versions.selectOption('1');
    const taskPicker = panel.getByRole('combobox', { name: 'مهمة للمحاكاة' });
    await expect(taskPicker.getByRole('option', { name: taskTitle + ' · بيروت', exact: true })).toHaveAttribute('value', taskId);
    await taskPicker.selectOption(taskId);
    const response = page.waitForResponse(reply => reply.url().endsWith(endpoint + '/' + draft + '/preview') && reply.request().method() === 'POST');
    await panel.getByRole('button', { name: 'معاينة هذا الإصدار' }).click();
    const firstPreview = await response;
    expect(firstPreview.request().postDataJSON()).toEqual({ revision: 1, taskId });
    expect(await firstPreview.json()).toMatchObject({ executionEnabled: false, revision: 1, result: {
      status: 'matched', effects: [{ kind: 'assignee_reminder' }],
    } });
    await expect(panel.getByRole('status')).toContainText('كان التذكير سيُوجّه إلى المكلّف');
    await versions.selectOption('2');
    await expect(panel.getByRole('status')).not.toBeVisible();
    await panel.getByRole('button', { name: 'معاينة هذا الإصدار' }).click();
    await expect(panel.getByRole('status')).toContainText('كان التنبيه سيُرفع إلى القسم');
    expect(requests).toEqual(['GET', 'GET', 'POST', 'POST']);
    const after = await readCollections();
    expect(after.tasks).toEqual(before.tasks);
    expect(after.notifications).toEqual(before.notifications);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally { await admin.close(); }
});

test('does not expose draft browsing or call the draft API for ordinary assigned staff', async ({ browser }) => {
  const staff = await signIn(browser, 'reporter@akhbar.tv', { serviceWorkers: 'block' });
  const { page } = staff;
  const requests: string[] = [];
  try {
    page.on('request', request => { if (request.url().includes(endpoint)) requests.push(request.url()); });
    await page.goto('/settings');
    await expect(page.getByText(name, { exact: true })).toHaveCount(0);
    expect(requests).toEqual([]);
  } finally { await staff.close(); }
});

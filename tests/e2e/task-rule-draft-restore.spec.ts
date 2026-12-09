import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { openSettingsSection, signIn } from './helpers';

const endpoint = '/api/v1/task-rule-drafts';
const headers = { 'X-NRCS-Client': 'web' };
const name = 'معاينة مسودات قواعد المهام';
const oldRule = { event: 'task.deadline_passed', conditions: [{ kind: 'status_is', value: 'IN_PROGRESS' }], actions: ['assignee_reminder'] };
const newRule = { event: 'task.blocked', conditions: [], actions: ['department_escalation'] };

for (const width of [390, 1440]) {
  test(`compares and restores a private disabled draft without running it (${width})`, async ({ browser }) => {
    const user = await signIn(browser, 'admin@akhbar.tv', { viewport: { width, height: 900 }, serviceWorkers: 'block' });
    const { page } = user;
    const draft = endpoint + '/' + randomUUID();
    const draftId = draft.split('/').at(-1)!;
    const post = (suffix: string, data: object) => page.request.post(draft + suffix, { headers, data });
    const read = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
    const put = (expectedRevision: number, rule: object) =>
      post('/versions', { expectedRevision, rule, requestId: randomUUID() });
    const open = async () => {
      await page.goto('/settings');
      await openSettingsSection(page, 'قوائم الإنتاج');
      await page.getByText(name, { exact: true }).click();
      const region = page.getByRole('region', { name });
      await region.getByRole('combobox', { name: 'المسودة', exact: true }).selectOption(draftId);
      return region;
    };
    try {
      expect((await put(0, oldRule)).ok()).toBe(true);
      expect((await put(1, newRule)).ok()).toBe(true);
      const before = await read();
      const requests: { body: string | null; status: number }[] = [];
      await page.route('**' + draft + '/restore', async route => {
        const response = await route.fetch();
        requests.push({ body: route.request().postData(), status: response.status() });
        if (width === 390 && requests.length === 1) await route.abort('failed');
        else await route.fulfill({ response });
      });
      if (width === 1440) {
        const foreign = await signIn(browser, 'producer@akhbar.tv');
        try {
          const attemptedRestore = { fromRevision: 1, expectedRevision: 2, requestId: randomUUID() };
          const response = await foreign.page.request.post(draft + '/restore', { headers, data: attemptedRestore });
          const missing = await foreign.page.request.post(endpoint + '/' + randomUUID() + '/restore', { headers, data: attemptedRestore });
          expect([403, 404, 409]).toContain(response.status());
          expect(response.status()).toBe(missing.status());
          expect(await response.json()).toEqual(await missing.json());
          expect((await foreign.page.request.get(draft)).status()).toBe(404);
        } finally { await foreign.page.context().close(); }
      }
      const region = await open();
      const versions = region.getByRole('combobox', { name: 'الإصدار المحفوظ' });
      await expect(versions).toHaveValue('2');
      await versions.selectOption('1');
      const start = region.getByRole('button', { name: 'استعادة هذه النسخة كمسودة جديدة' });
      await expect(start).toBeVisible({ timeout: 5_000 });
      await start.click();
      const compare = region.getByRole('region', { name: 'مقارنة النسختين قبل الاستعادة' });
      await expect(compare).toContainText('الإصدار الحالي 2');
      await expect(compare).toContainText('الإصدار المختار 1');
      await expect(compare).toContainText('تعطّل المهمة');
      await expect(compare).toContainText('قيد التنفيذ');
      await expect(compare).toContainText('تذكير المكلّف');
      await expect(compare).toContainText('لا تُفعَّل القاعدة');
      expect(requests).toHaveLength(0);
      await compare.getByRole('button', { name: 'إلغاء', exact: true }).click();
      await expect(compare).toHaveCount(0);
      await start.click();
      if (width === 1440) expect((await put(2, newRule)).ok()).toBe(true);
      await compare.getByRole('button', { name: 'تأكيد الاستعادة' }).click();
      if (width === 390) {
        await compare.getByRole('button', { name: 'إعادة محاولة الاستعادة' }).click();
        await expect.poll(() => requests.length).toBe(2);
        expect(requests[0]).toEqual(requests[1]);
      } else {
        await expect(region.getByRole('alert')).toContainText('تغيّرت المسودة');
        expect(requests.map(r => r.status)).toEqual([409]);
        await expect(versions).toHaveValue('3');
        await versions.selectOption('1');
        await start.click();
        await expect(compare).toContainText('الإصدار الحالي 3');
        await compare.getByRole('button', { name: 'تأكيد الاستعادة' }).click();
        await expect.poll(() => requests.length).toBe(2);
        expect(JSON.parse(requests[0].body!).requestId).not.toBe(JSON.parse(requests[1].body!).requestId);
      }
      const tip = width === 390 ? 3 : 4;
      await expect(versions).toHaveValue(String(tip));
      await expect(versions.locator('option:checked')).toContainText('مستعاد من الإصدار 1');
      const reopened = await open();
      await expect(reopened.getByRole('combobox', { name: 'الإصدار المحفوظ' }).locator('option')).toHaveCount(tip);
      const history = await (await page.request.get(draft, { headers })).json();
      expect(history).toMatchObject({ executionEnabled: false });
      expect(history.versions.filter((version: { operation: string }) => version.operation === 'restore'))
        .toMatchObject([{ revision: tip, fromRevision: 1, rule: oldRule }]);
      const after = await read();
      expect(after.tasks).toEqual(before.tasks);
      expect(after.notifications).toEqual(before.notifications);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    } finally { await page.context().close(); }
  });
}

test('masks private draft comparison when a successful restore reply is followed by a workspace switch', async ({ browser }) => {
  const { page } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const draftId = randomUUID();
    const draft = endpoint + '/' + draftId;
    for (const [expectedRevision, rule] of [oldRule, newRule].entries()) {
      const saved = await page.request.post(draft + '/versions', { headers, data: { expectedRevision, rule, requestId: randomUUID() } });
      expect(saved.ok()).toBe(true);
    }
    let committed = false;
    await page.route('**' + draft + '/restore', async route => {
      expect(route.request().headers()).toHaveProperty('x-nrcs-rule-draft-scope');
      const response = await route.fetch();
      committed = response.ok();
      await route.fulfill({ response });
    });
    await page.route('**' + endpoint + '/scope', route => committed
      ? route.fulfill({ status: 409, json: { success: false, code: 'DRAFT_SCOPE_CHANGED', error: 'تغيّر نطاق مساحة العمل.' } })
      : route.continue());
    await page.goto('/settings');
    await openSettingsSection(page, 'قوائم الإنتاج');
    await page.getByText(name, { exact: true }).click();
    const region = page.getByRole('region', { name });
    await region.getByRole('combobox', { name: 'المسودة', exact: true }).selectOption(draftId);
    const versions = region.getByRole('combobox', { name: 'الإصدار المحفوظ' });
    await expect(versions).toHaveValue('2');
    await versions.selectOption('1');
    await region.getByRole('button', { name: 'استعادة هذه النسخة كمسودة جديدة' }).click();
    await region.getByRole('button', { name: 'تأكيد الاستعادة' }).click();
    await expect(region.getByRole('alert')).toContainText('تغيّرت مساحة العمل');
    await expect(region.getByRole('region', { name: 'مقارنة النسختين قبل الاستعادة' })).toHaveCount(0);
    await expect(versions).toHaveCount(0);
    await expect(region.getByText('تمت الاستعادة', { exact: false })).toHaveCount(0);
    await expect(region.getByRole('button', { name: 'إعادة محاولة الاستعادة' })).toHaveCount(0);
    expect(committed).toBe(true);
    expect((await (await page.request.get(draft)).json()).versions).toHaveLength(3);
  } finally { await page.context().close(); }
});

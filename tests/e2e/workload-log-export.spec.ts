import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('combined reports respect work-log export denial without blocking production, handover or a filtered CSV', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const contexts = [admin.page.context()];
  try {
    const permissions = '/api/v1/admin/permissions';
    const { data } = await (await admin.page.request.get(permissions)).json();
    const editor = data.users.find((user: { id: string }) => user.id === 'usr-2');
    const write = await admin.page.request.put(permissions, { headers: { 'X-NRCS-Client': 'web' },
      data: { version: data.version, kind: 'user', id: editor.id, permissions: [...(editor.customPermissions ?? []), '!workLog.export'] } });
    expect(write.status()).toBe(200);
    const { page, errors } = await signIn(browser, 'editor@akhbar.tv');
    contexts.push(page.context());
    const title = 'إنجاز تجريبي لملف الموظف';
    // Keep the live fixture's permission decision, add a dated item for the download assertion.
    await page.route('**/api/v1/data/workload-summary', async route => {
      const response = await route.fetch();
      const result = await response.json();
      expect(result.canExportWorkLog).toBe(false);
      result.items.push({ key: 'work-log:test', source: 'WORK_LOG', title, typeName: 'إنجاز', userId: editor.id,
        open: false, blocked: false, overdue: false, points: 1, doneAt: new Date().toISOString(),
        ref: { nav: 'work-log', id: 'test' } });
      await route.fulfill({ response, json: result });
    });
    await page.goto('/workload');
    const report = page.getByRole('button', { name: 'الأعباء والأداء', exact: true });
    const tab = (name: string) => page.getByRole('tab', { name, exact: true });
    await expect(report.or(tab('الفرق والأعباء')).first()).toBeVisible();
    if (await report.isVisible()) await report.click();
    const print = page.getByRole('button', { name: 'طباعة / حفظ PDF' });
    const csv = page.getByRole('button', { name: 'CSV', exact: true });
    const notice = page.getByText(/لا تملك صلاحية تصدير سجل العمل/);
    await expect(notice).toBeVisible();
    await expect(csv).toBeDisabled();
    await expect(print).toBeDisabled();
    await tab('الإنتاج').click();
    await expect(csv).toBeEnabled();
    await expect(print).toBeEnabled();
    await tab('تسليم المناوبة').click();
    await expect(print).toBeEnabled();
    await tab('ملف موظف').click();
    await page.getByRole('combobox', { name: 'الموظف', exact: true }).selectOption(editor.id);
    await expect(page.getByText(title)).toBeVisible();
    await expect(notice).toBeVisible();
    await expect(csv).toBeDisabled();
    await expect(print).toBeDisabled();
    await page.emulateMedia({ media: 'print' });
    await expect(page.getByText(title)).toBeHidden();
    await page.emulateMedia({ media: 'screen' });
    await page.getByText('احتساب إنجازات سجل العمل', { exact: true }).click();
    await expect(notice).toHaveCount(0);
    await expect(page.getByText(title)).toHaveCount(0);
    await expect(print).toBeEnabled();
    const [download] = await Promise.all([page.waitForEvent('download'), csv.click()]);
    const contents = await readFile(await download.path(), 'utf8');
    expect(contents).toContain('دون إنجازات سجل العمل');
    expect(contents).not.toContain(title);
    await tab('الفرق والأعباء').click();
    await expect(csv).toBeEnabled();
    await expect(print).toBeEnabled();
    expect(errors).toEqual([]);
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
});

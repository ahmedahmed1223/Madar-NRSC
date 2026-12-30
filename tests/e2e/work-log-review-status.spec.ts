import { expect, test } from '@playwright/test';
import { signIn, stationDay } from './helpers';

test('saving a graphics status in a batch returns to editable history without approving the work', async ({ browser }) => {
  const manager = await signIn(browser, 'admin@akhbar.tv');
  const staff = await signIn(browser, 'producer@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const { page } = staff;
  try {
    const { configuration } = await (await page.request.get('/api/v1/work-log?metadataOnly=1')).json();
    const template = {
      id: 'cg-review', title: 'اعتماد الجرافيك', reviewRequired: true, titleFieldId: 'subject',
      fields: [
        { id: 'subject', label: 'عنوان المادة', kind: 'text', required: true },
        { id: 'status', label: 'حالة الجرافيك', kind: 'choice', required: true,
          options: ['قيد التنفيذ', 'تم الاعتماد'] },
        { id: 'decision', label: 'قرار القسم', kind: 'choice', managerOnly: true,
          options: ['تم الاعتماد', 'يلزم تصحيح'] },
      ],
    };
    const result = await manager.page.request.put('/api/v1/work-log/configuration', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { departmentId: configuration.departmentId, graceDays: 2, requireApproval: false, templates: [template] },
    });
    expect(result.status(), await result.text()).toBe(200);
    await page.goto('/work-log');
    const history = page.getByRole('tab', { name: 'الإنجازات السابقة' });
    await history.click();
    await page.getByRole('group', { name: 'عرض سجل العمل' }).getByRole('button', { name: 'المهام والتكليفات' }).click();
    await page.getByRole('tab', { name: 'إضافة إنجاز' }).click();
    await page.getByLabel('تاريخ العمل', { exact: true }).fill(await stationDay(page));
    await page.getByRole('button', { name: 'إضافة إنجاز', exact: true }).click();
    const title = 'شريط لقاء تجريبي';
    await page.getByRole('textbox', { name: /عنوان المادة/ }).fill(title);
    await page.getByRole('combobox', { name: /حالة الجرافيك/ }).selectOption('تم الاعتماد');
    const posted = page.waitForResponse(res => res.request().method() === 'POST' && res.url().endsWith('/work-log/entries'));
    await page.getByRole('button', { name: 'حفظ الدفعة', exact: true }).click();
    const { entryIds: [entryId], pendingCount } = await (await posted).json();
    expect(pendingCount).toBe(1);
    await expect(page.getByText(/حُفظت الدفعة/)).toBeVisible();
    const record = page.getByRole('row').filter({ hasText: title });
    await expect(record).toBeVisible();
    await expect(record).toContainText('بانتظار الاعتماد');
    await record.getByRole('button', { name: 'تعديل الإنجاز' }).click();
    const edit = page.getByRole('dialog', { name: 'تعديل الإنجاز' });
    const status = edit.getByRole('combobox', { name: /حالة الجرافيك/ });
    await expect(status).toHaveValue('تم الاعتماد');
    await status.selectOption('قيد التنفيذ');
    await edit.getByRole('button', { name: 'حفظ التعديل' }).click();
    await expect(page.getByText('حُفظ تعديل الإنجاز.')).toBeVisible();
    await page.reload();
    await history.click();
    await expect(record).toContainText('بانتظار الاعتماد');
    await record.getByRole('button', { name: 'تعديل الإنجاز' }).click();
    await expect(status).toHaveValue('قيد التنفيذ');
    const review = manager.page;
    const decisions: string[] = [];
    review.on('request', req => { if (req.url().endsWith('/review') && req.method() === 'POST') decisions.push(req.url()); });
    await review.goto('/work-log-reports/' + entryId);
    const choice = review.getByRole('combobox', { name: /قرار القسم/ });
    await choice.selectOption('تم الاعتماد');
    await review.getByRole('button', { name: 'تراجع عن تغييرات المراجعة' }).click();
    await expect(choice).toHaveValue('');
    await choice.selectOption('يلزم تصحيح');
    await review.reload();
    await expect(choice).toBeEnabled();
    await choice.selectOption('تم الاعتماد');
    await expect(choice).toHaveValue('تم الاعتماد');
    expect(decisions).toEqual([]);
    const pending = await review.request.get('/api/v1/work-log/rows?view=reports&entryId=' + entryId);
    expect((await pending.json()).items[0].entry).toMatchObject({ status: 'pending', values: { status: 'قيد التنفيذ' } });
    expect(manager.errors).toEqual([]);
    expect(staff.errors).toEqual([]);
  } finally {
    await Promise.all([staff.close(), manager.close()]);
  }
});

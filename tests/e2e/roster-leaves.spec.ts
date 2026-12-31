import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('employee submits a private leave and a scoped manager reviews on a separate screen', async ({ browser }) => {
  test.setTimeout(120_000);
  const employee = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const manager = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1366, height: 768 }, serviceWorkers: 'block' });
  try {
    // The department-head journey can move this employee before the leave journey.
    const { user } = await (await employee.page.request.get('/api/v1/auth/me')).json();
    expect(user.departmentId).toBeTruthy();
    await employee.page.goto('/my-roster');
    const personal = employee.page.getByRole('region', { name: 'إجازاتي' });
    await expect(personal).toBeVisible();
    await expect(personal.getByRole('region',{name:'رصيدي الشخصي'})).toBeVisible();
    expect(await personal.evaluate(node=>node.scrollWidth-node.clientWidth)).toBeLessThanOrEqual(1);
    await personal.getByRole('button', { name: 'طلب إجازة', exact: true }).click();
    await expect(personal.getByRole('status',{name:'معاينة خصم الإجازة'})).toBeVisible();
    await personal.getByLabel('ملاحظة خاصة (اختياري)').fill('اختبار إجازة معزول');
    await personal.getByRole('button', { name: 'إرسال طلب الإجازة' }).click();
    await expect(personal.getByText('أُرسل طلب الإجازة للمراجعة.', { exact: false })).toBeVisible();
    await expect(personal.getByText('اختبار إجازة معزول', { exact: false })).toBeVisible();
    await expect(personal.getByRole('button', { name: 'سحب الطلب' })).toBeVisible();
    await manager.page.goto('/roster');
    await manager.page.getByRole('combobox', { name: 'القسم', exact: true }).selectOption(user.departmentId, {timeout:15_000});
    const panel = manager.page.getByRole('region', { name: 'إدارة الإجازات' });
    await expect(panel.getByRole('region',{name:'رصيدي الشخصي'})).toHaveCount(0);
    const row = panel.locator('li').filter({ hasText: 'اختبار إجازة معزول' });
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: 'اعتماد', exact: true }).click();
    await row.getByRole('button', { name: 'تأكيد القرار' }).click();
    await expect(row.getByText('معتمدة', { exact: true })).toBeVisible();
    await employee.page.reload();
    await expect(personal.locator('li').filter({ hasText: 'اختبار إجازة معزول' }).getByText('معتمدة', { exact: true })).toBeVisible();
    await expect(personal.getByRole('button', { name: 'سحب الطلب' })).toHaveCount(0);
    const custom = manager.page.getByRole('region',{name:'مناوبة مخصصة'});
    await custom.getByRole('button',{name:'إضافة مناوبة مخصصة'}).click();
    await custom.getByRole('combobox',{name:'الموظف'}).selectOption('usr-3');
    await custom.getByLabel('اسم المناوبة').fill('مناوبة اختبار خاصة');
    await custom.getByLabel('البدء').fill('22:15');
    await custom.getByLabel('الانتهاء').fill('03:30');
    await expect(custom.getByText('تنتهي في اليوم التالي')).toBeVisible();
    await custom.getByRole('button',{name:'حفظ المناوبة المخصصة'}).click();
    await expect(manager.page.getByRole('region',{name:'جدول الدوام الأسبوعي'}).getByText('مناوبة اختبار خاصة',{exact:false})).toBeVisible();
    await expect(custom.getByRole('button',{name:'إضافة مناوبة مخصصة'})).toBeVisible();
    const persisted = await (await manager.page.request.get('/api/v1/data')).json();
    expect(persisted.collections.roster.some((row:any)=>row.d.shiftLabel==='مناوبة اختبار خاصة' && row.d.startTime==='22:15' && row.d.endTime==='03:30')).toBe(true);
    await manager.page.setViewportSize({ width: 320, height: 700 });
    expect(await panel.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    expect(employee.errors).toEqual([]);
    expect(manager.errors).toEqual([]);
  } finally { await employee.close(); await manager.close(); }
});

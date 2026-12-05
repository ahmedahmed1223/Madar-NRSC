import { expect, test } from '@playwright/test';
import { openNav, signIn, stationDay } from './helpers';

test('a topic creates assignments and links a field achievement across workspaces', async ({ browser }) => {
  test.setTimeout(60_000);
  const manager = await signIn(browser, 'admin@akhbar.tv');
  const staff = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const { page } = manager;
  try {
    const today = await stationDay(page);
    const result = await page.request.post('/api/v1/work-focus', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { title: 'متابعة المنخفض الجوي', stationIds: [], departmentIds: [], startsOn: today, endsOn: today, priority: 'NORMAL', state: 'OPEN' },
    });
    expect(result.status(), await result.text()).toBe(201);
    const { id } = await result.json();
    const path = '/work-focus/' + id;
    await page.goto(path);
    await page.getByRole('link', { name: 'إنشاء مهمة مرتبطة' }).click();
    await expect(page.getByText('سترتبط المهمة بالمحدد بعد تأكيد حفظها.')).toBeVisible();
    await page.getByRole('radio', { name: 'الوضع الحر' }).check();
    await page.getByLabel('عنوان المهمة').fill('جمع إفادات ميدانية');
    await page.getByRole('button', { name: 'التالي', exact: true }).click();
    await page.getByLabel('المسؤول المكلّف').selectOption('usr-6');
    await page.getByRole('button', { name: 'التالي', exact: true }).click();
    await page.getByRole('button', { name: 'تأكيد الإسناد', exact: true }).click();
    const detail = async () => (await page.request.get('/api/v1/work-focus/' + id)).json();
    await expect.poll(async () => (await detail()).links.map((link: { title: string }) => link.title)).toContain('جمع إفادات ميدانية');

    const drawer = page.getByRole('dialog', { name: 'جمع إفادات ميدانية' });
    await drawer.getByRole('button', { name: 'إغلاق تفاصيل المهمة' }).click();
    await expect(drawer).toBeHidden();
    await openNav(page, 'المحددات');
    await page.getByRole('link', { name: 'متابعة المنخفض الجوي', exact: true }).and(page.locator('a[href="' + path + '"]')).click();
    await page.getByRole('link', { name: 'إنشاء تكليف مرتبط' }).click();
    await page.getByRole('button', { name: /الوضع الحر/ }).click();
    await page.getByLabel('عنوان المادة *', { exact: true }).fill('مونتاج تقرير المنخفض');
    await page.getByRole('button', { name: 'التالي', exact: true }).click();
    await page.getByRole('button', { name: 'مراجعة التكليف', exact: true }).click();
    await page.getByRole('button', { name: 'إنشاء التكليف', exact: true }).click();
    await expect.poll(async () => (await detail()).links.map((link: { title: string }) => link.title)).toContain('مونتاج تقرير المنخفض');

    await staff.page.goto('/work-log');
    await staff.page.getByRole('button', { name: 'إضافة إنجاز', exact: true }).click();
    const item = staff.page.getByRole('group', { name: 'إنجاز ١', exact: true }).or(staff.page.getByRole('group', { name: 'إنجاز 1', exact: true }));
    await item.locator('input[required]').first().fill('مادة للتغطية');
    await item.getByLabel('ملخص الإنجاز *', { exact: true }).fill('إنجاز مستقل عن المنخفض');
    await item.getByLabel('المحدد (اختياري)', { exact: true }).selectOption(id, { timeout: 8_000 });
    await staff.page.getByRole('button', { name: 'حفظ الدفعة', exact: true }).click();
    await expect.poll(async () => (await detail()).links.map((link: { title: string }) => link.title)).toContain('إنجاز مستقل عن المنخفض');

    const latest = await detail();
    expect(latest.totals.linked).toBe(3);
    const own = latest.links.find((link: { kind: string }) => link.kind === 'workLogEntries');
    await staff.page.goto('/work-log/' + own.recordId);
    await expect(staff.page.getByRole('heading', { name: 'إنجاز مستقل عن المنخفض' })).toBeVisible();
    await expect(staff.page.getByRole('button', { name: 'المحددات المرتبطة' })).toBeVisible();
  } finally {
    await Promise.all([page.context().close(), staff.page.context().close()]);
  }
});

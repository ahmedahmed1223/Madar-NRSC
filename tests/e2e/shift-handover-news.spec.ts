import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { currentShift } from '../../src/shared/roster';

test('E04 and E08 · search open news and accept fifteen selectively without changing the author or shift acknowledgement', async ({ browser }) => {
  test.setTimeout(90_000);
  const outgoing = await signIn(browser, 'admin@akhbar.tv');
  const { page } = outgoing;
  const headers = { 'X-NRCS-Client': 'web' };
  let recipient: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const data = (await (await page.request.get('/api/v1/data')).json()).collections;
    const save = async (ops: object[]) => {
      const res = await page.request.post('/api/v1/data/sync', { headers, data: { ops } });
      for (const result of (await res.json()).results) expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    };
    const settings = data.settings[0];
    await save([{ c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: { ...settings.d, defaultTimezone: 'UTC' } },
      ...['usr-1','usr-6'].map(id => {
        const row = data.users.find((user: any) => user.id === id);
        return { c: 'users', id, op: 'upsert', baseV: row.v, d: { ...row.d, stationId: 'gaza', departmentId: 'newsroom',
          ...(id === 'usr-6' && { role: 'JOURNALIST', customPermissions: ['handover.view'] }) } };
      })]);
    const { date, shift } = currentShift(new Date(), 'UTC');
    const rosterId = `${date}:newsroom:${shift}:usr-6`;
    if (!data.roster.some((row: any) => row.id === rosterId)) {
      await save([{ c:'roster', id: rosterId, op:'upsert', d: { id: rosterId, date, shift, departmentId:'newsroom', userId:'usr-6', userName:'محرر الوردية' } }]);
    }
    const now = new Date().toISOString();
    const ids = Array.from({ length: 35 }, (_, n) => 'news-e04-' + n);
    await save(ids.map((id, n) => ({ c:'news', id, op:'upsert', d:{
      id, authorId:'usr-1', title: 'أخبار المناوبة التجريبية رقم ' + n, shortTitle:'مناوبة', slug:id, content:'نص الخبر', summary:'',
      mainImageUrl:'', sourceId:'', categoryId:'', status:'DRAFT', priority:'NORMAL', keywords:[], locationName:'', eventDate:now,
      isBreaking:false, workflowLogs:[], viewsCount:0, createdAt:now, updatedAt:now, stationId:'gaza', internalNotes:'تحتاج متابعة' } })));
    await page.goto('/roster/handover');
    await page.getByRole('button', { name: 'إنشاء تسليم' }).click();
    await page.getByLabel('عنوان التسليم').fill('تسليم أخبار التدريب');
    await page.getByLabel('تاريخ الوردية المستلمة').fill(date);
    await page.getByLabel('الوردية المستلمة', { exact: true }).selectOption(shift);
    await page.getByText(/اختيار أخبار مفتوحة/).click();
    await page.getByLabel('بحث في الأخبار المفتوحة').fill('اخبار المناوبة التجريبية');
    await page.getByRole('button', { name: /تحديد النتائج حتى/ }).click();
    await page.getByLabel(/عرض مسؤولية تحرير المحدّد/).check();
    await page.getByRole('button', { name: 'إضافة الأخبار المحددة (35)' }).click();
    await page.getByLabel('ملاحظة المرجع 1', { exact:true }).fill('راجع اسم المصدر');
    await page.getByRole('button', { name:'حفظ المسودة', exact:true }).click();
    await page.getByRole('button', { name:'نشر التسليم', exact:true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name:'نشر التسليم', exact:true }).click();
    await expect(page.getByRole('status').filter({ hasText:'نُشر التسليم' })).toBeVisible();
    recipient = await signIn(browser, 'reporter@akhbar.tv', { viewport: { width:390, height:844 } });
    const incoming = recipient.page;
    await incoming.goto('/roster/handover');
    await incoming.getByRole('button', { name:'تسليم أخبار التدريب', exact:true }).click();
    await incoming.getByRole('button', { name:'تأكيد الاستلام', exact:true }).click();
    await expect(incoming.getByRole('status').filter({ hasText:'تأكد استلام الوردية' })).toBeVisible();
    const panel = incoming.getByRole('region', { name:'أخبار تسليم الوردية' });
    await panel.getByRole('button', { name:'تحديد المتاح للاستلام' }).click();
    for (let n = 15; n < ids.length; n++) {
      await panel.getByLabel('قبول تحرير أخبار المناوبة التجريبية رقم ' + n, { exact:true }).uncheck();
    }
    await panel.getByRole('button', { name:'قبول مسؤولية التحرير (15)' }).click();
    await incoming.getByRole('alertdialog').getByRole('button', { name:'تأكيد قبول التحرير' }).click();
    await expect(panel.getByText(/قبِل التحرير/)).toHaveCount(15);
    await expect(panel.getByText('راجع اسم المصدر')).toBeVisible();
    const after = (await (await page.request.get('/api/v1/data')).json()).collections.news;
    ids.forEach((id, n) => {
      const row = after.find((r: any) => r.id === id).d;
      expect(row.authorId).toBe('usr-1');
      expect(row.internalNotes).toBe('تحتاج متابعة');
      expect(row.deskAssignment?.userId).toBe(n < 15 ? 'usr-6' : undefined);
    });
    expect(recipient.errors).toEqual([]);
    expect(outgoing.errors).toEqual([]);
  } finally { await Promise.allSettled([outgoing.close(), recipient?.close()]); }
});

import { expect, test, type Page } from '@playwright/test';
import { openNav, signIn } from './helpers';
import type { NewsItem } from '../../src/types';

const complete = 'هذه مادة تجريبية كاملة عن افتتاح مركز الخدمات الصحية الجديد في المدينة بمشاركة الجهات المعنية.';
const headers = { 'X-NRCS-Client': 'web' };
async function submit(page: Page, id: string, d: Partial<NewsItem>, baseV?: number) {
  const response = await page.request.post('/api/v1/data/sync', {
    headers, data: { ops: [{ c: 'news', op: 'upsert', id, baseV, d: { ...d, id } }] },
  });
  const { results } = await response.json();
  expect(results[0]).toMatchObject({ ok: true });
  return results[0].row as { v: number; d: NewsItem };
}

async function story(page: Page, id: string): Promise<NewsItem | undefined> {
  const { collections } = await (await page.request.get('/api/v1/data')).json();
  return collections.news.find((row: {id: string}) => row.id === id)?.d;
}

test('bulk approval preserves scheduled stories and cancelling a schedule requires a separate dated confirmation', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv');
  try {
    const first = 'schedule-mixed-a';
    const second = 'schedule-mixed-b';
    const title = 'انتقاء المراجعة';
    const base = { title, content: complete, status: 'UNDER_REVIEW' as const, priority: 'NORMAL' as const, keywords: [], workflowLogs: [] };
    let row = await submit(page, first, { ...base, title: title + ' المجدولة' });
    row = await submit(page, first, { ...row.d, status: 'APPROVED' }, row.v);
    const scheduledDate = new Date(Date.now() + 86400000).toISOString();
    await submit(page, first, { ...row.d, status: 'SCHEDULED', scheduledDate }, row.v);
    await submit(page, second, { ...base, title: title + ' الجاهزة' });
    await page.reload();
    await openNav(page, 'الأخبار');
    await page.getByRole('searchbox', { name: 'البحث في الأخبار' }).fill(title);
    const scheduled = page.locator('[data-news-id="' + first + '"]');
    const approval = page.getByRole('button', { name: 'اعتماد المحدد', exact: true });
    await scheduled.getByRole('checkbox').click();
    await expect(approval).toBeDisabled();
    await expect(scheduled.getByRole('button', { name: 'اعتماد الخبر' })).toHaveCount(0);
    await page.locator('[data-news-id="' + second + '"]').getByRole('checkbox').click();
    await approval.click();
    const bulk = page.getByRole('alertdialog');
    await expect(bulk).toContainText('اعتماد 1 من 2');
    await bulk.getByRole('button', { name: 'اعتماد', exact: true }).click();
    await expect.poll(() => story(page, second)).toMatchObject({ status: 'APPROVED' });
    expect(await story(page, first)).toMatchObject({ status: 'SCHEDULED', scheduledDate });
    const cancelSchedule = scheduled.getByRole('button', { name: 'إلغاء الجدولة' });
    await cancelSchedule.click();
    const dialog = page.getByRole('dialog', { name: 'إلغاء جدولة النشر' });
    await expect(dialog).toContainText('موعد النشر الحالي');
    await expect(dialog).toContainText(/\d{1,2}:\d{2}/);
    await dialog.getByRole('button', { name: 'إلغاء', exact: true }).click();
    expect(await story(page, first)).toMatchObject({ status: 'SCHEDULED', scheduledDate });
    await page.goto('/news/' + first);
    await page.getByRole('button', { name: 'إلغاء الجدولة', exact: true }).first().click();
    await expect(dialog).toContainText('موعد النشر الحالي');
    await dialog.getByRole('button', { name: 'تأكيد إلغاء الجدولة' }).click();
    await expect.poll(() => story(page, first)).toMatchObject({ status: 'APPROVED' });
  } finally { await close(); }
});

test('the assigned journalist acknowledges one desk story and keeps production notes out of its text', async ({ browser }) => {
  const desk = await signIn(browser, 'editor@akhbar.tv');
  const id = 'review-handoff';
  const note = 'ملاحظة للديسك فقط';
  try {
    const draft = { title: 'افتتاح مركز الخدمات الجديد', status: 'DRAFT' as const, content: '', internalNotes: note };
    await submit(desk.page, id, draft);
    await submit(desk.page, id + '-other', { ...draft, title: 'تصريح آخر من المصدر' });
    await desk.page.goto('/news/' + id);
    const region = desk.page.getByRole('region', { name: 'تسليم الخبر للديسك' });
    await region.getByRole('button', { name: 'تسليم لمحرر' }).click();
    await region.getByRole('combobox', { name: 'المحرر المكلّف' }).selectOption('usr-3');
    await region.getByRole('button', { name: 'تأكيد الإسناد' }).click();
    await expect.poll(() => story(desk.page, id)).toMatchObject({ deskAssignment: { userId: 'usr-3' } });
    await desk.page.getByTitle('العودة لقائمة الأخبار', { exact: true }).click();
    await expect(desk.page.locator('#news-headline-input')).toHaveCount(0);
  } finally { await desk.close(); }
  const { page, close } = await signIn(browser, 'journalist@akhbar.tv');
  try {
    await page.goto('/news/' + id);
    const handoff = page.getByRole('region', { name: 'تسليم الخبر للديسك' });
    await expect(handoff).toHaveCount(1);
    await expect(handoff).toContainText('بانتظار تأكيد استلام المحرر');
    const acknowledge = handoff.getByRole('button', { name: 'تأكيد الاستلام', exact: true });
    await expect(acknowledge).toHaveCount(1);
    await expect(acknowledge).toBeEnabled();
    await acknowledge.click();
    await expect(handoff).toContainText('أكّد الاستلام');
    await expect(page.locator('#news-editor-view-field-1')).toHaveValue(note);
    await page.locator('#news-body-editor [contenteditable="true"]').fill(complete);
    await page.getByRole('button', { name: 'حفظ التغييرات', exact: true }).first().click();
    await expect.poll(() => story(page, id)).toMatchObject({
      deskReceipt: { userId: 'usr-3' }, internalNotes: note, content: expect.stringContaining(complete),
    });
    expect((await story(page, id))?.content).not.toContain(note);
    // The API can see the row before this tab processes its save receipt.
    await expect(page.getByText('تم الحفظ على الخادم', { exact: true })).toBeVisible();
    await page.getByTitle('العودة لقائمة الأخبار', { exact: true }).click();
    await expect(page.locator('#news-headline-input')).toHaveCount(0);
    await page.goto('/news/' + id + '-other');
    await expect(page.locator('#news-headline-input')).toHaveAttribute('readonly', '');
  } finally { await close(); }
});

test('an offline approval remains visibly local until the server confirms it', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv');
  const id = 'pending-review-decision';
  try {
    await submit(page, id, { title: 'مراجعة خبر أثناء انقطاع الاتصال', content: complete, status: 'UNDER_REVIEW' });
    await page.goto('/news/' + id);
    await page.getByRole('button', { name: 'اعتماد الخبر للنشر', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /نقل الخبر إلى/ });
    await page.context().setOffline(true);
    await dialog.getByRole('button', { name: 'تأكيد ونقل الحالة' }).click();
    await expect(dialog).toHaveCount(0);
    const pending = page.getByText('بانتظار تأكيد الخادم', { exact: true });
    await expect(pending).toBeVisible();
    await expect(page.getByText('أكّد الخادم القرار', { exact: true })).toHaveCount(0);
    await expect(page.locator('#news-headline-input')).toHaveValue('مراجعة خبر أثناء انقطاع الاتصال');
    await page.context().setOffline(false);
    await expect.poll(() => story(page, id), { timeout: 15000 }).toMatchObject({ status: 'APPROVED' });
    await expect(pending).toHaveCount(0);
    await expect(page.getByText('الحالة: معتمد', { exact: true })).toBeVisible();
  } finally {
    await page.context().setOffline(false);
    await close();
  }
});

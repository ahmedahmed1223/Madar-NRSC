import { expect, test, type Page } from '@playwright/test';
import type { NewsItem } from '../../src/types';
import { openNav, signIn } from './helpers';

async function startStory(page: Page, title: string) {
  await openNav(page, 'الأخبار');
  await page.getByRole('button', { name: 'إنشاء خبر جديد', exact: true }).click();
  await page.locator('#news-headline-input').fill(title);
  await page.locator('#news-body-editor [contenteditable="true"]').fill('تناول التقرير آخر المستجدات وتضمّن رواية الشهود والبيانات الرسمية المتاحة للمراجعة.');
}

async function confirmedStory(page: Page, title: string, status: NewsItem['status']): Promise<NewsItem> {
  let item: NewsItem | undefined;
  await expect.poll(async () => {
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    item = collections.news.find((row: { d: NewsItem }) => row.d.title === title)?.d;
    return item?.status;
  }).toBe(status);
  return item!;
}

async function openTimeline(page: Page, story: NewsItem) {
  await openNav(page, 'الأخبار');
  await page.getByRole('searchbox', { name: 'البحث في الأخبار' }).fill(story.title);
  await page.locator(`[data-news-id="${story.id}"]`).getByRole('button', { name: story.title, exact: true }).click();
  await expect(page.getByRole('heading', { name: story.title, exact: true })).toBeVisible();
  return page.getByRole('region', { name: 'سجل سير الموافقات والاعتمادات' });
}

test('a saved draft, its submission, and a return note appear as separate events', async ({ browser }) => {
  const writer = await signIn(browser, 'journalist@akhbar.tv');
  const editor = await signIn(browser, 'editor@akhbar.tv');
  const title = 'تغطية ميدانية حُفظت مسودة ' + Date.now();
  const note = 'يرجى توثيق مصدر الرقم المذكور في النص.';
  try {
    await startStory(writer.page, title);
    await writer.page.getByRole('button', { name: 'حفظ كمسودة', exact: true }).click();
    const draft = await confirmedStory(writer.page, title, 'DRAFT');
    expect(draft.workflowLogs).toHaveLength(1);

    await writer.page.getByRole('button', { name: 'إرسال للمراجعة والتدقيق', exact: true }).click();
    const submit = writer.page.getByRole('dialog', { name: /نقل الخبر إلى/ });
    await submit.getByRole('button', { name: 'تأكيد ونقل الحالة' }).click();
    await confirmedStory(writer.page, title, 'UNDER_REVIEW');

    await editor.page.goto(`/news/${draft.id}`);
    await editor.page.getByRole('button', { name: 'إعادة مع سبب', exact: true }).click();
    const returned = editor.page.getByRole('dialog', { name: 'إعادة الخبر للكاتب' });
    await returned.getByLabel('سبب الإعادة (مطلوب)').fill(note);
    await returned.getByRole('button', { name: 'إعادة للكاتب', exact: true }).click();
    const stored = await confirmedStory(writer.page, title, 'NEEDS_REVISION');

    expect(stored.workflowLogs).toMatchObject([
      { action: 'CREATED', toStatus: 'DRAFT' },
      { fromStatus: 'DRAFT', toStatus: 'UNDER_REVIEW' },
      { fromStatus: 'UNDER_REVIEW', toStatus: 'NEEDS_REVISION', comment: note },
    ]);
    expect(stored.workflowLogs[0]).not.toHaveProperty('fromStatus');
    const timeline = await openTimeline(writer.page, stored);
    await expect(timeline.getByText('أُنشئ الخبر بحالة «مسودة»', { exact: true })).toBeVisible();
    await expect(timeline.getByText('من «مسودة» إلى «قيد المراجعة»', { exact: true })).toBeVisible();
    await expect(timeline.getByText(note, { exact: true })).toBeVisible();
  } finally {
    await Promise.all([writer.close(), editor.close()]);
  }
});

test('save and send records a single creation in review without a draft transition', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'journalist@akhbar.tv');
  const title = 'تغطية ميدانية أُرسلت مباشرة ' + Date.now();
  try {
    await startStory(page, title);
    await page.getByRole('button', { name: 'حفظ وإرسال للمراجعة', exact: true }).click();
    await expect(page).toHaveURL(/\/news$/);
    const story = await confirmedStory(page, title, 'UNDER_REVIEW');
    expect(story.workflowLogs).toMatchObject([{ action: 'CREATED', toStatus: 'UNDER_REVIEW' }]);
    expect(story.workflowLogs[0]).not.toHaveProperty('fromStatus');
    const timeline = await openTimeline(page, story);
    await expect(timeline.getByText('أُنشئ الخبر بحالة «قيد المراجعة»', { exact: true })).toBeVisible();
    await expect(timeline.getByText('من «قيد المراجعة» إلى «قيد المراجعة»', { exact: true })).toHaveCount(0);
  } finally {
    await close();
  }
});

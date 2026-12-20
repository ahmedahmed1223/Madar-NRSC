import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('selects evidence in an approved template without putting a reference URL in the prompter', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    const title = 'أثر افتتاح المركز البلدي';
    const link = 'https://example.org/correction';
    await page.goto('/news-preparation');
    await page.locator('[data-preparation-tool="ideas"]').click();
    const bank = page.getByRole('region', { name: 'بنك الأفكار' });
    await bank.getByRole('button', { name: 'قالب معرفي' }).click();
    const template = page.getByRole('dialog', { name: 'قالب معرفي' });
    await template.getByLabel('عنوان الفكرة').fill(title);
    await template.getByLabel('نوع القالب المعرفي').selectOption('claim');
    await template.getByLabel('الادعاء', { exact: true }).fill('العدد مئتا أسرة');
    await template.getByLabel('نتيجة التحقق').fill('العدد مئة أسرة');
    await template.getByLabel('الدليل 1').fill('تحديث رسمي');
    await template.getByLabel('اسم المرجع 1').fill('البلدية');
    await template.getByLabel('رابط المرجع 1').fill(link);
    await template.getByRole('button', { name: 'حفظ القالب' }).click();
    const card = bank.getByRole('article').filter({ hasText: title });
    await expect(card.getByRole('link', { name: 'البلدية' })).toHaveAttribute('href', link);
    await card.getByRole('button', { name: 'قبول', exact: true }).click();
    await expect(card.getByText('مقبولة', { exact: true })).toBeVisible();
    await page.goto('/bulletins/bul-demo-main');
    await page.getByRole('button', { name: 'قصة جديدة', exact: true }).click();
    await page.getByRole('menuitem', { name: /قراءة/ }).click();
    const story = page.getByTestId('story-editor');
    await story.locator('#story-slug').fill(title);
    await story.locator('#story-script').fill('نص محفوظ');
    await story.getByRole('button', { name: 'القوالب المعرفية' }).click();
    await story.getByRole('checkbox', { name: /تحديث رسمي/ }).uncheck();
    await story.getByRole('button', { name: /إدراج المحدد في نهاية النص/ }).click();
    await expect(story.locator('#story-script')).toHaveValue('نص محفوظ\n\nالادعاء: العدد مئتا أسرة — نتيجة التحقق: العدد مئة أسرة');
    await story.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(story).toBeHidden();
    await expect.poll(async () => {
      const { collections } = await (await page.request.get('/api/v1/data')).json();
      return collections.bulletinStories.find((row: { d: { slug: string } }) => row.d.slug === title)?.d.knowledgeRefs;
    }).toEqual([expect.objectContaining({ domain: 'news', id: expect.stringMatching(/^idea-/) })]);
  } finally { await close(); }
});

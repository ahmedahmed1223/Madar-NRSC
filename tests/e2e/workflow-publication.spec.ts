import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import type { CardStep } from '../../src/shared/productionCards';

test('publishes a workflow draft and restores an earlier version as a new release', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv');
  const name = `قالب النشرة للعمل المتوازي ${Date.now()}`;
  try {
    await page.goto('/cards');
    await page.getByText('القوالب', { exact: true }).first().click();
    const templates = page.getByRole('region', { name: 'قوالب سير العمل' });
    const row = templates.getByRole('listitem').filter({ has: page.getByRole('heading', { name, exact: true }) });
    await templates.getByRole('button', { name: 'قالب جديد' }).click();
    await page.locator('#tpl-name').fill(name);
    await page.getByRole('button', { name: 'إضافة مهمة' }).click();
    const diagram = page.getByRole('region', { name: 'مخطط سير العمل' });
    await expect(diagram.getByRole('button', { name: /^قدّم/ })).toHaveCount(2);
    await diagram.getByRole('button', { name: /^قدّم/ }).last().click();
    await page.getByRole('button', { name: 'حفظ المسودة', exact: true }).click();
    await expect(row.getByText('مسودة غير منشورة')).toBeVisible();
    await expect(row.getByRole('button', { name: 'إنشاء تكليف' })).toHaveCount(0);
    const publishAndCheck = async (version: number) => {
      await page.getByRole('button', { name: 'نشر إصدار القالب' }).click();
      if (version === 3) {
        const review = page.getByRole('alertdialog', { name: 'تأكيد التغييرات' });
        await expect(review).toContainText('حذف خطوة');
        await review.getByRole('button', { name: 'تأكيد التغييرات', exact: true }).click();
      }
      await expect(row.getByText(new RegExp('الإصدار المنشور ' + version))).toBeVisible();
      await expect(row.getByRole('button', { name: 'إنشاء تكليف' })).toBeVisible();
    };
    const persistedCard = async (title: string) => {
      const refreshed = await page.request.get('/api/v1/data');
      expect(refreshed.ok()).toBe(true);
      const { collections } = await refreshed.json();
      return collections.productionCards
        .find((entry: { d: { title: string } }) => entry.d.title === title);
    };
    const createFromPublished = async (version: number, stepCount: number) => {
      const title = name + ' · تكليف الإصدار ' + version;
      await row.getByRole('button', { name: 'إنشاء تكليف' }).click();
      await page.getByLabel('عنوان التكليف *', { exact: true }).fill(title);
      const preview = page.getByRole('region', { name: 'معاينة التكليف' });
      await expect(preview.getByRole('listitem')).toHaveCount(stepCount);
      await page.getByRole('button', { name: 'إنشاء التكليف', exact: true }).click();
      await expect.poll(async () => (await persistedCard(title))?.d.templateVersion).toBe(version);
      const card = await persistedCard(title);
      expect(card.d.steps).toHaveLength(stepCount);
      await page.goto('/cards');
      await page.getByText('القوالب', { exact: true }).first().click();
      await expect(row.getByText(new RegExp('الإصدار المنشور ' + version))).toBeVisible();
      return card;
    };
    await row.getByRole('button', { name: 'تعديل' }).click();
    await publishAndCheck(1);
    const first = await createFromPublished(1, 2);
    await row.getByRole('button', { name: 'تعديل' }).click();
    await page.getByRole('button', { name: 'إضافة مهمة' }).click();
    await publishAndCheck(2);
    const second = await createFromPublished(2, 3);
    expect(second.d.templateId).toBe(first.d.templateId);
    expect(await persistedCard(first.d.title)).toEqual(first);
    await row.getByRole('button', { name: 'تعديل' }).click();
    await page.getByRole('region', { name: 'سجل إصدارات القالب' }).getByRole('button').first().click();
    await page.getByRole('button', { name: 'تحميل الإصدار 1 إلى المسودة' }).click();
    await expect(diagram.getByRole('button', { name: /^قدّم/ })).toHaveCount(2);
    await publishAndCheck(3);
    const restored = await createFromPublished(3, 2);
    expect(restored.d.templateId).toBe(first.d.templateId);
    const ownWorkflow = (steps: CardStep[]) => steps.map(({ type, title, optional, dependencies }) => ({
      type, title, optional, dependencies: dependencies?.map(({ stepId, threshold }) => ({
        index: steps.findIndex(step => step.id === stepId), threshold,
      })),
    }));
    expect(ownWorkflow(restored.d.steps)).toEqual(ownWorkflow(first.d.steps));
    expect([first.id, second.id, restored.id]).toEqual([...new Set([first.id, second.id, restored.id])]);
    expect(await persistedCard(first.d.title)).toEqual(first);
    expect(await persistedCard(second.d.title)).toEqual(second);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('current editor opens a legacy no-flag update as an editable draft beside the unchanged v1', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    const id = 'legacy-visible-draft';
    const template = { id, name: 'اسم القالب المنشور أولًا', kind: 'NEWS', track: 'news', priority: 'NORMAL',
      steps: [{ id: 'edit', type: 'edit', title: 'خطوة النسخة الأصلية', complexity: 1, rule: { kind: 'ASK' } }] };
    const sync = async (name: string, baseV?: number) => {
      const response = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' },
        data: { ops: [{ c: 'workflowTemplates', op: 'upsert', id, baseV, d: { ...template, name } }] } });
      const { results } = await response.json();
      expect(results[0].ok, results[0].message).toBe(true);
      return results[0].row.v;
    };
    const v1 = await sync(template.name);
    const draftName = 'مسودة تعديل من عميل قديم';
    await sync(draftName, v1);
    await page.goto('/cards');
    await page.getByRole('tab', { name: /القوالب/ }).click();
    const templates = page.getByRole('region', { name: 'قوالب سير العمل' });
    const row = templates.getByRole('listitem').filter({ has: page.getByRole('heading', { name: draftName }) });
    await expect(row.getByText('الإصدار المنشور 1', { exact: false })).toBeVisible();
    await expect(row.getByRole('button', { name: 'إنشاء تكليف', exact: true })).toBeVisible();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await row.getByRole('button', { name: 'تعديل', exact: true }).click();
      await expect(page.locator('#tpl-name')).toHaveValue(draftName);
      await expect(page.getByRole('button', { name: 'حفظ المسودة', exact: true })).toBeEnabled();
      const versions = page.getByRole('region', { name: 'سجل إصدارات القالب' });
      await versions.getByRole('button').first().click();
      await expect(versions).toContainText(template.name);
      await page.getByRole('button', { name: 'إلغاء', exact: true }).click();
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
});

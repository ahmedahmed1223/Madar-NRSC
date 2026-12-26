import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('the designer saves reusable motion, grouped chart layers and field rules in a private template', async ({ browser }) => {
  const owner = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { collections } = await (await owner.page.request.get('/api/v1/data')).json();
    const editor = collections.users.find((row: { id: string }) => row.id === 'usr-2');
    const update = await owner.page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: {
      ops: [{ c: 'users', id: editor.id, op: 'upsert', baseV: editor.v, d: {
        ...editor.d, stationId: 'gaza', departmentId: 'newsroom', customPermissions: ['media.view', 'media.graphics_design'],
      } }],
    } });
    expect((await update.json()).results).toMatchObject([{ ok: true }]);
  } finally { await owner.close(); }
  const { page, close, errors } = await signIn(browser, 'editor@akhbar.tv', {
    serviceWorkers: 'block', viewport: { width: 1366, height: 768 },
  });
  try {
    await page.goto('/media/graphics-studio');
    const stack = page.getByRole('region', { name: 'طبقات التصميم' });
    const properties = page.getByRole('region', { name: 'خصائص الطبقة' });
    await page.getByLabel('اسم القالب', { exact: true }).fill('بطاقة مؤشرات');
    await properties.getByText('قيود الحقل وربطه').click();
    await properties.getByLabel('أقصى عدد أحرف').fill('42');
    await properties.getByLabel('حقل مطلوب', { exact: true }).uncheck();
    await properties.getByLabel('النص البديل عند غياب القيمة').fill('ضيف النشرة');
    await stack.getByText('هوية وحركة التحديد').click();
    await stack.getByLabel('نمط الحركة').selectOption({ label: 'عنوان متحرّك' });
    await properties.getByRole('button', { name: 'الحركة', exact: true }).click();
    await expect(properties.getByLabel('حركة الخروج')).toHaveValue('slideUp');
    await properties.getByRole('button', { name: /إضافة نقطة حركة/ }).click();
    await properties.getByLabel('أفقي', { exact: true }).fill('180');
    await stack.getByText('مخطط أو عدّاد').click();
    await stack.getByLabel('اسم وقيمة لكل سطر').fill('شمال، ١٥٠\nجنوب، ٧٥');
    await stack.getByRole('button', { name: 'إضافة كطبقات قابلة للتحرير' }).click();
    await expect(page.getByRole('region', { name: 'الخط الزمني' }).getByRole('listitem')).toHaveCount(6);
    await stack.getByRole('button', { name: 'إلغاء التحديد', exact: false }).click();
    await stack.getByRole('button', { name: 'قفل الطبقة 1', exact: true }).click();
    await page.getByRole('button', { name: 'حفظ المسودة', exact: true }).click();
    await expect(page.getByText('حُفظت المسودة في مدار.')).toBeVisible();
    const root = '/api/v1/graphics-studio/drafts';
    const { items } = await (await page.request.get(root)).json();
    const saved = await (await page.request.get(root + '/' + encodeURIComponent(items[0].id))).json();
    const { layers } = JSON.parse(saved.source);
    expect(layers[0].locked).toBe(true);
    expect(layers[1]).toMatchObject({ exit: 'slideUp', fieldRequired: false, fieldMax: 42, value: 'ضيف النشرة',
      fieldLabel: 'اسم الضيف', frames: [{ at: 1, x: 180 }] });
    expect(layers[2].group).toBeTruthy();
    expect(layers.slice(2).every((layer: {group: string}) => layer.group === layers[2].group)).toBe(true);
    await page.reload();
    await page.getByRole('button', { name: 'بطاقة مؤشرات · مراجعة 1', exact: true }).click();
    await expect(stack.getByRole('button', { name: 'قفل الطبقة 1', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'إرسال المراجعة المحفوظة للتصديق' }).click();
    await expect(page.getByText(/نجح التصديق/)).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
});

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
    await properties.getByLabel('دوران النقطة °').fill('90');
    await properties.getByLabel('حجم ٪', { exact: true }).fill('140');
    const timeline = page.getByRole('region', { name: 'الخط الزمني' });
    await timeline.getByLabel('معدل إطارات المعاينة').selectOption('25');
    await timeline.getByRole('button', { name: 'الإطار التالي' }).click();
    await expect(timeline.getByLabel('موضع التشغيل')).toHaveValue('40');
    await timeline.getByRole('button', { name: 'الإطار السابق' }).click();
    await expect(timeline.getByLabel('موضع التشغيل')).toHaveValue('0');
    await page.getByRole('button', { name: 'محاكاة الحركة' }).click();
    await stack.getByText('المساطر وأدلّة المحاذاة').click();
    await stack.getByRole('button', { name: 'المساطر', exact: true }).click();
    await stack.getByRole('button', { name: 'الالتقاط الذكي' }).click();
    await stack.getByLabel('دليل رأسي').fill('48');
    await stack.getByText(/مكتبة حركاتي/).click();
    await stack.getByLabel('اسم الحركة').fill('ظهور المؤشر');
    await stack.getByRole('button', { name: 'حفظ حركة الطبقة' }).click();
    await expect(stack.getByRole('button', { name: 'تطبيق ظهور المؤشر' })).toBeEnabled();
    await stack.getByText('نسخ ولصق بين التصاميم').click();
    await stack.getByRole('button', { name: 'نسخ الحركة' }).click();
    await stack.getByRole('button', { name: 'مستطيل', exact: true }).click();
    await stack.getByRole('button', { name: 'لصق الحركة' }).click();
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
    expect(layers[0]).toMatchObject({ exit: 'slideUp', frames: [{ at: 1, x: 144, rotation: 90, scale: 140 }] });
    expect(layers[1]).toMatchObject({ exit: 'slideUp', fieldRequired: false, fieldMax: 42, value: 'ضيف النشرة',
      fieldLabel: 'اسم الضيف', frames: [{ at: 1, x: 180 }] });
    expect(layers[2].group).toBeTruthy();
    expect(layers.slice(2).every((layer: {group: string}) => layer.group === layers[2].group)).toBe(true);
    await page.reload();
    await page.getByRole('button', { name: 'بطاقة مؤشرات · مراجعة 1', exact: true }).click();
    await expect(stack.getByRole('button', { name: 'قفل الطبقة 1', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'إرسال المراجعة المحفوظة للتصديق' }).click();
    await expect(page.getByText(/نجح التصديق/)).toBeVisible();
    await stack.getByRole('button', { name: 'ضيف النشرة', exact: true }).click();
    await stack.getByText('نسخ ولصق بين التصاميم').click();
    await stack.getByRole('button', { name: 'نسخ الطبقات' }).click();
    await page.getByRole('button', { name: 'مسودة جرافيك جديدة', exact: true }).click();
    await stack.getByText('نسخ ولصق بين التصاميم').click();
    await stack.getByRole('button', { name: 'لصق الطبقات' }).click();
    await expect(timeline.getByRole('listitem')).toHaveCount(3);
    await stack.getByText('أشكال وصور ورمز QR').click();
    await stack.getByRole('combobox', { name: 'نوع الرسم', exact: true }).selectOption('qr');
    await stack.getByLabel('رابط رمز QR').fill('https://example.test/news');
    await stack.getByRole('button', { name: 'إدراج كطبقة صورة' }).click();
    await expect(timeline.getByRole('listitem')).toHaveCount(4);
    await stack.getByRole('combobox', { name: 'نوع الرسم', exact: true }).selectOption('circle');
    await stack.getByRole('button', { name: 'إدراج كطبقة صورة' }).click();
    await expect(timeline.getByRole('listitem')).toHaveCount(5);
    await stack.getByRole('combobox', { name: 'نوع الرسم', exact: true }).selectOption('path');
    const sketch = stack.getByLabel('مساحة رسم المسار');
    await sketch.click({ position: { x: 12, y: 12 } });
    await sketch.click({ position: { x: 72, y: 50 } });
    await stack.getByRole('button', { name: 'إدراج كطبقة صورة' }).click();
    await expect(timeline.getByRole('listitem')).toHaveCount(6);
    await stack.getByRole('button', { name: 'إضافة نص', exact: true }).click();
    await properties.getByLabel('نمط النص').selectOption('clockUtc');
    await expect(page.getByRole('button', { name: 'تحديد الطبقة 7', exact: true })).toHaveText(/\d\d:\d\d:\d\d/);
    await properties.getByRole('button', { name: 'التصميم', exact: true }).click();
    await properties.getByLabel('تصغير الخط تلقائيًا ليلائم المساحة').check();
    await stack.getByText('مخطط أو عدّاد أو جدول', { exact: true }).click();
    await stack.getByLabel('نوع عنصر البيانات').selectOption('table');
    await stack.getByLabel('صفوف الجدول').fill('المنطقة\tالنتيجة\nالشمال\t٤٢');
    await stack.getByRole('button', { name: 'إضافة كطبقات قابلة للتحرير' }).click();
    await expect(timeline.getByRole('listitem')).toHaveCount(13);
    await stack.getByLabel('ملف لقطة فيديو').setInputFiles('tests/fixtures/archive-timing.webm');
    await expect(timeline.getByRole('listitem')).toHaveCount(14);
    await expect(page.getByRole('img', { name: 'لقطة متكررة' }).first()).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
});

import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('adds a bulletin type in settings and keeps an existing bulletin connected when the type is renamed', async ({ browser }) => {
  const session = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const { page } = session;
  try {
    await page.goto('/settings/bulletins');
    const types = page.getByRole('region', { name: 'أنواع النشرات', exact: true });
    await types.getByRole('textbox', { name: 'اسم نوع النشرة' }).fill('نشرة محلية صباحية');
    await types.getByRole('button', { name: 'إضافة نوع' }).click();
    await expect(types.getByRole('status')).toContainText('أُضيف نوع النشرة');
    const graphics = page.getByRole('region', { name: 'الشارات والجرافيك', exact: true });
    await graphics.getByRole('textbox', { name: 'اسم الشارة' }).fill('موقع الحدث');
    await graphics.getByRole('combobox', { name: 'نوع الشارة الأساسي' }).selectOption('TITLE');
    await graphics.getByRole('button', { name: 'إضافة شارة', exact: true }).click();
    await expect(graphics.getByRole('status')).toContainText('أُضيفت الشارة');
    const stories = page.getByRole('region', { name: 'أنواع القصص والفقرات' });
    await stories.getByRole('button', { name: 'تعديل قراءة', exact: true }).click();
    await page.getByRole('textbox', { name: 'الاسم الظاهر' }).fill('قراءة المذيع');
    await page.getByRole('dialog').getByRole('button', { name: 'حفظ الاسم' }).click();
    await expect(stories.getByRole('button', { name: 'تعديل قراءة المذيع', exact: true })).toBeVisible();

    await stories.getByRole('textbox', { name: 'اسم نوع القصة' }).fill('متابعة ميدانية');
    await stories.getByLabel('الاختصار التحريري', { exact: false }).fill('SP');
    await stories.getByRole('combobox', { name: 'الأساس التشغيلي' }).selectOption('PKG');
    await stories.getByRole('button', { name: 'إضافة نوع قصة' }).click();
    await expect(stories.getByRole('status')).toContainText('أُضيف نوع القصة');
    await stories.getByRole('button', { name: 'تعديل متابعة ميدانية', exact: true }).click();
    const term = page.getByRole('dialog', { name: 'تعديل مصطلح القصة' });
    await term.getByLabel('الاختصار التحريري', { exact: false }).fill('SP-1');
    await term.getByRole('textbox', { name: 'الاسم الظاهر' }).fill('تقرير متابعة ميدانية');
    await term.getByRole('button', { name: 'حفظ الاسم' }).click();
    await expect(stories.getByText('SP-1', { exact: true })).toBeVisible();
    await stories.getByRole('button', { name: 'حقول تقرير متابعة ميدانية', exact: true }).click();
    const fields = page.getByRole('dialog', { name: 'حقول تقرير متابعة ميدانية' });
    await fields.getByRole('button', { name: 'إضافة حقل' }).click();
    await fields.getByLabel('اسم الحقل').fill('مكان التصوير');
    await fields.getByLabel('مطلوب عند الإرسال للمراجعة').check();
    await fields.getByRole('button', { name: 'إضافة حقل' }).click();
    await fields.getByLabel('اسم الحقل').last().fill('المراسل الميداني');
    const moveUp = fields.getByRole('button', { name: 'تحريك المراسل الميداني لأعلى' });
    await moveUp.press('Enter');
    await expect(moveUp).toBeFocused();
    await expect(moveUp).toBeDisabled();
    await expect(fields.getByLabel('اسم الحقل').first()).toHaveValue('المراسل الميداني');
    await fields.getByRole('button', { name: 'حفظ الحقول' }).click();
    await expect(fields).toBeHidden();
    await stories.getByRole('button', { name: 'حقول تقرير متابعة ميدانية', exact: true }).click();
    await fields.getByLabel('اسم الحقل').first().fill('اسم في المسودة فقط');
    await fields.getByRole('button', { name: 'حفظ الحقول' }).click();
    const review = page.getByRole('alertdialog', { name: 'تأكيد التغييرات' });
    await expect(review).toContainText('اسم في المسودة فقط');
    await review.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await fields.getByRole('button', { name: 'إلغاء التعديلات' }).click();
    await page.getByRole('alertdialog', { name: 'تغييرات غير محفوظة' }).getByRole('button', { name: 'تجاهل التغييرات' }).click();
    await expect(fields).toBeHidden();

    await page.goto('/bulletins');
    const day = page.getByRole('tab', { name: 'نشرات اليوم' });
    const work = page.getByRole('tab', { name: 'مساحة العمل' });
    const formats = page.getByRole('tab', { name: 'القوالب والجدولة' });
    for (const tab of [day, work, formats]) await expect(tab).toBeVisible();
    await day.focus();
    await day.press('ArrowLeft');
    await expect(work).toBeFocused();
    await expect(work).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('searchbox', { name: 'بحث في مساحة عمل النشرات' })).toBeVisible();
    await formats.click();
    await page.getByRole('button', { name: 'قالب جديد' }).click();
    const template = page.locator('#form-page-root');
    await expect(template.getByRole('combobox', { name: 'النوع', exact: true })).toContainText('نشرة محلية صباحية');
    await page.keyboard.press('Escape');

    await day.click();
    await page.getByRole('button', { name: 'نشرة جديدة', exact: true }).click();
    const form = page.locator('#form-page-root');
    await form.getByRole('radio', { name: /نشرة فارغة/ }).click();
    await form.getByLabel('عنوان النشرة', { exact: true }).fill('اختبار نوع النشرة المحفوظ');
    const kind = form.getByRole('combobox', { name: 'النوع', exact: true });
    await kind.selectOption({ label: 'نشرة محلية صباحية' });
    const kindId = await kind.inputValue();
    await form.getByRole('button', { name: 'إنشاء وفتح الرانداون' }).click();
    await expect(page.getByTestId('bulletin-rundown')).toBeVisible();
    const url = page.url();
    await expect(page.getByText('نشرة محلية صباحية', { exact: true })).toBeVisible();
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    expect(collections.bulletins.find((row: { d: { title: string } }) => row.d.title === 'اختبار نوع النشرة المحفوظ').d.kind).toBe(kindId);
    await page.getByRole('button', { name: 'قصة جديدة', exact: true }).click();
    await expect(page.getByRole('menuitem', { name: /قراءة المذيع/ })).toBeVisible();

    await page.getByRole('menuitem', { name: /SP-1.*تقرير متابعة ميدانية/ }).click();
    const editor = page.getByTestId('story-editor');
    await expect(editor.getByRole('combobox', { name: 'نوع القصة' })).toHaveValue(/^bsk-/);
    await expect(editor.getByText('SP-1', { exact: true })).toBeVisible();
    await expect(editor.getByText('تقرير متابعة ميدانية', { exact: true })).toBeVisible();
    await editor.locator('#story-slug').fill('متابعة من الميدان');
    const selectedType = await editor.getByLabel('نوع القصة', { exact: true }).inputValue();
    const filmingPlace = editor.getByRole('textbox', { name: 'مكان التصوير (مطلوب للمراجعة)', exact: true });
    await expect(editor.getByRole('group', { name: 'حقول تقرير متابعة ميدانية' }).getByRole('textbox').first()).toHaveAccessibleName('المراسل الميداني');
    await filmingPlace.fill('محطة الشمال');
    await editor.getByLabel('نوع القصة', { exact: true }).selectOption('READER');
    await expect(filmingPlace).toHaveCount(0);
    await editor.getByLabel('نوع القصة', { exact: true }).selectOption(selectedType);
    await expect(filmingPlace).toHaveValue('محطة الشمال');
    await editor.getByRole('button', { name: 'شارة', exact: true }).click();
    const graphicType = editor.getByRole('combobox', { name: 'نوع الشارة 1' });
    await editor.getByRole('searchbox', { name: 'بحث: نوع الشارة 1' }).fill('الحدث');
    await expect(graphicType.getByRole('option', { name: 'خريطة' })).toHaveCount(0);
    await graphicType.selectOption({ label: 'موقع الحدث' });
    const graphicKindId = await graphicType.inputValue();
    expect(graphicKindId).toMatch(/^bgk-/);
    await editor.getByRole('textbox', { name: 'نص الشارة 1' }).fill('محطة الشمال');
    await filmingPlace.press('Control+s');
    await expect(editor).not.toBeVisible();
    const tableStory = page.getByRole('row').filter({ hasText: 'متابعة من الميدان' });
    await expect(tableStory.getByText('تقرير متابعة ميدانية', { exact: true }).filter({ visible: true })).toBeVisible();
    await expect.poll(async () => {
      const data = await (await page.request.get('/api/v1/data')).json();
      const saved = data.collections.bulletinStories.find((row: { d: { slug: string } }) => row.d.slug === 'متابعة من الميدان')?.d;
      return saved && { type: saved.type, variant: saved.storyKindId, values: Object.values(saved.customFieldValues?.[selectedType] || {}), graphics: saved.graphics };
    }).toEqual({ type: 'PKG', variant: selectedType, values: ['محطة الشمال'], graphics: [{ kind: 'TITLE', graphicKindId, lines: ['محطة الشمال'] }] });

    await page.goto('/settings/bulletins');
    await types.getByRole('button', { name: 'تعديل نشرة محلية صباحية', exact: true }).click();
    await page.getByRole('textbox', { name: 'الاسم الظاهر' }).fill('النشرة المحلية');
    await page.getByRole('dialog').getByRole('button', { name: 'حفظ الاسم' }).click();
    await expect(types.getByRole('status')).toContainText('حُفظ الاسم المحدّث');
    await graphics.getByRole('button', { name: 'أرشفة موقع الحدث' }).click();
    await expect(graphics.getByRole('status')).toContainText('أُرشفت الشارة');
    await expect(graphics.getByRole('button', { name: 'استعادة موقع الحدث' })).toBeVisible();
    await page.goto(url);
    await expect(page.getByText('النشرة المحلية', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await session.close();
  }
});

test('creates a program with a custom editorial type, monthly cadence and exclusive status', async ({ browser }) => {
  const session = await signIn(browser, 'admin@akhbar.tv');
  const { page } = session;
  try {
    await page.goto('/settings/programme-types');
    const name = page.getByRole('textbox', { name: 'اسم نوع جديد' });
    await expect(name).toBeVisible();
    await name.fill('حواري ميداني');
    await page.getByRole('button', { name: 'إضافة نوع', exact: true }).click();
    await expect(name).toHaveValue('');
    await openNav(page, 'البرامج');
    await page.getByRole('button', { name: 'إضافة برنامج جديد' }).click();
    const form = page.locator('#form-page-root');
    await form.locator('#program-name-input').fill('المشهد الميداني');
    const type = form.getByRole('combobox', { name: 'نوع وتصنيف البرنامج' });
    await type.selectOption({ label: 'حواري ميداني' });
    const typeId = await type.inputValue();
    await form.getByRole('combobox', { name: 'دورية العرض' }).selectOption('MONTHLY');
    await form.getByRole('checkbox', { name: 'برنامج حصري' }).check();
    await form.getByRole('button', { name: 'إنشاء البرنامج' }).click();
    await expect(form).not.toBeVisible();
    await expect.poll(async () => {
      const data = await (await page.request.get('/api/v1/data')).json();
      return data.collections.programs.find((row: { d: { name: string } }) => row.d.name === 'المشهد الميداني')?.d;
    }).toMatchObject({ typeId, broadcastCadence: 'MONTHLY', isExclusive: true });
  } finally {
    await session.close();
  }
});

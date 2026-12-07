import { expect, test } from '@playwright/test';
import JSZip from 'jszip';
import { openNav, signIn } from './helpers';

test('selects an Excel sheet, previews the column mapping and opens the imported rundown', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv');
  const worker = process.env.E2E_BULLETIN_SAMPLE_FILE ? undefined : await signIn(browser, 'journalist@akhbar.tv');
  try {
    const user = worker ? (await (await worker.page.request.get('/api/v1/auth/me')).json()).user : undefined;
    const escapeXml = (name: string) => name.replace(/[&<>]/g, char => char === '&' ? '&amp;' : char === '<' ? '&lt;' : '&gt;');
    const contributorCells = user
      ? `<c r="C5" t="inlineStr"><is><t>${escapeXml(user.fullName)}</t></is></c><c r="D5" t="inlineStr"><is><t>اسم بلا حساب في مدار</t></is></c>`
      : '';
    const container = new JSZip();
    container.file('xl/workbook.xml', '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="الظهيرة" r:id="rId1"/></sheets></workbook>');
    container.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>');
    container.file('xl/styles.xml', '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="21"/></cellXfs></styleSheet>');
    container.file('xl/worksheets/sheet1.xml', `<worksheet><sheetData><row r="5"><c r="A5" t="inlineStr"><is><t>مادة الاختبار</t></is></c><c r="B5" t="inlineStr"><is><t>OOV</t></is></c>${contributorCells}<c r="J5" t="inlineStr"><is><t>النص التجريبي المستورد من ملف إعداد النشرة.</t></is></c><c r="L5" s="1"><v>0.000868055555555556</v></c></row></sheetData></worksheet>`);
    const file = process.env.E2E_BULLETIN_SAMPLE_FILE || {
      name: 'midday.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: await container.generateAsync({ type: 'nodebuffer' }),
    };
    const page = account.page;
    await page.goto('/bulletins');
    await page.getByRole('button', { name: 'استيراد من Excel', exact: true }).click();
    await page.getByLabel('عنوان النشرة', { exact: true }).fill('نشرة Excel للاختبار');
    const importDay = '2025-10-01';
    await page.getByLabel('اليوم', { exact: true }).fill(importDay);
    const picker = page.getByRole('button', { name: 'اختيار ملف Excel' });
    await expect(picker).toBeVisible();
    const [fileChooser] = await Promise.all([page.waitForEvent('filechooser'), picker.click()]);
    await fileChooser.setFiles(file);
    await expect(page.getByRole('button', { name: 'تغيير ملف Excel' })).toBeVisible();
    await expect(page.getByLabel('ورقة العمل')).toContainText('الظهيرة');
    await page.getByRole('button', { name: 'معاينة بيانات الملف' }).click();
    const workbook = page.getByRole('dialog', { name: 'معاينة ورقة العمل' });
    await expect(workbook.getByRole('table')).toBeVisible();
    await workbook.getByRole('button', { name: 'إغلاق' }).click();
    await page.getByRole('button', { name: 'التالي', exact: true }).click();
    await expect(page.getByLabel('أول صف بيانات')).toHaveValue('5');
    if (!process.env.E2E_BULLETIN_SAMPLE_FILE) {
      await page.getByRole('combobox', { name: 'مدة الفقرة أو المقطع (اختياري)' }).selectOption('L');
    }
    await page.getByRole('button', { name: 'التالي', exact: true }).click();
    await expect(page.getByText(/الصف 5 ·/)).toBeVisible();
    const includeVideo = page.getByRole('checkbox', { name: 'احتساب مدد الفيديو الموجودة في الملف' });
    await expect(includeVideo).not.toBeChecked();
    if (!process.env.E2E_BULLETIN_SAMPLE_FILE) {
      await expect(page.getByText('مدة الفيديو غير محتسبة')).toBeVisible();
      await includeVideo.check();
      await expect(page.getByText('المدة من الملف · 75 ث')).toBeVisible();
    }
    const broadcastStatus = page.getByRole('combobox', { name: /حالة النشرة عند الحفظ/ });
    await expect(broadcastStatus).toHaveValue('DONE');
    await broadcastStatus.selectOption('PLANNING');
    await expect(broadcastStatus).toHaveValue('PLANNING');
    await broadcastStatus.selectOption('DONE');
    await expect(page.getByLabel('طريقة توثيق التكليفات')).toHaveValue('AUTO');
    if (worker) {
      await expect(page.getByText(/1 إسناد مطابق.*1 اسمًا بلا حساب مختار/)).toBeVisible();
      await expect(page.getByText(`سيُسجَّل 1 إنجاز في «سجل العمل» بتاريخ ${importDay}.`)).toBeVisible();
    }
    await page.getByRole('button', { name: 'حفظ النشرة والتكليفات', exact: true }).click();
    await expect(page).toHaveURL(/\/bulletins\/bul-/);
    await expect(page.getByRole('heading', { name: 'نشرة Excel للاختبار' })).toBeVisible();
    await expect(page.getByText('أُذيعت', { exact: true })).toBeVisible();
    if (worker) {
      await expect(page.getByText(/وسُجّل 1 إنجاز في سجل العمل/)).toBeVisible();
      const log = await worker.page.request.get('/api/v1/work-log/rows', { params: { view: 'personal', from: importDay, to: importDay } });
      expect(log.ok()).toBe(true);
      const { items } = await log.json();
      expect(items.filter((item: { title: string }) => item.title.includes('مادة الاختبار'))).toMatchObject([
        { title: 'تحرير · مادة الاختبار', workDate: importDay, employeeId: user.id,
          completion: { source: { kind: 'task', id: expect.stringMatching(/^tsk-/) } } },
      ]);
    }
    await page.goto('/bulletins');
    await page.getByLabel('التاريخ', { exact: true }).fill(importDay);
    const bulletinCard = (name: string) => page.getByRole('article').filter({ has: page.getByRole('heading', { name }) });
    const original = bulletinCard('نشرة Excel للاختبار');
    await original.getByRole('button', { name: 'تعديل النشرة', exact: true }).click();
    const edit = page.getByRole('region', { name: 'بيانات النشرة' });
    const title = edit.getByLabel('العنوان', { exact: true });
    await expect(title).toHaveValue('نشرة Excel للاختبار');
    await title.fill('نشرة Excel بعد التعديل');
    await edit.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(edit).toBeHidden();
    await page.goto('/bulletins');
    await page.getByLabel('التاريخ', { exact: true }).fill(importDay);
    const card = bulletinCard('نشرة Excel بعد التعديل');
    await card.getByRole('button', { name: 'نقل إلى السلة', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'تأكيد', exact: true }).click();
    await expect(card).toHaveCount(0);
  } finally {
    await Promise.all([account.close(), worker?.close()]);
  }
});


test('a built-in journalist role can gain and lose the Excel import action', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const journalist = await signIn(browser, 'journalist@akhbar.tv');
  const permissionCode = 'bulletins.import_excel';
  const permissionsUrl = '/api/v1/admin/permissions';
  let originalPermissions: string[] | undefined;
  try {
    const importButton = journalist.page.getByRole('button', { name: 'استيراد من Excel', exact: true });
    await journalist.page.goto('/bulletins');
    await expect(journalist.page.getByTestId('bulletins-view')).toBeVisible();
    await expect(importButton).toHaveCount(0);

    await openNav(admin.page, 'المستخدمون والصلاحيات');
    await admin.page.getByRole('tab', { name: 'مساحة الصلاحيات', exact: true }).click();
    const roleTarget = admin.page.locator('#permission-target');
    await roleTarget.selectOption('role-journalist');
    await expect(roleTarget.locator('option:checked')).toContainText('نظامي');
    const snapshot = (await (await admin.page.request.get(permissionsUrl)).json()).data;
    originalPermissions = snapshot.roles.find((role: { id: string }) => role.id === 'role-journalist').permissions;
    await admin.page.getByRole('searchbox', { name: 'بحث في الصلاحيات' }).fill('اكسل');
    await admin.page.getByRole('button', { name: /استيراد إعداد نشرة من Excel/ }).click();
    const save = async () => {
      await admin.page.getByRole('button', { name: 'مراجعة ثم حفظ', exact: true }).click();
      await expect(admin.page.getByRole('region', { name: 'مراجعة التغييرات قبل الحفظ' }).getByText(permissionCode, { exact: true }).first()).toBeVisible();
      await admin.page.getByRole('button', { name: 'تأكيد الحفظ', exact: true }).click();
      await expect(admin.page.getByRole('status').filter({ hasText: 'تم حفظ الصلاحيات بنجاح' })).toBeVisible();
    };

    await admin.page.getByRole('button', { name: 'نعم، يمنح', exact: true }).click();
    await save();
    await journalist.page.reload();
    await expect(importButton).toBeVisible();
    await expect(journalist.page.getByRole('button', { name: 'نشرة جديدة', exact: true })).toHaveCount(0);
    const optionsLoaded = journalist.page.waitForResponse(response => response.url().endsWith('/bulletin-import/options'));
    await importButton.click();
    expect((await optionsLoaded).ok()).toBe(true);
    await expect(journalist.page.getByRole('button', { name: 'اختيار ملف Excel', exact: true })).toBeVisible();

    await admin.page.getByRole('button', { name: 'استعادة صلاحيات الدور الافتراضية', exact: true }).click();
    const beforeSave = await journalist.page.request.get('/api/v1/bulletin-import/options');
    expect(beforeSave.ok()).toBe(true);
    await save();
    await journalist.page.reload();
    await expect(journalist.page.getByTestId('bulletins-view')).toBeVisible();
    await expect(importButton).toHaveCount(0);
    expect((await journalist.page.request.get('/api/v1/bulletin-import/options')).status()).toBe(403);
  } finally {
    if (originalPermissions) {
      const current = (await (await admin.page.request.get(permissionsUrl)).json()).data;
      await admin.page.request.put(permissionsUrl, {
        headers: { 'X-NRCS-Client': 'web' },
        data: { version: current.version, kind: 'role', id: 'role-journalist', permissions: originalPermissions },
      });
    }
    await Promise.all([admin.close(), journalist.close()]);
  }
});

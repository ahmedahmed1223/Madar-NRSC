import { expect, test } from '@playwright/test';
import JSZip from 'jszip';
import { randomUUID } from 'node:crypto';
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
      await expect(page.getByText(/ستُستبعد 01:15/)).toBeVisible();
      await expect(page.getByText(/المدة التقديرية 00:04/)).toBeVisible();
      await includeVideo.check();
      await expect(page.getByText('المدة من الملف · 75 ث')).toBeVisible();
      // The four-second OOV read runs over the 75-second picture.
      await expect(page.getByText(/المدة التقديرية 01:15/)).toBeVisible();
      await expect(page.getByText(/ستُستبعد/)).toHaveCount(0);
    }
    const broadcastStatus = page.getByRole('combobox', { name: /حالة النشرة عند الحفظ/ });
    await expect(broadcastStatus).toHaveValue('DONE');
    await broadcastStatus.selectOption('PLANNING');
    await expect(broadcastStatus).toHaveValue('PLANNING');
    await expect(page.getByRole('button', { name: 'حفظ النشرة فقط', exact: true })).toBeVisible();
    await expect(page.getByText(/قيد الإعداد · .* فقرة · 0 تكليف/)).toBeVisible();
    await broadcastStatus.selectOption('DONE');
    await expect(page.getByLabel('طريقة توثيق التكليفات')).toHaveValue('AUTO');
    if (worker) {
      await expect(page.getByText(/1 إسناد مطابق.*1 اسمًا بلا حساب مختار/)).toBeVisible();
      await expect(page.getByText(`سيُسجَّل 1 إنجاز في «سجل العمل» بتاريخ ${importDay}.`)).toBeVisible();
    }
    await page.getByRole('button', { name: worker ? 'حفظ النشرة والتكليفات' : /^حفظ النشرة (والتكليفات|فقط)$/, exact: true }).click();
    await expect(page).toHaveURL(/\/bulletins\/bul-/);
    await expect(page.getByRole('heading', { name: 'نشرة Excel للاختبار' })).toBeVisible();
    await expect(page.getByText('أُذيعت', { exact: true })).toBeVisible();
    if (worker) {
      await expect(page.getByText(/وسُجّل 1 إنجاز في سجل العمل/)).toBeVisible();
      await expect(page.getByLabel('توقيت النشرة', { exact: true })).toContainText(/المجموع\s*01:15/);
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

test('a new planned import counts only selected rows and saves stories without task recipients or credits', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv');
  const { page } = account;
  try {
    const user = (await (await page.request.get('/api/v1/auth/me')).json()).user;
    const sheet = new JSZip();
    sheet.file('xl/workbook.xml', '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="النشرة" r:id="rId1"/></sheets></workbook>');
    sheet.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>');
    sheet.file('xl/worksheets/sheet1.xml', `<worksheet><sheetData>
      <row r="5"><c r="A5" t="inlineStr"><is><t>مادة أولى</t></is></c><c r="B5" t="inlineStr"><is><t>PKG</t></is></c>
        <c r="C5" t="inlineStr"><is><t>${user.fullName.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</t></is></c><c r="L5"><v>90</v></c></row>
      <row r="6"><c r="A6" t="inlineStr"><is><t>مادة ثانية</t></is></c><c r="B6" t="inlineStr"><is><t>VO</t></is></c></row>
      </sheetData></worksheet>`);
    await page.goto('/bulletins');
    await page.getByRole('button', { name: 'استيراد من Excel', exact: true }).click();
    await page.getByLabel('عنوان النشرة', { exact: true }).fill('بروفة استيراد الفقرات فقط');
    await page.getByLabel('ملف إعداد النشرة').setInputFiles({
      name: 'planning.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: await sheet.generateAsync({ type: 'nodebuffer' }),
    });
    const state = page.getByLabel('حالة النشرة عند الحفظ');
    await expect(state).toHaveValue('DONE');
    await state.selectOption('PLANNING');
    const next = page.getByRole('button', { name: 'التالي', exact: true });
    await next.click();
    await page.getByLabel('مدة الفقرة أو المقطع (اختياري)').selectOption('L');
    await next.click();
    await expect(state).toHaveValue('PLANNING');
    await expect(page.getByText(/1 من فقرات الفيديو بلا مدة صالحة/)).toBeVisible();
    await page.getByRole('checkbox', { name: 'الصف 6 · مادة ثانية' }).uncheck();
    await expect(page.getByText(/بلا مدة صالحة/)).toHaveCount(0);
    await page.getByLabel('احتساب مدد الفيديو الموجودة في الملف').check();
    await expect(page.getByText(/المدة التقديرية 01:30/)).toBeVisible();
    const mode = page.getByLabel('طريقة توثيق التكليفات');
    await mode.selectOption('TODO');
    await expect(page.getByText(/قيد الإعداد · 1 فقرة · 1 تكليف/)).toBeVisible();
    await mode.selectOption('none');
    await expect(page.getByText(/قيد الإعداد · 1 فقرة · 0 تكليف/)).toBeVisible();
    const saved = page.waitForResponse(response => response.url().endsWith('/bulletin-import') && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'حفظ النشرة فقط', exact: true }).click();
    const response = await saved;
    expect(response.request().postDataJSON().rows[0]).not.toHaveProperty('editorId');
    expect(await response.json()).toMatchObject({ stories: 1, tasks: 0, completedTasks: 0 });
    await expect(page).toHaveURL(/\/bulletins\/bul-/);
  } finally {
    await account.close();
  }
});


test('a direct rundown reload fetches all 32 imported stories even when bootstrap spans several bulletins', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const { page } = account;
  const day = '2026-12-15';
  try {
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const response = await page.request.post('/api/v1/bulletin-import', {
        headers: { 'X-NRCS-Client': 'web' },
        data: {
          key: randomUUID(), title: 'اختبار اكتمال نشرة ' + i, date: day, time: '20:00', kind: 'MAIN',
          minutes: 30, bulletinStatus: 'PLANNING', taskMode: 'none', includeVideoDurations: true,
          rows: Array.from({ length: 32 }, (_, j) => ({
            row: 5 + j, type: 'PKG', slug: 'فقرة تجريبية ' + (j + 1), script: '', durationSeconds: j === 31 ? 64 : 56,
          })),
        },
      });
      expect(response.status()).toBe(201);
      const result = await response.json();
      expect(result).toMatchObject({ stories: 32, tasks: 0, completedTasks: 0 });
      ids.push(result.id);
    }
    const loaded: string[] = [];
    page.on('request', request => {
      if (request.url().endsWith('/data/context')) loaded.push(request.postDataJSON().id);
    });
    await page.goto('/bulletins');
    await page.getByLabel('التاريخ', { exact: true }).fill(day);
    await expect(page.getByText(/افتح النشرة للتحقق من القصص والمدة/).first()).toBeVisible();
    expect(loaded).toEqual([]);
    const snapshot = page.waitForResponse(res => res.url().endsWith('/api/v1/data'));
    await page.goto('/bulletins/' + ids[0]);
    const bootstrap = await (await snapshot).json();
    expect(bootstrap.windows.bulletinStories.hasMore).toBe(true);
    expect(bootstrap.collections.bulletinStories.filter((r: { d: { bulletinId: string } }) => r.d.bulletinId === ids[0]).length).toBeLessThan(32);
    const rows = page.getByTestId('bulletin-rundown').locator('table tbody tr').filter({ hasText: 'فقرة تجريبية' });
    await expect(rows).toHaveCount(32);
    await page.reload();
    await expect(rows).toHaveCount(32);
    expect(loaded).toEqual([ids[0], ids[0]]);
  } finally {
    await account.close();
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

import { expect, test } from '@playwright/test';
import JSZip from 'jszip';
import { signIn } from './helpers';

test('selects an Excel sheet, previews the column mapping and opens the imported rundown', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv');
  try {
    const container = new JSZip();
    container.file('xl/workbook.xml', '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="الظهيرة" r:id="rId1"/></sheets></workbook>');
    container.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>');
    container.file('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="5"><c r="A5" t="inlineStr"><is><t>مادة الاختبار</t></is></c><c r="B5" t="inlineStr"><is><t>OOV</t></is></c><c r="J5" t="inlineStr"><is><t>النص التجريبي المستورد من ملف إعداد النشرة.</t></is></c></row></sheetData></worksheet>');
    const file = process.env.E2E_BULLETIN_SAMPLE_FILE || {
      name: 'midday.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: await container.generateAsync({ type: 'nodebuffer' }),
    };
    const page = account.page;
    await page.goto('/bulletins');
    await page.getByRole('button', { name: 'استيراد من Excel', exact: true }).click();
    await page.getByLabel('عنوان النشرة', { exact: true }).fill('نشرة Excel للاختبار');
    await page.getByLabel('ملف إعداد النشرة').setInputFiles(file);
    await expect(page.getByLabel('ورقة العمل')).toContainText('الظهيرة');
    await page.getByRole('button', { name: 'التالي', exact: true }).click();
    await expect(page.getByLabel('أول صف بيانات')).toHaveValue('5');
    await page.getByRole('button', { name: 'التالي', exact: true }).click();
    await expect(page.getByText(/الصف 5 ·/)).toBeVisible();
    await page.getByRole('button', { name: 'حفظ النشرة والتكليفات', exact: true }).click();
    await expect(page).toHaveURL(/\/bulletins\/bul-/);
    await expect(page.getByRole('heading', { name: 'نشرة Excel للاختبار' })).toBeVisible();
  } finally {
    await account.close();
  }
});

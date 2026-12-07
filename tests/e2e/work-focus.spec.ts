import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { expect, test } from '@playwright/test';
import type { WorkFocus, WorkFocusDetail, WorkFocusList } from '../../src/shared/workFocus';
import { signIn } from './helpers';

test('المحددات expose scoped progress, records, archive and revision-aware management', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const focus: WorkFocus = {
      id: 'field-focus', title: 'متابعة تغطية الميدان', expectedOutcome: 'تسليم التقرير المسائي',
      stationIds: ['gaza'], departmentIds: ['field'], startsOn: '2026-11-01', endsOn: '2026-12-31',
      state: 'OPEN', priority: 'URGENT', ownerId: 'owner', canManage: true, revision: 3,
      createdAt: '2026-11-01T06:00:00Z', updatedAt: '2026-11-01T06:00:00Z',
    };
    let readOnly = false;
    const archived: WorkFocus = { ...focus, id: 'archived-focus', title: 'تغطية سابقة', state: 'ARCHIVED' };
    const requests: Record<string, unknown>[] = [];
    await page.route(/\/api\/v1\/work-focus(?:\/|$)/, async route => {
      const request = route.request();
      if (request.method() === 'PATCH') {
        const body = request.postDataJSON() as WorkFocus;
        requests.push(body);
        Object.assign(focus, body, { revision: focus.revision + 1 });
        return route.fulfill({ json: focus });
      }
      const json: WorkFocusList | WorkFocusDetail = new URL(request.url()).pathname === '/api/v1/work-focus'
        ? { items: [focus, archived], canManage: !readOnly, stations: [{ id: 'gaza', name: 'غزة' }], departments: [{ id: 'field', name: 'الميدان' }] }
        : { focus: { ...focus, canManage: !readOnly }, totals: { linked: 2, completed: 1, approved: 1, overdue: 0 }, links: [
          { kind: 'tasks', recordId: 'task-12', title: 'تجهيز البث الميداني', stationId: 'gaza', departmentId: 'field', date: '2026-11-15' },
          { kind: 'news', recordId: 'news-9', title: 'خبر الميدان', inherited: true },
        ] };
      return route.fulfill({ json });
    });
    await page.goto('/work-focus');
    await expect(page.getByRole('heading', { name: 'المحددات', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'الجارية', exact: true }).click();
    await page.getByRole('searchbox', { name: 'البحث في المحددات' }).fill('الميدان');
    await page.getByRole('link', { name: 'متابعة تغطية الميدان' }).click();
    await expect(page).toHaveURL(/\/work-focus\/field-focus$/);
    await expect(page.getByText('تسليم التقرير المسائي')).toBeVisible();
    await expect(page.getByRole('link', { name: 'تجهيز البث الميداني' })).toHaveAttribute('href', '/tasks/task-12');
    await page.getByRole('combobox', { name: 'تجميع السجلات' }).selectOption('station');
    await expect(page.getByRole('heading', { name: 'غزة', exact: true })).toBeVisible();
    await page.getByRole('combobox', { name: 'نوع السجل' }).selectOption('tasks');
    await page.getByRole('combobox', { name: 'محطة السجل' }).selectOption('gaza');
    await page.getByLabel('من تاريخ السجل').fill('2026-11-16');
    await expect(page.getByRole('link', { name: 'تجهيز البث الميداني' })).toHaveCount(0);
    await page.getByLabel('من تاريخ السجل').fill('2026-11-15');
    await page.getByLabel('إلى تاريخ السجل').fill('2026-11-15');
    await expect(page.getByRole('link', { name: 'تجهيز البث الميداني' })).toBeVisible();
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'تنزيل تقرير XLSX' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('مدار-تقرير-المحدد.xlsx');
    expect(await download.failure()).toBeNull();
    const workbook = await JSZip.loadAsync(await readFile(await download.path()));
    const exported = await workbook.file('xl/worksheets/sheet2.xml')?.async('string');
    expect(exported).toContain('تجهيز البث الميداني');
    expect(exported).not.toContain('خبر الميدان');
    await page.getByRole('button', { name: 'تعديل المحدد' }).click();
    await page.getByRole('textbox', { name: 'النتيجة المتوقعة' }).fill('اعتماد التقرير المسائي');
    await page.getByRole('button', { name: 'حفظ المحدد' }).click();
    await expect(page.getByText('اعتماد التقرير المسائي')).toBeVisible();
    expect(requests).toMatchObject([{ revision: 3, expectedOutcome: 'اعتماد التقرير المسائي' }]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    readOnly = true;
    await page.reload();
    await expect(page.getByText('اعتماد التقرير المسائي')).toBeVisible();
    await expect(page.getByRole('button', { name: 'تعديل المحدد' })).toHaveCount(0);
    await page.getByRole('link', { name: 'كل المحددات' }).click();
    await page.getByRole('button', { name: 'الأرشيف', exact: true }).click();
    await expect(page.getByRole('link', { name: 'تغطية سابقة' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'محدد جديد' })).toHaveCount(0);
  } finally {
    await close();
  }
});

test('reuses a unique classification and navigates between an editorial topic and its branch', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    await page.goto('/work-focus');
    await page.getByRole('link', { name: 'إدارة التصنيفات', exact: true }).click();
    await page.getByRole('button', { name: 'إضافة تصنيف', exact: true }).click();
    await page.getByLabel('اسم التصنيف', { exact: true }).fill('إغاثة ميدانية');
    await page.getByRole('button', { name: 'حفظ التصنيف', exact: true }).click();
    await expect(page.getByText('إغاثة ميدانية', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'إضافة تصنيف', exact: true }).click();
    await page.getByLabel('اسم التصنيف', { exact: true }).fill('اغاثه-ميدانيه');
    await page.getByRole('button', { name: 'حفظ التصنيف', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('يوجد تصنيف بهذا الاسم');
    await page.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await page.getByRole('link', { name: 'كل المحددات', exact: true }).click();
    await page.getByRole('button', { name: 'محدد جديد', exact: true }).click();
    await page.getByLabel('عنوان المحدد', { exact: true }).fill('المساعدات في مواقع الإيواء');
    await page.getByLabel('التصنيف الرئيسي', { exact: true }).selectOption({ label: 'إغاثة ميدانية' });
    await page.getByRole('button', { name: 'حفظ المحدد', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'المساعدات في مواقع الإيواء' })).toBeVisible();
    await expect(page.getByText('إغاثة ميدانية', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'إضافة محدد فرعي' }).click();
    await page.getByLabel('عنوان المحدد', { exact: true }).fill('فرع متابعة مراكز الإيواء');
    await page.getByRole('button', { name: 'حفظ المحدد', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'فرع متابعة مراكز الإيواء' })).toBeVisible();
    await page.getByRole('link', { name: 'المساعدات في مواقع الإيواء', exact: true }).click();
    await expect(page.getByRole('list', { name: 'فروع الموضوع' }).getByText('فرع متابعة مراكز الإيواء')).toBeVisible();
    await page.getByRole('link', { name: 'كل المحددات', exact: true }).click();
    const category = page.getByRole('combobox', { name: 'التصنيف', exact: true });
    await category.selectOption({ label: 'إغاثة ميدانية' });
    await expect(page.getByRole('link', { name: 'المساعدات في مواقع الإيواء', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally { await close(); }
});

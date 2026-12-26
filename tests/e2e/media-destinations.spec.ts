import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { mp3Fixture } from '../uploadFixtures';

test('reviews folder contents again after a changed deletion preview', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const endpoint = '**/api/v1/storage/destinations';
  const requests: string[] = [];
  try {
    await page.route(endpoint, route => route.fulfill({ json: { data: [{
      id: 'test', label: 'وجهة تجريبية', provider: 'gdrive', root: '', writable: true, binding: 'fake', canTrashFolders: true,
    }] } }));
    await page.route(endpoint + '/test?**', route => route.fulfill({ json: { data: {
      entries: [{ name: 'صور', folder: true, size: 0, modifiedAt: '' }], watches: [],
    } } }));
    await page.route(endpoint + '/test/entry', route => {
      const body = route.request().postDataJSON();
      requests.push(body.preview ? 'preview' : body.review);
      return body.preview ? route.fulfill({ json: { data: {
        files: requests.length, folders: 2, bytes: 120, review: 'snapshot-' + requests.length, expiresAt: Date.now() + 60000,
      } } }) : route.fulfill({ status: 409, json: { error: 'تغيّر المجلد. أعد المعاينة.' } });
    });
    await page.goto('/media-storage');
    const remove = page.getByRole('button', { name: 'حذف صور', exact: true });
    await remove.click();
    await expect(page.getByText(/يشمل الحذف 1 ملفًا و2 مجلدًا/)).toBeVisible();
    expect(requests).toEqual(['preview']);
    await page.getByRole('button', { name: 'حذف', exact: true }).click();
    await expect(page.getByText('تغيّر المجلد. أعد المعاينة.')).toBeVisible();
    await remove.click();
    await expect(page.getByText(/يشمل الحذف 3 ملفًا/)).toBeVisible();
    await page.getByRole('button', { name: 'إلغاء', exact: true }).last().click();
    expect(requests).toEqual(['preview', 'snapshot-1', 'preview']);
  } finally { await close(); }
});

test('retries a refused Dropbox root upload only after the user selects a folder and starts it again', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const endpoint = '**/api/v1/storage/destinations';
  const folders: string[] = [];
  const dated: boolean[] = [];
  try {
    await page.route(endpoint, route => route.fulfill({ json: { data: [{
      id: 'team', label: 'حساب التصوير', provider: 'dropbox', root: '', writable: true, binding: 'editorial', canCheckWrite: true,
    }] } }));
    await page.route(endpoint + '/team/check-write', route => route.fulfill({ json: { data: {
      space: 'member', planned: '/غزة/2026/12/15', checked: '/', write: 'scope',
    } } }));
    await page.route(endpoint + '/team?**', route => {
      const folder = new URL(route.request().url()).searchParams.get('folder');
      return route.fulfill({ json: { data: { entries: folder ? [] : [
        { name: 'مكتبة', folder: true, size: 0, modifiedAt: '', readOnly: true },
        { name: 'تصوير', folder: true, size: 0, modifiedAt: '' },
      ], watches: [] } } });
    });
    await page.route('**/api/v1/media/resumable**', route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (request.method() === 'DELETE') return route.fulfill({ status: 204 });
      if (path.endsWith('/resumable')) {
        const { destination } = request.postDataJSON();
        folders.push(destination.folder);
        dated.push(destination.organizeByDate === true);
        return route.fulfill({ json: { data: { id: 'upl-' + folders.length, offset: 0, chunkBytes: 4096 } } });
      }
      if (request.method() === 'PUT') return route.fulfill({ json: { data: { offset: mp3Fixture.length } } });
      const cursor = path.match(/\/upl-(\d+)\/complete$/);
      if (!cursor) return route.abort();
      if (!folders[Number(cursor[1]) - 1]) return route.fulfill({ status: 403,
        json: { code: 'STORAGE_FOLDER_WRITE_DENIED', error: 'رفض Dropbox الكتابة في هذا المسار.' } });
      return route.fulfill({ json: { data: {
        id: 'upl-' + cursor[1], originalName: 'source.mp3', mimeType: 'audio/mpeg', sizeBytes: mp3Fixture.length,
        url: '/api/v1/media/files/upl-' + cursor[1], storageLocation: { provider: 'dropbox', path: 'تصوير/source.mp3' },
      } } });
    });
    await page.goto('/media-storage');
    await expect(page.getByText('للقراءة فقط في Dropbox')).toBeVisible();
    await expect(page.getByRole('button', { name: 'نقل مكتبة', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'فحص مسار الرفع' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'مساحة العضو · مسار الرفع المتوقع /غزة/2026/12/15' })).toBeVisible();
    expect(folders).toEqual([]);
    await page.getByLabel('اختر ملفًا للرفع').setInputFiles({ name: 'source.mp3', mimeType: 'audio/mpeg', buffer: mp3Fixture });
    await page.getByRole('button', { name: 'ابدأ الرفع' }).click();
    await expect(page.getByText('رفض Dropbox الكتابة في هذا المسار.')).toBeVisible();
    await page.getByRole('button', { name: 'تصوير', exact: true }).click();
    await page.getByRole('checkbox', { name: /تنظيم الرفع داخل هذا المجلد/ }).check();
    const retry = page.getByRole('button', { name: 'ابدأ الرفع' });
    await expect(retry).toBeEnabled();
    expect(folders).toEqual(['']);
    await retry.click();
    await expect(page.getByRole('status').filter({ hasText: 'تصوير/source.mp3' })).toBeVisible();
    expect(folders).toEqual(['', 'تصوير']);
    await page.goto('/media');
    await page.getByRole('button', { name: 'رفع مادة وسائط جديدة' }).click();
    await page.getByRole('combobox', { name: 'الحفظ في' }).selectOption('team');
    await expect(page.getByText(/إذا كان هذا جذر مساحة فريق Dropbox/)).toBeVisible();
    await page.locator('#media-file-input').setInputFiles({ name: 'source.mp3', mimeType: 'audio/mpeg', buffer: mp3Fixture });
    await expect(page.getByText('رفض Dropbox الكتابة في هذا المسار.')).toBeVisible();
    await page.getByRole('button', { name: 'تصفّح مجلدات الوجهة' }).click();
    await expect(page.getByRole('button', { name: 'فتح مجلد مكتبة' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'اختيار مجلد مكتبة' })).toHaveCount(0);
    await page.getByRole('button', { name: 'اختيار مجلد تصوير' }).click();
    const folder = page.getByLabel('مجلد فرعي داخل الوجهة (اختياري)');
    await expect(folder).toHaveValue('تصوير');
    await folder.fill('تصوير/../خارج');
    await expect(page.getByRole('button', { name: 'إعادة محاولة رفع الملف' })).toBeDisabled();
    await folder.fill('/تصوير/');
    await expect(page.getByRole('checkbox', { name: /تنظيم الرفع داخل هذا المجلد/ })).not.toBeChecked();
    expect(folders).toEqual(['', 'تصوير', '']);
    await page.getByRole('button', { name: 'إعادة محاولة رفع الملف' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'اكتمل نقل الملف' })).toContainText('source.mp3');
    expect(folders).toEqual(['', 'تصوير', '', 'تصوير']);
    expect(dated).toEqual([false, true, false, false]);
  } finally {
    await close();
  }
});

test('shows department and station upload choices and marks the actual saved service on the media card', async ({ browser }, info) => {
  const session = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 360, height: 800 }, serviceWorkers: 'block' });
  const { page } = session;
  try {
    await page.route('**/api/v1/storage/destinations', route => route.fulfill({ json: { data: [
      { id: 'studio', provider: 'dropbox', account: 'فريق الاستديو', label: 'مكتبة التصوير', root: 'Team/Studio', binding: 'studio', recommended: 'department', writable: true },
      { id: 'station', provider: 'gdrive', account: 'أرشيف المحطة', label: 'مواد المحطة', root: 'Newsdesk', binding: 'station', recommended: 'station', writable: true },
    ] } }));
    await page.goto('/media');
    await page.getByRole('button', { name: 'رفع مادة وسائط جديدة' }).click();
    const destination = page.getByRole('combobox', { name: 'الحفظ في' });
    await expect(destination).toHaveValue('studio');
    await expect(page.getByText('Team/Studio', { exact: true })).toBeVisible();
    await expect(page.getByText('فريق الاستديو', { exact: true })).toBeVisible();
    const automaticFolder = page.getByText('يحدّد مدار مجلد المحطة والسنة والشهر واليوم', { exact: false });
    await expect(automaticFolder).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    if (process.env.E2E_CAPTURE_MEDIA) await page.screenshot({ path: info.outputPath('media-destination-mobile.png') });
    await page.setViewportSize({ width: 1440, height: 900 });
    await destination.selectOption('station');
    await expect(page.getByText('Newsdesk', { exact: true })).toBeVisible();
    await expect(automaticFolder).toBeVisible();
    const subfolder = page.getByLabel('مجلد فرعي داخل الوجهة (اختياري)');
    await subfolder.fill('Special');
    await expect(page.getByText('Newsdesk/Special', { exact: true })).toBeVisible();
    await expect(automaticFolder).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
    if (process.env.E2E_CAPTURE_MEDIA) await page.screenshot({ path: info.outputPath('media-destination-desktop.png') });
    await destination.selectOption('');
    await page.locator('#media-file-input').setInputFiles({
      name: 'actual-location.mp3', mimeType: 'audio/mpeg', buffer: mp3Fixture,
    });
    await expect(page.getByText('مكان الحفظ الفعلي', { exact: false })).toContainText('خادم مدار');
    await page.getByLabel('عنوان المادة أو الملف').fill('ملف التحقق من التخزين');
    await page.getByRole('button', { name: 'حفظ في مكتبة مدار' }).click();
    const asset = page.getByRole('article').filter({ has: page.getByRole('button', { name: 'معاينة المادة: ملف التحقق من التخزين' }) });
    await expect(asset.getByText('خادم مدار', { exact: true })).toBeVisible();

    // The remote primary is also reported in copies. Other locations must remain visible.
    const path = '/QA/2026/12/15/actual-location.mp3';
    let namedAccount: string | undefined;
    await page.route('**/api/v1/storage/locations/*', route => route.fulfill({ json: { data: {
      local: false, primary: { provider: 'dropbox', path, account: namedAccount },
      copies: [{ target: 'dropbox', path, state: 'DONE' }, { target: 'gdrive', state: 'DONE' }, { target: 'share', state: 'PENDING' }],
    } } }));
    await asset.getByRole('button', { name: 'معاينة المادة: ملف التحقق من التخزين' }).click();
    const preview = page.getByRole('dialog', { name: 'معاينة المادة: ملف التحقق من التخزين' });
    const locations = preview.getByRole('listitem');
    await expect(locations.filter({ hasText: /الحفظ الأساسي.*Dropbox/ })).toBeVisible();
    await expect(locations.filter({ hasText: path })).toHaveCount(1);
    await expect(locations.filter({ hasText: /Google Drive.*نسخة مسجّلة/ })).toBeVisible();
    await expect(locations.filter({ hasText: /المجلد المشترك.*بانتظار النسخ/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(preview).toHaveCount(0);
    namedAccount = 'حساب ثانٍ';
    await asset.getByRole('button', { name: 'معاينة المادة: ملف التحقق من التخزين' }).click();
    await expect(locations.filter({ hasText: namedAccount })).toBeVisible();
    await expect(locations.filter({ hasText: /Dropbox.*نسخة مسجّلة/ })).toBeVisible();
  } finally {
    await session.close();
  }
});

test('opens the watched folder from its address and manages a department alert on mobile', async ({ browser }) => {
  const session = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 360, height: 800 }, serviceWorkers: 'block' });
  const { page } = session;
  const watchRequests: unknown[] = [];
  try {
    await page.route('**/api/v1/storage/destinations**', async route => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/watch')) {
        watchRequests.push(route.request().postDataJSON());
        await route.fulfill({ json: { data: true } });
      } else if (url.pathname.endsWith('/activity')) {
        await route.fulfill({ json: { data: [{ id: '1', employee: 'مصور المحطة', action: 'STORAGE_FILE_DOWNLOAD',
          file: 'وردية/مواد المونتاج/مقابلة.mp4', at: '2026-12-03T13:00:00Z' }] } });
      } else if (url.pathname.endsWith('/destinations')) {
        await route.fulfill({ json: { data: [
          { id: 'dbx-news', label: 'تحرير المحطة', provider: 'dropbox', stationId: 'main', writable: true },
          { id: 'dbx-field', label: 'ملفات الميدان', provider: 'dropbox', stationId: 'main', writable: false },
        ] } });
      } else {
        const expected = 'وردية/مواد المونتاج';
        await route.fulfill({ json: { data: { entries: url.searchParams.get('folder') === expected
          ? [{ name: 'مقابلة.mp4', folder: false, size: 800, modifiedAt: '2026-12-03T13:00:00Z' }] : [],
          watches: watchRequests.length ? [{ path: expected, recipient: { type: 'department', id: 'montage' } }] : [],
        } } });
      }
    });
    await page.goto('/media/storage/dbx-news/' + encodeURIComponent('وردية/مواد المونتاج'));
    const dialog = page.getByRole('dialog', { name: 'مجلدات التخزين المتصلة' });
    await expect(dialog.getByText('مقابلة.mp4', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    await dialog.getByRole('combobox', { name: 'المستلم' }).selectOption('department');
    await dialog.getByRole('combobox', { name: 'القسم' }).selectOption('montage');
    await dialog.getByLabel('كلمات في اسم الملف').fill('مقابلة، تقرير');
    await dialog.getByRole('checkbox', { name: 'تنبيه عند تحديث ملف موجود' }).check();
    await dialog.getByRole('button', { name: 'متابعة الملفات الجديدة' }).click();
    await expect(dialog.getByRole('button', { name: 'إيقاف المتابعة' })).toBeVisible();
    expect(watchRequests).toEqual([{ folder: 'وردية/مواد المونتاج', enabled: true, catalog: false, keywords: ['مقابلة', 'تقرير'], includeUpdates: true, recipient: { type: 'department', id: 'montage' } }]);
    await dialog.getByRole('button', { name: 'سجل نشاط الموظفين' }).click();
    await expect(dialog.getByRole('region', { name: 'سجل نشاط الموظفين' }).getByText('مصور المحطة · تنزيل ملف')).toBeVisible();
    await dialog.getByRole('button', { name: 'إغلاق', exact: true }).last().click();
    await expect(page).toHaveURL(/\/media$/);
    await expect(dialog).toHaveCount(0);
  } finally {
    await session.close();
  }
});

test('a system admin attaches two Drive accounts from mobile storage settings', async ({ browser }) => {
  const session = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 360, height: 800 }, serviceWorkers: 'block' });
  const { page } = session;
  const saved: Record<string, string>[] = [];
  try {
    await page.route('**/api/v1/storage/destinations/configuration**', async route => {
      const request = route.request();
      if (request.url().endsWith('/test')) {
        await route.fulfill({ json: { data: { entries: 2 } } });
      } else if (request.method() === 'POST') {
        saved.push({ ...request.postDataJSON(), id: 'drive-' + (saved.length + 1), provider: 'gdrive', managed: true });
        await route.fulfill({ status: 201, json: { data: { id: saved.at(-1)?.id } } });
      } else if (request.method() === 'PUT' && request.url().endsWith('/upload-default')) {
        const id = new URL(request.url()).pathname.split('/').at(-2);
        Object.assign(saved.find(item => item.id === id)!, request.postDataJSON());
        await route.fulfill({ json: { data: true } });
      } else if (request.method() === 'DELETE') {
        saved.splice(saved.findIndex(item => request.url().endsWith('/' + item.id)), 1);
        await route.fulfill({ json: { data: true } });
      } else {
        await route.fulfill({ json: { data: {
          accounts: [{ remote: 'gdrive-news', provider: 'gdrive' }, { remote: 'gdrive-archive', provider: 'gdrive' }],
          destinations: saved,
          stations: [{ id: 'main', name: 'المحطة الرئيسية' }],
          uploadDepartments: [{ id: 'montage', name: 'المونتاج', stationIds: ['main'] }],
        } } });
      }
    });
    await page.goto('/settings');
    await page.getByRole('combobox', { name: 'قسم الإعدادات' }).selectOption({ label: 'التخزين' }, { timeout: 10_000 });
    await page.getByText('حسابات التخزين والوجهات المتصلة', { exact: true }).click();
    const name = page.getByRole('textbox', { name: 'اسم الوجهة' });
    const account = page.getByRole('combobox', { name: 'حساب التخزين', exact: true });
    const details = page.getByRole('region', { name: 'الوجهات المحفوظة' });

    await name.fill('درايف النشرات');
    await page.getByRole('combobox', { name: 'المحطة', exact: true }).selectOption('main');
    await account.selectOption('gdrive-news');
    await page.getByRole('textbox', { name: 'مسار المجلد في الحساب' }).fill('Bulletins');
    await page.getByRole('checkbox', { name: 'السماح بالرفع وإدارة الملفات لمن لديه الصلاحية' }).check();
    await page.getByRole('combobox', { name: 'الاستخدام الافتراضي' }).selectOption('station');
    await page.getByRole('button', { name: 'فحص القراءة' }).click();
    await expect(page.getByText('نجح اختبار قراءة المجلد.')).toBeVisible();
    await page.getByRole('button', { name: 'إضافة وجهة', exact: true }).click();
    await expect(details.getByText('درايف النشرات', { exact: true })).toBeVisible();
    await expect(details.getByText('افتراضي للمحطة', { exact: true })).toBeVisible();
    expect(saved[0].uploadDefault).toBe('station');

    await name.fill('درايف الأرشيف');
    await account.selectOption('gdrive-archive');
    await page.getByRole('textbox', { name: 'مسار المجلد في الحساب' }).fill('Archive');
    await page.getByRole('button', { name: 'إضافة وجهة', exact: true }).click();
    await expect(details.getByText('درايف الأرشيف', { exact: true })).toBeVisible();
    await details.getByRole('button', { name: 'تعيين الافتراضي لوجهة درايف الأرشيف', exact: true }).click();
    const defaults = details.getByRole('form', { name: 'تعديل الاستخدام الافتراضي لوجهة درايف الأرشيف' });
    await defaults.getByRole('combobox', { name: 'الاستخدام الافتراضي' }).selectOption('department');
    await defaults.getByRole('combobox', { name: 'القسم', exact: true }).selectOption('montage');
    await defaults.getByRole('button', { name: 'حفظ التعيين' }).click();
    await expect(details.getByText('افتراضي لقسم المونتاج', { exact: true })).toBeVisible();
    expect(saved[1]).toMatchObject({ root: 'Archive', uploadDefault: 'department', uploadDepartmentId: 'montage' });
    expect(saved.map(item => item.remote)).toEqual(['gdrive-news', 'gdrive-archive']);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

    await details.getByRole('button', { name: 'فصل درايف الأرشيف' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'فصل الوجهة', exact: true }).click();
    await expect(details.getByText('درايف الأرشيف', { exact: true })).toHaveCount(0);
    await expect(details.getByText('درايف النشرات', { exact: true })).toBeVisible();
  } finally {
    await session.close();
  }
});


test('a mobile admin renames a storage account and configures the archive without retrieving a private key', async ({ browser }) => {
  const session = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 360, height: 800 }, serviceWorkers: 'block' });
  const { page } = session;
  let name = 'حساب التحرير';
  let archiveSaved = false;
  let archiveUnavailable = false;
  const firstCheck = '2029-03-01T12:00:00.000Z';
  const failedCheck = '2029-03-01T12:01:00.000Z';
  const origin = 'http://mediadb-internal:3000';
  try {
    await page.route('**/api/v1/storage/destinations/configuration**', async route => {
      if (route.request().method() === 'PUT') {
        const json = route.request().postDataJSON();
        expect(json).toMatchObject({ label: 'تحرير المحطة', clientId: '', clientSecret: '', refreshToken: '' });
        name = json.label;
        await route.fulfill({ json: { data: true } });
        return;
      }
      await route.fulfill({ json: { data: { destinations: [], stations: [],
        accounts: [{ remote: 'madar-account-fixture', provider: 'gdrive', native: true, label: name, folderId: 'test-folder' }] } } });
    });
    await page.route('**/api/v1/media-archive/settings', async route => {
      if (route.request().method() === 'PUT') {
        expect(route.request().postDataJSON()).toEqual({ origin, privateKey: 'fixture-pem-for-browser-mock-only' });
        archiveSaved = true;
      }
      await route.fulfill({ json: { origin: archiveSaved ? origin : '', hasKey: archiveSaved,
        publicKey: archiveSaved ? 'fixture-public-key' : undefined, canSave: true, allowedOrigins: [origin] } });
    });
    await page.route('**/api/v1/media-archive/status?details=1', route => route.fulfill({ json: {
      state: archiveUnavailable ? 'unavailable' : archiveSaved ? 'ready' : 'missing',
      checkedAt: archiveUnavailable ? failedCheck : firstCheck,
      lastSuccessAt: archiveSaved ? firstCheck : null,
    } }));
    await page.goto('/settings');
    await page.getByRole('combobox', { name: 'قسم الإعدادات' }).selectOption({ label: 'التخزين' });
    await page.getByText('حسابات التخزين والوجهات المتصلة', { exact: true }).click();
    await page.getByRole('button', { name: 'تعديل الحساب' }).click();
    await page.getByRole('textbox', { name: 'اسم الحساب في مدار' }).fill('تحرير المحطة');
    await page.getByRole('button', { name: 'حفظ التعديلات' }).click();
    await expect(page.getByText('تحرير المحطة', { exact: true })).toBeVisible();

    await page.getByRole('tab', { name: 'اتصال الخدمات' }).click();
    await page.getByText('ربط أرشيف MediaDB', { exact: true }).click();
    const key = page.getByRole('textbox', { name: 'مفتاح التوقيع الخاص (PEM)', exact: true });
    await key.fill('fixture-pem-for-browser-mock-only');
    await page.getByRole('button', { name: 'حفظ إعداد الربط' }).click();
    await expect(key).toHaveValue('');
    await page.getByRole('button', { name: 'فحص ربط الأرشيف' }).click();
    await expect(page.getByText('نجح الاتصال. MediaDB يمنح حسابك الوصول إلى الأرشيف.')).toBeVisible();
    await expect(page.locator(`time[datetime="${firstCheck}"]`)).toBeVisible();
    archiveUnavailable = true;
    await page.getByRole('button', { name: 'فحص ربط الأرشيف' }).click();
    await expect(page.getByText('تعذّر الوصول إلى MediaDB.', { exact: false })).toBeVisible();
    await expect(page.locator(`time[datetime="${failedCheck}"]`)).toBeVisible();
    await expect(page.getByText('آخر فحص ناجح لهذا الحساب والربط خلال 24 ساعة:', { exact: false })).toBeVisible();
    await expect(page.locator(`time[datetime="${firstCheck}"]`)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  } finally {
    await session.close();
  }
});


test('opens the dedicated storage explorer and copies a folder on a phone', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const endpoint = '**/api/v1/storage/destinations';
  try {
    await page.route(endpoint, route => route.fulfill({ json: { data: [{
      id: 'ftp-office', label: 'مجلد المحطة', account: 'ftp-office', provider: 'ftp', root: 'Newsroom', writable: true, stationId: 'gaza',
    }] } }));
    await page.route(endpoint + '/ftp-office?**', route => {
      const folder = new URL(route.request().url()).searchParams.get('folder');
      const entries = folder ? [] : [
        { name: 'مواد التصوير', folder: true, size: 0, modifiedAt: '2026-12-01' },
        { name: 'المونتاج', folder: true, size: 0, modifiedAt: '2026-12-02' },
        { name: 'لقطة.mp4', folder: false, size: 15_000, modifiedAt: '2026-12-01' },
      ];
      return route.fulfill({ json: { data: { entries, watches: [] } } });
    });
    await page.route(endpoint + '/ftp-office/entry', route => route.fulfill({ json: { data: true } }));
    await page.goto('/media-storage');
    await expect(page.getByRole('heading', { name: 'مجلدات التخزين', exact: true })).toBeVisible();
    await expect(page.getByLabel('وجهة التخزين')).toContainText('FTP / FTPS');
    await page.getByLabel('نوع العنصر').selectOption('folder');
    await expect(page.getByRole('link', { name: 'تنزيل لقطة.mp4' })).toHaveCount(0);
    await page.getByRole('button', { name: 'نسخ مواد التصوير', exact: true }).click();
    await page.getByRole('button', { name: 'المونتاج', exact: true }).click();
    await page.getByRole('button', { name: 'نسخ إلى هنا', exact: true }).click();
    const request = page.waitForRequest(request => request.url().endsWith('/ftp-office/entry'));
    await page.getByRole('alertdialog').getByRole('button', { name: 'نسخ', exact: true }).click();
    expect((await request).postDataJSON()).toMatchObject({ operation: 'copy-folder', name: 'مواد التصوير', nextFolder: 'المونتاج' });
    await expect(page.getByRole('status').filter({ hasText: 'تم نسخ العنصر' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await close();
  }
});

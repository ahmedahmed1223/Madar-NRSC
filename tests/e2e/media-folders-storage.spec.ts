import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('creates nested folders, selects media and moves them without changing the file', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    await page.goto('/media');
    const folders = page.getByRole('region', { name: 'مجلدات الوسائط' });
    const create = async (name: string) => {
      await folders.getByRole('button', { name: 'مجلد جديد', exact: true }).click();
      const form = page.getByRole('dialog', { name: 'مجلد وسائط جديد' });
      await form.getByLabel('اسم المجلد').fill(name);
      await form.getByRole('button').last().click();
      await expect(folders.getByRole('button', { name, exact: true })).toBeVisible();
    };
    await create('تغطيات مرئية');
    await folders.getByRole('button', { name: 'تغطيات مرئية', exact: true }).click();
    await create('ملفات الفجر');
    await folders.getByRole('button', { name: 'المكتبة', exact: true }).click();
    await folders.getByRole('button', { name: 'تحديد الملفات' }).click();
    const selection = page.getByRole('article').getByRole('checkbox', { name: /^تحديد / }).first();
    const selectionName = await selection.getAttribute('aria-label');
    const originalTitle = selectionName!.replace(/^تحديد /, '');
    const data = await (await page.request.get('/api/v1/data')).json();
    const asset = data.collections.media.find((row: { d: { title?: string; fileName: string } }) =>
      (row.d.title || row.d.fileName) === originalTitle);
    expect(asset?.id).toBeTruthy();
    await folders.getByRole('button', { name: 'تغطيات مرئية', exact: true }).evaluate((button, id) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.setData('application/x-madar-media-ids', JSON.stringify([id]));
      button.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
    }, asset.id);
    const dropConfirm = page.getByRole('alertdialog', { name: 'نقل ملفات الوسائط' });
    await expect(dropConfirm).toContainText('نقل «' + originalTitle + '» إلى «تغطيات مرئية»؟');
    await dropConfirm.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(selection).toBeVisible();
    await selection.check();
    await folders.getByRole('button', { name: 'نقل المحدد' }).click();
    const move = page.getByRole('dialog', { name: 'نقل ملفات الوسائط' });
    await move.getByLabel('المجلد الوجهة').selectOption({ label: 'تغطيات مرئية / ملفات الفجر' });
    await expect(move.getByText('نقل «' + originalTitle + '» إلى «تغطيات مرئية / ملفات الفجر»؟')).toBeVisible();
    await move.getByRole('button', { name: 'تأكيد النقل' }).click();
    await expect(move).toHaveCount(0);
    await folders.getByRole('button', { name: 'تغطيات مرئية', exact: true }).click();
    await folders.getByRole('button', { name: 'ملفات الفجر', exact: true }).click();
    await expect(page.getByRole('checkbox', { name: selectionName!, exact: true })).toBeVisible();

    const preview = page.getByRole('button', { name: 'معاينة المادة: ' + originalTitle, exact: true });
    await preview.click();
    const previewDialog = page.getByRole('dialog', { name: /^معاينة المادة:/ });
    await previewDialog.getByLabel('العنوان *').fill('عنوان الوسائط بعد التعديل');
    const saveDetails = previewDialog.getByRole('button', { name: 'حفظ التعديلات', exact: true });
    await saveDetails.click();
    const confirmRename = page.getByRole('alertdialog', { name: 'إعادة تسمية مادة الوسائط' });
    await expect(confirmRename).toContainText('تغيير اسم «' + originalTitle + '» إلى «عنوان الوسائط بعد التعديل»؟');
    await confirmRename.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(previewDialog).toHaveAccessibleName('معاينة المادة: ' + originalTitle);
    await saveDetails.click();
    await confirmRename.getByRole('button', { name: 'تأكيد إعادة التسمية', exact: true }).click();
    await expect(saveDetails).toBeDisabled();
    await expect(previewDialog).toHaveAccessibleName('معاينة المادة: عنوان الوسائط بعد التعديل');
    await page.keyboard.press('Escape');
    await expect(previewDialog).toBeHidden();

    // Rename current folder, navigate up to parent, create a sibling destination, and move the renamed folder into it
    await folders.getByRole('button', { name: 'إعادة تسمية', exact: true }).click();
    const renameDialog = page.getByRole('dialog', { name: 'إعادة تسمية المجلد' });
    await renameDialog.getByLabel('اسم المجلد الجديد').fill('ملفات الفجر المعدّلة');
    await renameDialog.getByRole('button', { name: 'تأكيد إعادة التسمية', exact: true }).click();
    await expect(folders.getByRole('button', { name: 'ملفات الفجر المعدّلة', exact: true })).toBeVisible();

    await folders.getByRole('button', { name: 'المجلد الأعلى', exact: true }).click();
    await expect(folders.getByRole('button', { name: 'ملفات الفجر المعدّلة', exact: true })).toBeVisible();
    await create('أرشيف منقول');

    await folders.getByRole('button', { name: 'نقل ملفات الفجر المعدّلة', exact: true }).click();
    const moveFolderDialog = page.getByRole('dialog', { name: 'نقل مجلد الوسائط' });
    await moveFolderDialog.getByLabel('المجلد الوجهة').selectOption({ label: 'تغطيات مرئية / أرشيف منقول' });
    await expect(moveFolderDialog.getByText('نقل «ملفات الفجر المعدّلة» إلى «تغطيات مرئية / أرشيف منقول»؟')).toBeVisible();
    await moveFolderDialog.getByRole('button', { name: 'تأكيد النقل' }).click();
    await expect(moveFolderDialog).toHaveCount(0);

    await folders.getByRole('button', { name: 'أرشيف منقول', exact: true }).click();
    await expect(folders.getByRole('button', { name: 'ملفات الفجر المعدّلة', exact: true })).toBeVisible();

    // Create and delete an empty folder cleanly
    await create('مجلد مؤقت للحذف');
    await folders.getByRole('button', { name: 'حذف مجلد مؤقت للحذف', exact: true }).click();
    const deleteConfirm = page.getByRole('alertdialog').or(page.getByRole('dialog')).last();
    await deleteConfirm.getByRole('button', { name: 'نقل إلى السلة', exact: true }).click();
    await expect(folders.getByRole('button', { name: 'مجلد مؤقت للحذف', exact: true })).toHaveCount(0);
  } finally {
    await close();
  }
});

test('browses Dropbox folders and fills a library draft with the selected file', async ({ browser }) => {
  // These provider responses must be served by page.route, including after navigation.
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const root = '/مدار';
  const folder = root + '/النشرات';
  const ref = folder + '/مادة.mp4';
  const file = { ref, path: ref, name: 'مادة.mp4', size: 514, supported: true };
  try {
    await page.route('**/api/v1/storage/status', route => route.fulfill({ json: { data: {
      dropbox: { enabled: false, connected: true, root }, gdrive: { enabled: false, connected: false },
      share: { enabled: false, mode: 'none', indexedFiles: 0 }, queue: { pending: 0, failed: 0, done: 0 }, isLocal: false,
    } } }));
    await page.route('**/api/v1/storage/dropbox/list?*', route => {
      const at = new URL(route.request().url()).searchParams.get('at');
      return route.fulfill({ json: { data: at === folder ? { at: folder, items: [file] } : { at: root,
        items: [{ ref: folder, name: 'النشرات', path: folder, size: 0, isFolder: true, supported: false }] } } });
    });
    await page.route('**/api/v1/storage/dropbox/search?*', route => route.fulfill({ json: { data: [file] } }));
    await page.route('**/api/v1/storage/dropbox/import', route => {
      expect(route.request().postDataJSON()).toEqual({ ref });
      return route.fulfill({ json: { data: { id: 'drop-test', url: '/api/v1/media/files/drop-test', sizeBytes: 514, originalName: 'مادة.mp4', mimeType: 'video/mp4' } } });
    });
    await page.goto('/media');
    await page.getByRole('button', { name: 'تصفّح Dropbox' }).click();
    const popup = page.getByRole('dialog', { name: 'تصفّح Dropbox' });
    await popup.getByRole('button', { name: 'النشرات', exact: true }).click();
    await expect(popup.getByText('مادة.mp4', { exact: true })).toBeVisible();
    await popup.getByRole('searchbox').fill('مادة');
    await popup.getByRole('searchbox').press('Enter');
    await expect(popup.getByRole('button', { name: 'العودة إلى المجلد الرئيسي' })).toBeVisible();
    await popup.getByRole('button', { name: 'إضافة', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'أُضيف الملف من Dropbox' })).toContainText('مادة.mp4');
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test('selects visible media and sends only the confirmed batch to the media trash', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const assets = ['دفعة حذف ألف', 'دفعة حذف باء', 'تسجيل محفوظ للمراجعة'];
    const response = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: {
      ops: assets.map((title, index) => {
        const id = 'media-bulk-test-' + index;
        return { c: 'media', op: 'upsert', id, d: {
          id, title, mediaType: 'AUDIO', fileName: id + '.mp3', url: 'https://example.test/' + id + '.mp3',
          uploadedById: user.id, ownerId: user.id,
        } };
      }),
    } });
    expect((await response.json()).results.map((item: { ok: boolean }) => item.ok)).toEqual([true, true, true]);
    await page.goto('/media');
    await page.getByRole('searchbox', { name: /بحث.*(?:مكتبة|وسائط)/ }).fill('دفعة حذف');
    await page.getByRole('button', { name: 'تحديد الملفات' }).click();
    const bar = page.getByRole('group', { name: 'إجراءات الوسائط المحددة' });
    await bar.getByRole('checkbox', { name: 'تحديد المواد المعروضة' }).check();
    const trash = bar.getByRole('button', { name: 'نقل المحدد إلى السلة (2)' });
    await expect(trash).toBeEnabled();
    await trash.click();
    const confirm = page.getByRole('alertdialog', { name: 'نقل الوسائط المحددة إلى السلة' });
    await confirm.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(page.getByText(assets[0], { exact: true })).toBeVisible();
    await trash.click();
    await confirm.getByRole('button', { name: 'نقل إلى السلة', exact: true }).click();
    await expect(page.getByText('تأكّد نقل 2 من أصل 2 إلى سلة الوسائط.')).toBeVisible();
    const results = page.getByRole('region', { name: 'نتائج النقل إلى السلة' });
    await expect(results.getByRole('listitem')).toHaveCount(2);
    await expect(results.getByText(/نُقلت إلى السلة/)).toHaveCount(2);
    await page.getByRole('searchbox', { name: /بحث.*(?:مكتبة|وسائط)/ }).clear();
    await expect(page.getByText(assets[2], { exact: true })).toBeVisible();
    await expect(page.getByText(assets[0], { exact: true })).toHaveCount(0);
  } finally { await close(); }
});

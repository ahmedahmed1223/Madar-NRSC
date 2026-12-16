import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('rechecks shared timeline permissions independently from creation and keeps pending edits on refusal', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const binding = 'd'.repeat(64);
  const item = { id: '6ce714d1-c499-4288-ab07-0bf00d106654', title: 'مشروع مشترك تجريبي', description: '' };
  let canRead = false;
  let canEdit = false;
  let writes = 0;
  try {
    await page.route('**/api/v1/media-archive/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/project-workspace')) return route.fulfill({ json: { binding } });
      if (path.endsWith('/capabilities')) return route.fulfill({ json: {
        binding, enabled: true, projects: canRead, projectCreate: false, projectTimeline: canRead,
      } });
      if (path.endsWith('/projects')) return route.fulfill({ json: { items: [item] } });
      if (path.endsWith('/projects/' + item.id)) {
        if (route.request().method() === 'PUT') {
          writes++;
          if (!canEdit) return route.fulfill({ status: 403, json: { code: 'ARCHIVE_FORBIDDEN' } });
          return route.fulfill({ json: { ...route.request().postDataJSON(), id: item.id, revision: 'v2', editable: true } });
        }
        return route.fulfill({ json: { ...item, editable: canEdit, clips: [], revision: 'v1' } });
      }
      return route.fulfill({ status: 404, json: {} });
    });
    await page.goto('/media-projects');
    const shared = page.getByRole('region', { name: 'مشاريع الأرشيف المشتركة' });
    const refresh = shared.getByRole('button', { name: 'تحديث المشاريع والصلاحيات' });
    await expect(shared).toContainText('إذن قراءة المشاريع');
    canRead = true;
    await refresh.click();
    await expect(shared).toContainText('يتطلب الإنشاء إذن كتابة المشاريع');
    await expect(shared.getByRole('button', { name: 'مشروع مشترك جديد' })).toHaveCount(0);
    await shared.getByRole('button', { name: item.title }).click();
    const timeline = page.getByRole('form', { name: 'محرر الخط الزمني' });
    const title = timeline.getByRole('textbox', { name: 'اسم المشروع المشترك' });
    const save = timeline.getByRole('button', { name: 'حفظ المشروع' });
    await expect(title).not.toBeEditable();
    await expect(save).toHaveCount(0);
    canEdit = true;
    await refresh.click();
    await expect(title).toBeEditable();
    await title.fill('تعديلات فريق المونتاج');
    canEdit = false;
    await save.click();
    await expect(page.getByText(/لم يُحفظ المشروع. راجع إذن تعديل المشروع/)).toBeVisible();
    await expect(title).toHaveValue('تعديلات فريق المونتاج');
    await expect(save).toHaveCount(0);
    canRead = false;
    await refresh.click();
    await expect(shared).toContainText('إذن قراءة المشاريع');
    await expect(timeline).toHaveCount(0);
    canRead = canEdit = true;
    await refresh.click();
    await expect(title).toHaveValue('تعديلات فريق المونتاج');
    expect(writes).toBe(1);
    await save.click();
    await expect(page.getByText('حُفظ المشروع المشترك.', { exact: true })).toBeVisible();
    expect(writes).toBe(2);
  } finally { await close(); }
});

test('saves an ordered private rough cut and opens an authorized shared archive project', async ({ browser }, testInfo) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const media = ['مقدمة التصوير', 'ختام التقرير'].map((title, index) => ({
      c: 'media', id: 'rough-fixture-' + index, op: 'upsert', d: {
        title, fileName: title + '.mp4', url: 'https://media.example.test/rough-' + index + '.mp4',
        mediaType: 'VIDEO', durationSeconds: 20, tags: [],
      },
    }));
    await page.route('https://media.example.test/rough-*.mp4', route => route.fulfill({
      path: 'tests/fixtures/archive-timing.webm', contentType: 'video/webm',
    }));
    const response = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: media } });
    expect((await response.json()).results.every((result: { ok: boolean }) => result.ok)).toBe(true);
    await page.route('**/api/v1/media-archive/project-workspace', route => route.fulfill({ json: { href: 'https://archive.example.test/projects', binding: 'a'.repeat(64) } }));
    await page.route('**/api/v1/media-archive/capabilities', route => route.fulfill({ json: { projects: true, projectCreate: true, projectTimeline: true } }));
    await page.route('**/api/v1/media-archive/projects?binding=*', route => route.request().method() === 'POST'
      ? route.fulfill({ status: 201, json: route.request().postDataJSON() }) : route.fulfill({ json: { items: [] } }));

    const sharedClips = [{ id: 'clip-fixture', mediaId: 'id:archive-fixture', label: 'لقطة من الأرشيف', startMs: 0, endMs: 6000 }];
    await page.route('**/api/v1/media-archive/materials/*/stream?binding=*', route => route.fulfill({
      path: 'tests/fixtures/archive-timing.webm', contentType: 'video/webm',
    }));
    let sharedRevision = 'initial';
    let rejectSave = false;
    await page.route('**/api/v1/media-archive/projects/*?binding=*', route => {
      const id = new URL(route.request().url()).pathname.split('/').at(-1);
      if (route.request().method() === 'PUT') {
        if (rejectSave) return route.fulfill({ status: 409, json: { code: 'PROJECT_VERSION_CONFLICT' } });
        const input = route.request().postDataJSON();
        expect(input.revision).toBe(sharedRevision);
        expect(input.clips).toEqual([{ ...sharedClips[0], endMs: sharedRevision === 'team' ? 4000 : 5000 }]);
        sharedRevision = 'saved';
        return route.fulfill({ json: { ...input, id, revision: sharedRevision, editable: true } });
      }
      return route.fulfill({ json: { id, title: 'مشروع غرفة الأخبار', description: sharedRevision === 'team' ? 'تعديل زميل' : '', editable: true,
        revision: sharedRevision, clips: sharedClips } });
    });

    await openNav(page, 'مشاريع المونتاج');
    await expect(page).toHaveURL(/\/media-projects$/);
    await page.getByRole('button', { name: 'مشروع خاص جديد' }).click();
    await page.getByRole('textbox', { name: 'اسم المشروع الخاص' }).fill('مونتاج نشرة المساء');
    for (const item of media) {
      await page.getByRole('combobox', { name: 'ملف الوسائط' }).selectOption(item.id);
      await page.getByRole('button', { name: 'إضافة مقطع', exact: true }).click();
    }
    await page.getByRole('spinbutton', { name: 'نهاية المقطع 1 بالثواني' }).fill('8');
    await page.getByRole('button', { name: 'تقديم المقطع 2' }).click();
    await openNav(page, 'الأرشيف');
    await openNav(page, 'مشاريع المونتاج');
    await expect(page.getByRole('textbox', { name: 'اسم المشروع الخاص' })).toHaveValue('مونتاج نشرة المساء');
    await page.getByRole('button', { name: 'حفظ المشروع' }).click();
    await expect(page.getByText('حُفظ المشروع.', { exact: true })).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: 'مونتاج نشرة المساء', exact: true }).click();
    const clips = page.getByRole('list', { name: 'مقاطع الخط الزمني' }).getByRole('listitem');
    await expect(clips.first()).toContainText('ختام التقرير');
    await expect(page.getByRole('spinbutton', { name: 'نهاية المقطع 2 بالثواني' })).toHaveValue('8');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const monitor = page.getByRole('region', { name: 'معاينة المونتاج' });
    const track = page.getByRole('region', { name: 'الخط الزمني', exact: true });
    await expect(track).toContainText('0:28');
    const firstEnd = page.getByRole('spinbutton', { name: 'نهاية المقطع 1 بالثواني' });
    await firstEnd.fill('5');
    const playhead = track.getByRole('slider', { name: 'موضع التشغيل في الخط الزمني' });
    const seek = (position: string) => playhead.evaluate((element, value) => {
      const control = element as HTMLInputElement;
      const assign = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      assign.call(control, value);
      control.dispatchEvent(new Event('input', { bubbles: true }));
    }, position);
    await seek('2000');
    await expect(monitor.getByRole('button', { name: 'تقسيم عند المؤشر' })).toBeEnabled();
    await monitor.getByRole('button', { name: 'تقسيم عند المؤشر' }).click();
    await expect(clips).toHaveCount(3);
    await expect(firstEnd).toHaveValue('2');
    await track.getByRole('button', { name: 'تراجع عن تعديل المقاطع' }).click();
    await expect(clips).toHaveCount(2);
    await expect(firstEnd).toHaveValue('5');
    await track.getByRole('button', { name: 'إعادة تعديل المقاطع' }).click();
    await expect(clips).toHaveCount(3);
    await track.getByRole('button', { name: 'تراجع عن تعديل المقاطع' }).click();
    await expect(clips).toHaveCount(2);
    await seek('2000');
    await monitor.getByRole('button', { name: 'تعيين نقطة الدخول' }).click();
    await expect(page.getByRole('spinbutton', { name: 'بداية المقطع 1 بالثواني' })).toHaveValue('2');
    await track.getByRole('button', { name: 'تراجع عن تعديل المقاطع' }).click();
    const source = track.getByRole('button', { name: 'تشغيل المقطع 1 من الخط الزمني' });
    const destination = track.getByRole('button', { name: 'تشغيل المقطع 2 من الخط الزمني' });
    const destinationBox = (await destination.boundingBox())!;
    await source.dragTo(destination, { targetPosition: { x: destinationBox.width - 8, y: destinationBox.height / 2 } });
    await expect(clips.first()).toContainText('مقدمة التصوير');
    await track.getByRole('button', { name: 'تراجع عن تعديل المقاطع' }).click();
    await expect(clips.first()).toContainText('ختام التقرير');
    for (const width of [390, 1920, 2560]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1080 });
      await track.getByRole('button', { name: 'تشغيل المقطع 1 من الخط الزمني' }).click();
      await expect(monitor.getByText('ختام التقرير', { exact: false }).first()).toBeVisible();
      expect(await page.locator('#app-main').evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(2);
      await page.screenshot({ path: testInfo.outputPath('montage-' + width + '.png') });
      await monitor.getByRole('button', { name: 'إيقاف المعاينة' }).click();
    }
    await firstEnd.fill('20');
    await page.setViewportSize({ width: 390, height: 844 });

    await page.getByRole('button', { name: 'مشروع مشترك جديد' }).click();
    await page.getByRole('textbox', { name: 'اسم المشروع المشترك' }).fill('مشروع غرفة الأخبار');
    await page.getByRole('button', { name: 'إنشاء وفتح المحرر' }).click();
    const editor = page.getByRole('form', { name: 'محرر الخط الزمني' });
    await expect(editor.getByRole('textbox', { name: 'اسم المشروع المشترك' })).toHaveValue('مشروع غرفة الأخبار');
    await expect(page).toHaveURL(/\/media-projects$/);
    expect(page.context().pages()).toHaveLength(1);
    await seek('2000');
    await expect(monitor.getByRole('button', { name: 'تعيين نقطة الدخول' })).toBeEnabled();
    await expect(monitor).toContainText('التقسيم غير متاح في المشروع المشترك حاليًا');
    await expect(monitor.getByRole('button', { name: 'تقسيم عند المؤشر' })).toHaveCount(0);
    await expect(clips).toHaveCount(1);
    await monitor.getByRole('button', { name: 'إيقاف المعاينة' }).click();
    const endTime = editor.getByRole('spinbutton', { name: 'نهاية المقطع 1 بالثواني' });
    await endTime.fill('5');
    await editor.getByRole('button', { name: 'حفظ المشروع' }).click();
    await expect(page.getByText('حُفظ المشروع المشترك.', { exact: true })).toBeVisible();
    rejectSave = true;
    await endTime.fill('4');
    await editor.getByRole('button', { name: 'حفظ المشروع' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'تغيّر المشروع لدى زميل' })).toBeVisible();
    await expect(endTime).toHaveValue('4');
    sharedRevision = 'team';
    await editor.getByRole('button', { name: 'مقارنة مع نسخة الفريق' }).click();
    const review = editor.getByRole('region', { name: 'مراجعة تعديلات الفريق' });
    const apply = review.getByRole('button', { name: 'تطبيق الدمج في المحرّر' });
    await expect(apply).toBeDisabled();
    await review.getByLabel('تعديلاتي').check();
    await apply.click();
    await expect(editor.getByLabel('وصف المشروع')).toHaveValue('تعديل زميل');
    await expect(endTime).toHaveValue('4');
    expect(sharedRevision).toBe('team');
    rejectSave = false;
    await editor.getByRole('button', { name: 'حفظ المشروع' }).click();
    await expect(page.getByText('حُفظ المشروع المشترك.', { exact: true })).toBeVisible();
    expect(sharedRevision).toBe('saved');
  } finally {
    await close();
  }
});

test('cancel closes private and shared project creation without saving', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const projects = async () => {
    const response = await page.request.get('/api/v1/media-projects');
    expect(response.ok()).toBe(true);
    return (await response.json()).items;
  };
  let createdOnArchive = 0;
  try {
    await page.route('**/api/v1/media-archive/project-workspace', route => route.fulfill({ json: { href: 'https://archive.example.test/projects', binding: 'b'.repeat(64) } }));
    await page.route('**/api/v1/media-archive/capabilities', route => route.fulfill({ json: { projects: true, projectCreate: true, projectTimeline: true } }));
    await page.route('**/api/v1/media-archive/projects?binding=*', route => {
      if (route.request().method() === 'POST') createdOnArchive++;
      return route.fulfill({ json: { items: [] } });
    });
    const before = await projects();
    await openNav(page, 'مشاريع المونتاج');
    const createPrivate = page.getByRole('button', { name: 'مشروع خاص جديد' });
    const privateForm = page.getByRole('form', { name: 'محرر الخط الزمني' });
    const cancelPrivate = privateForm.getByRole('button', { name: 'إلغاء إنشاء المشروع', exact: true });
    await createPrivate.click();
    await cancelPrivate.click();
    await expect(privateForm).toHaveCount(0);
    await expect(createPrivate).toBeFocused();

    await createPrivate.click();
    const privateTitle = privateForm.getByRole('textbox', { name: 'اسم المشروع الخاص' });
    await privateTitle.fill('مشروع سيُلغى');
    await cancelPrivate.click();
    const confirm = page.getByRole('alertdialog', { name: 'تغييرات غير محفوظة' });
    await confirm.getByRole('button', { name: 'البقاء' }).click();
    await expect(privateTitle).toHaveValue('مشروع سيُلغى');
    await cancelPrivate.click();
    await confirm.getByRole('button', { name: 'تجاهل التغييرات' }).click();
    await expect(privateForm).toHaveCount(0);
    expect(await projects()).toEqual(before);

    const shared = page.getByRole('region', { name: 'مشاريع الأرشيف المشتركة' });
    await shared.getByRole('button', { name: 'مشروع مشترك جديد' }).click();
    const sharedTitle = shared.getByRole('textbox', { name: 'اسم المشروع المشترك' });
    await sharedTitle.fill('مشروع مشترك سيُلغى');
    await shared.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await confirm.getByRole('button', { name: 'تجاهل التغييرات' }).click();
    await expect(sharedTitle).toHaveCount(0);
    expect(createdOnArchive).toBe(0);
  } finally { await close(); }
});

test('adds a library excerpt to a versioned private project without losing filtered results', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const headers = { 'X-NRCS-Client': 'web' };
  const project = '/api/v1/media-projects/library-excerpt-project';
  const id = 'library-excerpt-fixture';
  const title = 'مادة المراجعة الميدانية';
  try {
    const saved = await page.request.put(project, { headers, data: { title: 'مونتاج المساء الميداني', version: 0, clips: [] } });
    expect(saved.ok()).toBe(true);
    const media = await page.request.post('/api/v1/data/sync', { headers, data: { ops: [{
      c: 'media', id, op: 'upsert', d: { title, fileName: title + '.mp4',
        url: 'https://media.example.test/excerpt.mp4', mediaType: 'VIDEO', durationSeconds: 12, tags: ['ميداني'] },
    }] } });
    expect((await media.json()).results[0].ok).toBe(true);
    await page.goto('/media');
    const views = page.getByRole('group', { name: 'طريقة عرض المواد' });
    await views.getByRole('button', { name: 'عرض القائمة' }).click();
    await page.reload();
    await expect(views.getByRole('button', { name: 'عرض القائمة' })).toHaveAttribute('aria-pressed', 'true');
    await page.setViewportSize({ width: 1920, height: 1080 });
    const search = page.getByRole('searchbox', { name: /البحث في مكتبة الوسائط/ });
    await search.fill(title);
    const tile = page.getByRole('button', { name: 'معاينة المادة: ' + title, exact: true });
    await tile.click();
    const preview = page.getByRole('dialog', { name: 'معاينة المادة: ' + title, exact: true });
    await preview.getByRole('button', { name: 'إضافة إلى مشروع مونتاج', exact: true }).click({ timeout: 4000 });
    const editor = preview.getByRole('form', { name: 'إضافة مقطع إلى مشروع خاص' });
    await editor.getByRole('combobox', { name: 'المشروع الخاص' }).selectOption('library-excerpt-project');
    await editor.getByRole('spinbutton', { name: 'البداية بالثواني' }).fill('2');
    await editor.getByRole('spinbutton', { name: 'النهاية بالثواني' }).fill('7');
    const changed = await page.request.put(project, { headers, data: { title: 'مونتاج المساء الميداني', version: 1, clips: [] } });
    expect(changed.ok()).toBe(true);
    await editor.getByRole('button', { name: 'إضافة المقطع', exact: true }).click();
    await expect(editor.getByRole('alert')).toContainText('تغيّر المشروع');
    await editor.getByRole('button', { name: 'إعادة تحميل المشاريع' }).click();
    await expect(editor.getByRole('spinbutton', { name: 'النهاية بالثواني' })).toHaveValue('7');
    await editor.getByRole('button', { name: 'إضافة المقطع', exact: true }).click();
    await expect(preview.getByRole('status').filter({ hasText: 'أُضيف المقطع إلى «مونتاج المساء الميداني».' })).toBeVisible();
    const list = await (await page.request.get('/api/v1/media-projects')).json();
    expect(list.items.find((entry: { id: string }) => entry.id === 'library-excerpt-project')).toMatchObject({
      version: 3, clips: [{ mediaId: id, source: 'library', startMs: 2000, endMs: 7000 }],
    });
    await page.keyboard.press('Escape');
    await expect(search).toHaveValue(title);
    await expect(tile).toBeFocused();
  } finally { await close(); }
});

test('recovers a shared project from an older archive response and opens its allowed preview', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const projectId = 'scope-fixture';
  const title = 'مشروع الأرشيف المشترك';
  const lockedReason = 'تتوفر معاينة للمقاطع المصرّح بها.';
  let reads = 0;
  try {
    await page.route('**/api/v1/media-archive/project-workspace', route => route.fulfill({
      json: { href: 'https://archive.example.test/projects', binding: 'c'.repeat(64) },
    }));
    await page.route('**/api/v1/media-archive/capabilities', route => route.fulfill({
      json: { projects: true, projectCreate: false, projectTimeline: true },
    }));
    await page.route('**/api/v1/media-archive/projects?binding=*', route => route.fulfill({
      json: { items: [{ id: projectId, title, description: '' }] },
    }));
    await page.route('**/api/v1/media-archive/projects/' + projectId + '?binding=*', route => {
      expect(route.request().method()).toBe('GET');
      reads++;
      if (reads === 1) return route.fulfill({ status: 422, json: { code: 'PROJECT_CLIP_UNAVAILABLE' } });
      return route.fulfill({ json: {
        id: projectId, title, description: '', revision: 'rev-preview-' + reads, editable: false, lockedReason,
        clips: reads === 3 ? [] : [{ id: 'clip-scope', mediaId: 'id:allowed', label: 'لقطة متاحة', startMs: 0, endMs: 4000 }],
      } });
    });
    await page.goto('/media-projects');
    await page.getByRole('button', { name: title, exact: true }).click();
    const shared = page.getByRole('region', { name: 'مشاريع الأرشيف المشتركة' });
    await expect(shared.getByRole('alert')).toContainText('مواد لا يستطيع حسابك معاينتها');
    await expect(shared.getByRole('link', { name: 'فتح هذا المشروع في الأرشيف' }))
      .toHaveAttribute('href', 'https://archive.example.test/projects/' + projectId);
    await shared.getByRole('button', { name: 'إعادة المحاولة' }).click();
    const editor = page.getByRole('form', { name: 'محرر الخط الزمني' });
    await expect(editor.getByText(lockedReason)).toBeVisible();
    await expect(editor.getByRole('list', { name: 'مقاطع الخط الزمني' })).toContainText('لقطة متاحة');
    await expect(editor.getByRole('button', { name: 'حفظ المشروع' })).toHaveCount(0);
    expect(reads).toBe(2);
    const refresh = shared.getByRole('button', { name: 'تحديث المشاريع والصلاحيات' });
    await refresh.click();
    await expect(editor.getByText(/لم يُرجع مَشهد مقاطع قابلة للمعاينة/)).toBeVisible();
    await expect(editor.getByText('لقطة متاحة')).toHaveCount(0);
    await refresh.click();
    await expect(editor.getByRole('list', { name: 'مقاطع الخط الزمني' })).toContainText('لقطة متاحة');
    await expect(editor.getByRole('button', { name: 'حفظ المشروع' })).toHaveCount(0);
    expect(reads).toBe(4);
  } finally { await close(); }
});

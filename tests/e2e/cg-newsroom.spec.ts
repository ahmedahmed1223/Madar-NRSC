import { expect, test } from '@playwright/test';
import { DEMO_PASSWORD, signIn } from './helpers';

test('configured CG newsroom renders all three desks on mobile with playout disabled', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const { page } = account;
    await page.route(/\/api\/v1\/cg(?:\/|$)/, route => {
      const path = new URL(route.request().url()).pathname;
      const list = { items: [], page: 0, pageCount: 1, total: 0 };
      if (path === '/api/v1/cg') return route.fulfill({ json: { canConfigure: true, canEdit: true, canAir: true,
        stations: [{ id: 'gaza', name: 'غزة', configured: true, allowAir: false, modules: ['urgent', 'bulletins', 'ticker'] }],
      } });
      if (path.endsWith('/urgent')) return route.fulfill({ json: { ...list, revision: 1, total: 1,
        fields: [{ name: 'Title', label: 'العنوان' }], items: [{ id: 'ug1', title: 'عاجل اختبار الجسر', state: 'ready', values: { Title: 'العنوان' } }],
      } });
      if (path.endsWith('/bulletins')) return route.fulfill({ json: { ...list, total: 1,
        items: [{ id: 'b1', title: 'موجز اختبار الجسر', rows: 2, state: 'saved' }],
      } });
      if (path.endsWith('/ticker/published')) return route.fulfill({ json: { ...list, total: 1, items: [{ id: 't1', title: 'خبر الشريط المنشور', state: 'saved' }] } });
      if (path.endsWith('/ticker')) return route.fulfill({ json: { state: 'idle', maxItemLength: 200 } });
      return route.fulfill({ json: {} });
    });
    await page.goto('/breaking');
    await expect(page.getByRole('heading', { name: 'إدارة الجرافيك' })).toBeVisible();
    await expect(page.getByText('أوامر البث معطّلة لهذه المحطة.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'عاجل اختبار الجسر' })).toBeVisible();
    const editUrgent = page.getByRole('button', { name: 'تحرير عاجل اختبار الجسر', exact: true });
    await expect(page.getByRole('button', { name: 'عرض الآن: عاجل اختبار الجسر', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'عرض بمؤقّت: عاجل اختبار الجسر', exact: true })).toBeVisible();
    await expect(editUrgent.locator('svg')).toHaveCount(1);
    await expect(editUrgent).toHaveText('');
    const hitArea = await editUrgent.boundingBox();
    expect(hitArea?.width).toBeGreaterThanOrEqual(44);
    expect(hitArea?.height).toBeGreaterThanOrEqual(44);
    await editUrgent.focus();
    await expect(editUrgent.locator('..').getByText('تحرير العاجل', { exact: true })).toBeVisible();
    const table = page.getByRole('table', { name: 'جدول العواجل' });
    const addButton = page.getByRole('button', { name: 'إضافة عاجل', exact: true });
    await addButton.click();
    const draft = table.getByRole('form', { name: 'إضافة عاجل إلى الجدول' });
    await expect(draft.getByRole('textbox', { name: 'العنوان' })).toBeFocused();
    await draft.getByRole('textbox', { name: 'العنوان' }).fill('مسودة عاجل');
    await draft.getByRole('button', { name: 'إلغاء' }).click();
    await expect(addButton).toBeFocused();
    for (const width of [320, 768, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(table.getByRole('heading', { name: 'عاجل اختبار الجسر' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const rowHeight = (await editUrgent.boundingBox())?.height;
      if (width === 320) expect(rowHeight).toBeGreaterThanOrEqual(44);
      if (width >= 1440) expect(rowHeight).toBeLessThan(44);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('tab', { name: 'الموجز', exact: true }).click();
    await expect(page.getByRole('button', { name: 'فتح موجز اختبار الجسر' })).toBeVisible();
    await page.getByRole('tab', { name: 'شريط الأخبار', exact: true }).click();
    await expect(page.getByText('خبر الشريط المنشور', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await account.close();
  }
});

test('CG reviews a manual urgent and reconciles a ticker publication conflict', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const { page } = account;
    const commandActions: string[] = [];
    const empty = { items: [], page: 0, pageCount: 1, total: 0 };
    const urgent = { id: 'urgent-1', title: 'خبر عاجل للاختبار', state: 'ready', enabled: true, values: { Title: 'خبر عاجل للاختبار' } };
    const draft = { revision: 'draft-1', items: ['خبر المسودة'], canManage: true, canRemove: true, canClear: true };
    let live = false;
    let revision = 3;
    let displayedTitle = '';
    let published = false;
    await page.route(/\/api\/v1\/cg(?:\/|$)/, async route => {
      const path = new URL(route.request().url()).pathname;
      const body = route.request().postDataJSON() as Record<string, unknown> | null;
      const action = body?.action;
      if (typeof action === 'string') commandActions.push(action);
      if (path === '/api/v1/cg') return route.fulfill({ json: { canConfigure: true, canEdit: true, canAir: true,
        stations: [{ id: 'gaza', name: 'غزة', configured: true, allowAir: true, modules: ['urgent', 'ticker'] }],
      } });
      if (path.endsWith('/urgent')) {
        if (action === 'update') {
          expect(body).toMatchObject({ id: urgent.id, revision: 3, row: { values: { Title: 'عاجل مصحح' }, enabled: true } });
          urgent.title = urgent.values.Title = 'عاجل مصحح';
          revision++;
          return route.fulfill({ json: {} });
        }
        return route.fulfill({ json: { ...empty, total: 1, revision,
          fields: [{ name: 'Title', label: 'العنوان' }], items: [urgent],
        } });
      }
      if (path.endsWith('/urgent/manual')) {
        if (action === 'options') return route.fulfill({ json: { durations: [15] } });
        if (action === 'preview') {
          expect(body).toMatchObject({ itemId: urgent.id, autoHideSeconds: expect.any(Number) });
          const seconds = Number(body?.autoHideSeconds);
          expect([0, 15]).toContain(seconds);
          const policyMaximum = 10;
          const effectiveSeconds = revision === 4 ? seconds : Math.min(seconds || policyMaximum, policyMaximum);
          return route.fulfill({ json: { preview: {
            layer: 7, values: urgent.values, autoHideSeconds: effectiveSeconds, review: 'display-' + revision + '-' + seconds, replacesGraphic: live,
          } } });
        }
        if (action === 'show') {
          const seconds = body?.autoHideSeconds;
          expect([0, 15]).toContain(seconds);
          expect(body).toMatchObject({ itemId: 'urgent-1', review: 'display-' + revision + '-' + seconds });
          displayedTitle = urgent.title;
          live = true;
          const unconfirmed = revision === 3 && seconds === 15;
          return route.fulfill({ json: { sceneConfirmed: !unconfirmed, autoHideFailed: unconfirmed } });
        }
        if (action === 'hide') {
          expect(body).toMatchObject({ review: 'hide-4' });
          live = false;
          return route.fulfill({ json: {} });
        }
        return route.fulfill({ json: live ? { live: { itemId: 'urgent-1', layer: 7, review: 'hide-' + (displayedTitle === 'عاجل مصحح' ? '4' : '3') } } : {} });
      }
      if (path.endsWith('/ticker/published')) return route.fulfill({ json: { ...empty, total: 1, items: [
        { id: 'ticker-1', title: published ? 'الشريط بعد النشر' : 'الشريط قبل النشر', state: 'saved' },
      ] } });
      if (path.endsWith('/ticker')) {
        if (action === 'publish') return route.fulfill({ status: 409, json: { code: 'ticker_conflict', error: 'تغيّر المنشور' } });
        if (action === 'review_conflict') return route.fulfill({ json: { state: 'locked', draft,
          conflict: { review: 'ticker-review-1', items: ['هذا هو المنشور الحالي'] },
        } });
        if (action === 'append') {
          expect(body).toMatchObject({ revision: 'draft-1', review: 'ticker-review-1' });
          published = true;
        }
        return route.fulfill({ json: { state: published ? 'available' : 'locked', draft: published ? undefined : draft } });
      }
      return route.fulfill({ json: {} });
    });
    await page.goto('/breaking');
    await page.getByRole('button', { name: /^عرض الآن: / }).click();
    const direct = page.getByRole('dialog', { name: 'تأكيد عرض العاجل الآن' });
    await expect(direct.getByText('المحطة المستهدفة · غزة')).toBeVisible();
    await expect(direct.getByText('الطبقة 7 · 10 ثانية')).toBeVisible();
    await expect(direct.getByText(/يحدّد الجسر مدة الإخفاء التلقائي/)).toBeVisible();
    expect(commandActions).toEqual(['preview']);
    await direct.getByRole('button', { name: 'تأكيد العرض على الهواء' }).click();
    await expect(direct.getByRole('status').filter({ hasText: 'تم العرض' })).toBeVisible();
    await direct.getByRole('button', { name: 'إغلاق' }).click();
    await page.getByRole('button', { name: /^عرض بمؤقّت: / }).click();
    const manual = page.getByRole('dialog', { name: 'عرض العاجل بمؤقّت' });
    await expect(manual.getByRole('combobox', { name: 'مدة العرض' })).toHaveValue('15');
    await manual.getByRole('button', { name: 'مراجعة العرض' }).click();
    await expect(manual.getByText('الطبقة 7 · 10 ثانية')).toBeVisible();
    await manual.getByRole('button', { name: 'تأكيد العرض على الهواء' }).click();
    await expect(manual.getByRole('status').filter({ hasText: 'لم يتأكد العرض أو الإخفاء' })).toBeVisible();
    await expect(manual.getByText('تم العرض', { exact: false })).toHaveCount(0);
    await manual.getByRole('button', { name: 'إغلاق' }).click();
    const liveStatus = page.getByRole('region', { name: 'حالة العواجل على الهواء' });
    await expect(liveStatus.getByText('عرض يدوي مؤكّد · الطبقة 7')).toBeVisible();
    await expect(liveStatus.getByText('خبر عاجل للاختبار')).toBeVisible();
    await liveStatus.getByRole('button', { name: 'تعديل العاجل المعروض' }).click();
    const edit = page.getByRole('dialog', { name: 'تعديل العاجل المعروض' });
    await edit.getByRole('textbox', { name: 'العنوان', exact: true }).fill('عاجل مصحح');
    await edit.getByRole('button', { name: 'حفظ ومراجعة الاستبدال' }).click();
    const replace = page.getByRole('dialog', { name: 'مراجعة استبدال الرسم المعروض' });
    await expect(replace.getByText(/حُفظ النص في الجدول/)).toBeVisible();
    expect(displayedTitle).toBe('خبر عاجل للاختبار');
    await replace.getByRole('combobox', { name: 'مدة العرض' }).selectOption('0');
    await replace.getByRole('button', { name: 'مراجعة العرض' }).click();
    await expect(replace.getByText('عاجل مصحح')).toBeVisible();
    await expect(replace.getByText('الطبقة 7 · إخفاء يدوي')).toBeVisible();
    expect(displayedTitle).toBe('خبر عاجل للاختبار');
    await replace.getByRole('button', { name: 'تأكيد استبدال الرسم على الهواء' }).click();
    await expect(replace.getByRole('status').filter({ hasText: 'تم العرض' })).toBeVisible();
    expect(displayedTitle).toBe('عاجل مصحح');
    await replace.getByRole('button', { name: 'إغلاق' }).click();
    await expect(liveStatus.getByText('عاجل مصحح')).toBeVisible();
    await page.getByRole('button', { name: 'إخفاء العاجل', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'تأكيد الإخفاء', exact: true }).click();
    await expect(liveStatus.getByText('لا يوجد عرض فردي أو دورة قابلة للتحكم من هذا الحساب')).toBeVisible();
    await page.getByRole('tab', { name: 'شريط الأخبار', exact: true }).click();
    const editTicker = page.getByRole('button', { name: 'تعديل الخبر 1' });
    await editTicker.click();
    const tickerEditor = page.getByRole('form', { name: 'تعديل خبر الشريط' });
    await expect(tickerEditor.getByRole('textbox', { name: 'نص الخبر', exact: true })).toBeFocused();
    await expect(tickerEditor.getByRole('textbox', { name: 'نص الخبر', exact: true })).toHaveValue('خبر المسودة');
    await expect(page.getByRole('button', { name: 'مراجعة النشر' })).toBeDisabled();
    await tickerEditor.getByRole('button', { name: 'إلغاء' }).click();
    await page.getByRole('button', { name: 'مراجعة النشر' }).click();
    const publication = page.getByRole('dialog', { name: 'مراجعة نشر الشريط' });
    await publication.getByRole('button', { name: 'نشر الشريط الآن' }).click();
    await expect(publication.getByText('هذا هو المنشور الحالي')).toBeVisible();
    await publication.getByRole('button', { name: 'إلحاق بالمنشور' }).click();
    await expect(page.getByText('الشريط بعد النشر')).toBeVisible();
    expect(commandActions.filter(action => action !== 'inspectExit')).toEqual(['preview', 'show', 'options', 'preview', 'show', 'update', 'options', 'preview', 'show', 'hide', 'publish', 'review_conflict', 'append']);
  } finally {
    await account.close();
  }
});

test('CG orders rows with buttons and reviews complete or selected urgent sequences', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const { page } = account;
    const commands: Record<string, unknown>[] = [];
    const empty = { items: [], page: 0, pageCount: 1, total: 0 };
    const urgents = [
      { id: 'first', title: 'العاجل الأول', state: 'ready', enabled: true },
      { id: 'second', title: 'العاجل الثاني', state: 'ready', enabled: true },
      { id: 'disabled', title: 'عاجل مؤجل', state: 'disabled', enabled: false },
    ];
    const bulletinRows = [
      { id: 'br1', values: { Title: 'صف الموجز الأول' }, media: [], skipped: false },
      { id: 'br2', values: { Title: 'صف الموجز الثاني' }, media: [], skipped: false },
    ];
    let tickerItems = ['العنوان الأول', 'العنوان الثاني'];
    let revision = 9;
    let run: { id: string; state: string; step: number; stepCount: number; current: string; next: string } | undefined;
    await page.route(/\/api\/v1\/cg(?:\/|$)/, async route => {
      const path = new URL(route.request().url()).pathname;
      const body = route.request().postDataJSON() as Record<string, unknown> | null;
      if (body) commands.push(body);
      if (path === '/api/v1/cg') return route.fulfill({ json: { canConfigure: true, canEdit: true, canAir: true,
        stations: [{ id: 'gaza', name: 'غزة', configured: true, allowAir: true, modules: ['urgent', 'bulletins', 'ticker'] }],
      } });
      if (path.endsWith('/urgent')) {
        if (body?.action === 'up') {
          expect(body).toMatchObject({ revision: 9, id: 'second' });
          urgents.unshift(urgents.splice(1, 1)[0]);
          revision++;
        }
        return route.fulfill({ json: { ...empty, total: urgents.length, collectionTotal: urgents.length, revision,
          items: urgents.map((row, index) => ({ ...row, position: index + 1 })) } });
      }
      if (path.endsWith('/urgent/playback')) {
        if (body?.action === 'preview' || body?.action === 'preview-selected') {
          const ordered = urgents.filter(item => item.enabled &&
            (body.action === 'preview' || (body.selectedIds as string[]).includes(item.id)));
          return route.fulfill({ json: { preview: {
            review: body.action === 'preview' ? 'entire-board' : 'selected-board',
            totalSeconds: 12, itemCount: ordered.length, stepCount: ordered.length, layer: 7,
            headlines: ordered.map(item => item.title), notes: [],
          } } });
        }
        if (body?.action === 'start' || body?.action === 'start-selected') {
          run = { id: 'run-1', state: 'playing', step: 0, stepCount: 2, current: 'نص العاجل الحالي', next: 'نص العاجل التالي' };
        } else if (body?.action === 'stop') { run = undefined; }
        return route.fulfill({ json: { run } });
      }
      if (path.endsWith('/bulletins')) return route.fulfill({ json: { ...empty, total: 1,
        items: [{ id: 'b1', title: 'موجز الترتيب', rows: 2, state: 'saved' }],
      } });
      if (path.endsWith('/bulletins/b1/playback')) return route.fulfill({ json: {
        busy: true, run: { id: 'b-run', state: 'playing', row: 1, rowCount: 2, current: 'عنوان الموجز الحالي', next: 'عنوان الموجز التالي' },
      } });
      if (path.endsWith('/bulletins/b1/editor') || path.endsWith('/bulletins/editor')) {
        if (body?.action === 'up') {
          expect(body).toMatchObject({ id: 'b1', rowId: 'br2', page: 0, revision: 10 });
          bulletinRows.reverse();
        }
        return route.fulfill({ json: {
          id: 'b1', name: 'موجز الترتيب', design: 'mock', page: 0, revision: 10, pageCount: 1, total: 2,
          rows: bulletinRows, fields: [{ name: 'Title', label: 'العنوان' }], onAir: false, playbackSupported: false,
        } });
      }
      if (path.endsWith('/ticker/published')) return route.fulfill({ json: empty });
      if (path.endsWith('/ticker')) {
        if (body?.action === 'move') {
          expect(body).toMatchObject({ revision: 'draft-test', index: 0, destination: 1 });
          tickerItems = [...tickerItems].reverse();
        }
        return route.fulfill({ json: { state: 'locked', draft: {
          revision: 'draft-test', items: tickerItems, canManage: true, canRemove: true, canClear: true,
        } } });
      }
      return route.fulfill({ json: {} });
    });

    await page.goto('/breaking');
    const playback = page.getByRole('region', { name: 'تشغيل العواجل' });
    await expect(page.getByRole('button', { name: 'نقل العاجل الأول للأعلى' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'عرض الآن: عاجل مؤجل' })).toBeDisabled();
    await page.getByRole('button', { name: 'نقل العاجل الثاني للأعلى' }).click();
    await expect(page.getByRole('heading', { name: /^العاجل (الأول|الثاني)$/ }).first()).toHaveText('العاجل الثاني');

    await playback.getByRole('combobox', { name: 'نمط الدورة' }).selectOption('text');
    await playback.getByRole('button', { name: 'مراجعة تشغيل الكل', exact: true }).click();
    const all = page.getByRole('dialog', { name: 'مراجعة تشغيل الكل', exact: true });
    await expect(all.getByRole('list', { name: 'ترتيب العواجل في الدور' }).getByRole('listitem')).toHaveText(['العاجل الثاني', 'العاجل الأول']);
    expect(commands.some(command => command.action === 'start')).toBe(false);
    await all.getByRole('button', { name: 'تشغيل على الهواء' }).click();
    await expect(playback.getByRole('status')).toContainText('الخطوة 1 من 2');
    await expect(playback.getByRole('status')).toContainText('نص العاجل الحالي');
    await expect(playback.getByRole('status')).toContainText('نص العاجل التالي');
    expect(commands).toContainEqual({ action: 'start', selectedIds: [], mode: 'text', review: 'entire-board' });
    await playback.getByRole('button', { name: 'إيقاف الدورة', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'تأكيد', exact: true }).click();
    await expect(playback.getByRole('status')).toContainText('لا يوجد عرض فردي أو دورة قابلة للتحكم من هذا الحساب');

    await page.getByRole('checkbox', { name: 'اختيار العاجل الثاني' }).check();
    await playback.getByRole('combobox', { name: 'نمط الدورة' }).selectOption('auto_hide');
    await page.getByRole('group', { name: 'إجراءات المحدد من العواجل' }).getByRole('button', { name: 'مراجعة تشغيل المحدد (1)', exact: true }).click();
    const selected = page.getByRole('dialog', { name: 'مراجعة تشغيل المحدد', exact: true });
    await expect(selected.getByRole('list', { name: 'ترتيب العواجل في الدور' })).toHaveText('العاجل الثاني');
    await selected.getByRole('button', { name: 'تشغيل على الهواء' }).click();
    await expect(page.getByRole('checkbox', { name: 'اختيار العاجل الثاني' })).not.toBeChecked();
    expect(commands).toContainEqual({ action: 'start-selected', selectedIds: ['second'], mode: 'auto_hide', review: 'selected-board' });

    const desks = page.getByRole('tablist', { name: 'أقسام غرفة الأخبار' });
    await desks.getByRole('tab', { name: 'الموجز', exact: true }).click();
    await page.getByRole('button', { name: 'فتح موجز الترتيب' }).click();
    const bulletinStatus = page.getByRole('status', { name: 'حالة عرض الموجز المحدد' });
    await expect(bulletinStatus.getByText('عنوان الموجز الحالي')).toBeVisible();
    await expect(bulletinStatus.getByText('عنوان الموجز التالي')).toBeVisible();
    await page.getByRole('button', { name: 'نقل الصف 2 للأعلى' }).click();
    await expect(page.getByText(/^صف الموجز (الأول|الثاني)$/).first()).toHaveText('صف الموجز الثاني');

    await desks.getByRole('tab', { name: 'شريط الأخبار', exact: true }).click();
    await page.getByRole('group', { name: 'إجراءات الخبر 1' }).getByRole('button', { name: 'نقل إلى موضع' }).click();
    const move = page.getByRole('dialog', { name: 'نقل خبر في ترتيب الشريط' });
    await move.getByRole('spinbutton', { name: 'الموضع الجديد' }).fill('2');
    await move.getByRole('button', { name: 'نقل الخبر', exact: true }).click();
    await expect(move).toBeHidden();
    await expect(page.getByText(/^العنوان (الأول|الثاني)$/).first()).toHaveText('العنوان الثاني');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await account.close();
  }
});

test('linked CG identity limits visible desks and opens monitoring for the same station', async ({ browser }) => {
  const { page, errors } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const stationId = 'beirut';
    const externalSubject = 'madar:monitor-test';
    const settings = { url: 'https://bridge.example.com', hasToken: true, allowAir: true,
      modules: ['urgent', 'bulletins', 'ticker'], identityMode: 'service', captureEnabled: false };
    await page.route(/\/api\/v1\/cg(?:\/|$)/, route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/v1/cg') return route.fulfill({ json: {
        canConfigure: true, canEdit: true, canAir: true, canCapture: true, externalSubject,
        stations: [{ id: stationId, name: 'بيروت', configured: true, allowAir: true,
          modules: settings.modules, identityMode: settings.identityMode, captureEnabled: settings.captureEnabled }],
      } });
      if (path.endsWith('/settings')) {
        if (route.request().method() === 'PUT') {
          const input = route.request().postDataJSON();
          expect(input).toMatchObject({ identityMode: 'linked', captureEnabled: true });
          expect(input).not.toHaveProperty('token');
          settings.identityMode = input.identityMode;
          settings.captureEnabled = input.captureEnabled;
        }
        return route.fulfill({ json: settings });
      }
      if (path.endsWith('/identity')) return route.fulfill({ json: {
        username: 'linked-viewer', subject: externalSubject,
        permissions: { urgent: 'read', bulletins: 'none', ticker: 'none', capture: false }, airEnabled: false,
      } });
      if (path.endsWith('/urgent')) return route.fulfill({ json: {
        items: [{ id: 'read-only', title: 'عاجل للقراءة', state: 'ready', values: {} }],
        fields: [], total: 1, page: 0, pageCount: 1, revision: 1,
      } });
      return route.fulfill({ json: {} });
    });
    await page.goto('/settings/cg');
    await page.getByRole('combobox', { name: 'طريقة ربط المشغّلين' }).selectOption('linked');
    await expect(page.getByText(externalSubject, { exact: true })).toBeVisible();
    await page.getByRole('checkbox', { name: 'إتاحة التقاط صورة من خرج البث للمخوّلين' }).check();
    await page.getByRole('button', { name: 'حفظ الإعدادات', exact: true }).click();
    await expect(page.getByText('حُفظت إعدادات المحطة.')).toBeVisible();
    await page.goto('/breaking');
    await expect(page.getByText('linked-viewer')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'عاجل للقراءة' })).toBeVisible();
    await expect(page.getByRole('tablist', { name: 'أقسام غرفة الأخبار' }).getByRole('tab')).toHaveCount(2);
    await expect(page.getByRole('button', { name: /التقاط صورة من البث/ })).toHaveCount(0);
    await expect(page.getByText('أوامر البث معطّلة لهذه المحطة.')).toBeVisible();
    await page.getByRole('button', { name: 'فتح مراقبة المحطة' }).click();
    await expect(page).toHaveURL(/\/monitor-room\/beirut$/);
    await expect(page.getByRole('combobox', { name: 'المحطة' })).toHaveValue(stationId);
    expect(errors).toEqual([]);
  } finally {
    await page.context().close();
  }
});

test('an authorized manager can choose an administrative graphics status in the task editor', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const title = 'إنجاز اختباري لجسر الجرافيك';
  try {
    const original = await (await page.request.get('/api/v1/data')).json();
    const task = original.collections.tasks[0];
    const taskId: string = task.id;
    const version: number = task.v;
    await page.route('**/api/v1/data', async route => {
      const response = await route.fetch();
      const data = await response.json();
      data.collections.tasks = [{ ...task, d: { ...task.d, title, departmentId: task.d.departmentId || 'newsroom',
        assigneeId: 'usr-6', status: 'COMPLETED', completedAt: '2026-11-30T12:00:00Z', cgOrigin: 'cgDaily',
        cgEvidence: { area: 'urgent', date: '2026-11-30', urgentIds: ['demo-bridge-urgent'], manual: true },
      } }];
      await route.fulfill({ response, json: data });
    });
    await page.route('**/api/v1/cg/work-review/*/reopen', route => route.fulfill({ json: { ok: true } }));
    await page.goto('/tasks/' + taskId);
    await expect(page.getByText(title, { exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: 'تعديل المهمة: ' + title, exact: true }).click();
    const status = page.getByRole('combobox', { name: 'حالة إنجاز الجرافيك' });
    await expect(status).toBeEnabled();
    await status.selectOption('reopen');
    const saveTask = page.getByRole('button', { name: 'حفظ المهمة', exact: true });
    await expect(saveTask).toBeDisabled();
    await page.getByRole('button', { name: 'إلغاء اختيار الحالة' }).click();
    await expect(status).toHaveValue('current');
    await expect(saveTask).toBeEnabled();
    await status.selectOption('reopen');
    await page.getByRole('button', { name: 'تطبيق الحالة' }).click();
    const dialog = page.getByRole('dialog', { name: 'إعادة إنجاز الجرافيك للمراجعة' });
    await dialog.getByLabel('سبب الإعادة').fill('مراجعة السجل التجريبي');
    const request = page.waitForRequest(value => value.url().endsWith('/' + taskId + '/reopen'));
    await dialog.getByRole('button', { name: 'إعادة للمراجعة' }).click();
    expect((await request).postDataJSON()).toEqual({ version, reason: 'مراجعة السجل التجريبي' });
    await expect(page.getByText('أُعيد إنجاز الجرافيك للمراجعة.', { exact: true })).toBeVisible();
  } finally { await close(); }
});

test('Midone CG studio link follows the real media permission of the operator', async ({ browser, request }) => {
  const headers = { 'X-NRCS-Client': 'web' };
  const endpoint = '/api/v1/admin/permissions';
  expect((await request.post('/api/v1/auth/login', { headers, data: { email: 'admin@akhbar.tv', password: DEMO_PASSWORD } })).ok()).toBe(true);
  const read = async () => {
    const response = await request.get(endpoint);
    expect(response.ok()).toBe(true);
    return (await response.json()).data as { version: string; users: { id: string; email: string; customPermissions?: string[] }[] };
  };
  let actorId = '';
  const original = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block',
    beforeNavigate: async page => { await page.addInitScript(() => localStorage.setItem('nrcs-ui-style', 'midone')); },
  });
  const configure = async (page: typeof original.page) => {
    await page.route(/\/api\/v1\/cg(?:\/|$)/, route => route.fulfill({ json: {
      canConfigure: false, canEdit: false, canAir: false,
      stations: [{ id: 'gaza', name: 'غزة', configured: true, allowAir: false, modules: [] }],
    } }));
    await page.goto('/breaking');
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'midone');
    await expect(page.getByRole('heading', { name: 'إدارة الجرافيك', exact: true })).toBeVisible();
  };
  try {
    actorId = (await (await original.page.request.get('/api/v1/auth/me')).json()).user.id;
    await configure(original.page);
    const studio = original.page.getByRole('button', { name: 'استوديو القوالب (OGraf)', exact: true });
    await expect(studio).toBeVisible();
    await studio.click();
    await expect(original.page).toHaveURL('/media/graphics-studio');
  } finally { await original.page.context().close(); }
  const actor = (await read()).users.find(user => user.id === actorId);
  if (!actor) throw new Error('Missing isolated editor fixture');
  const permissions = actor.customPermissions ?? [];
  const save = async (codes: string[]) => {
    const response = await request.put(endpoint, { headers, data: { version: (await read()).version, kind: 'user', id: actorId, permissions: codes } });
    expect(response.ok()).toBe(true);
  };
  await save([...permissions.filter(code => code !== 'media.view' && code !== '!media.view'), '!media.view']);
  try {
    const denied = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block',
      beforeNavigate: async page => { await page.addInitScript(() => localStorage.setItem('nrcs-ui-style', 'midone')); },
    });
    try {
      await configure(denied.page);
      await expect(denied.page.getByRole('button', { name: 'استوديو القوالب (OGraf)', exact: true })).toHaveCount(0, { timeout: 2500 });
      expect(denied.errors).toEqual([]);
    } finally { await denied.page.context().close(); }
  } finally { await save(permissions); }
});

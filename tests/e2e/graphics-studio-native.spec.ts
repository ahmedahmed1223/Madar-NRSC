import { expect, test } from '@playwright/test';
import { clickNav, openNav, signIn } from './helpers';

test('native graphics editor preserves unsaved edits, waits for saves and supports independent approval', async ({ browser }, info) => {
  test.setTimeout(100_000);
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  let author: Awaited<ReturnType<typeof signIn>> | undefined;
  let reviewer: Awaited<ReturnType<typeof signIn>> | undefined;
  let release = () => {};
  try {
    await expect.poll(async () => (await admin.page.request.get('/api/v1/auth/me')).ok()).toBe(true);
    const { collections } = await (await admin.page.request.get('/api/v1/data')).json();
    const accounts = ['usr-2', 'usr-3'].map(id => collections.users.find((row: { id: string }) => row.id === id));
    const updated = await admin.page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: {
      ops: accounts.map((row, i) => ({ c: 'users', id: row.id, op: 'upsert', baseV: row.v,
        d: { ...row.d, stationId: 'gaza', departmentId: 'newsroom', role: 'EDITOR',
          customPermissions: i ? ['media.view', 'media.graphics_approve', 'media.upload', '!media.graphics_design']
            : ['media.view', 'media.graphics_design', '!media.upload'] } })),
    } });
    expect((await updated.json()).results).toMatchObject([{ ok: true }, { ok: true }]);
    author = await signIn(browser, accounts[0].d.email, { serviceWorkers: 'block', viewport: { width: 1366, height: 768 } });
    const { page } = author;
    await expect(page.locator('#login-email')).toBeHidden();
    await page.goto('/media');
    const studioName = 'استوديو الجرافيك';
    const studioLink = page.getByRole('link', { name: studioName, exact: true });
    const rail = page.locator('aside nav');
    const studioButton = rail.getByRole('button', { name: studioName, exact: true });
    await expect(studioLink).toHaveAttribute('href', '/media/graphics-studio');
    await openNav(page, studioName);
    await expect(page).toHaveURL(/\/media\/graphics-studio$/);
    await expect(studioButton).toHaveAttribute('aria-current', 'page');
    await expect(page).toHaveTitle(/^استوديو الجرافيك · مكتبة الوسائط · مدار$/);
    await expect(page.getByRole('heading', { name: studioName, level: 1, exact: true })).toBeVisible();
    await expect(rail.locator('[aria-current="page"]')).toHaveCount(1);
    await expect(studioLink).toHaveAttribute('aria-current', 'page');
    await page.screenshot({ path: info.outputPath('graphics-studio.png'), animations: 'disabled' });
    const title = 'شارة لقاء المراسل';
    const name = page.getByLabel('اسم القالب', { exact: true });
    const back = page.getByRole('link', { name: 'العودة إلى مكتبة الوسائط' });
    await page.getByRole('button', { name: 'مسودة جرافيك جديدة' }).click();
    await name.fill(title);
    await page.getByLabel('اسم الحقل', { exact: true }).fill('اسم المراسل');
    await page.getByRole('button', { name: 'إضافة نص' }).click();
    await page.getByLabel('نص الطبقة', { exact: true }).fill('مباشر');
    const timeline = page.getByRole('region', { name: 'الخط الزمني' });
    await expect(timeline.getByRole('listitem')).toHaveCount(3);
    await page.getByRole('button', { name: 'تكرار الطبقة' }).click();
    await expect(timeline.getByRole('listitem')).toHaveCount(4);
    await page.getByRole('button', { name: 'تراجع', exact: true }).click();
    await expect(timeline.getByRole('listitem')).toHaveCount(3);
    await expect(page.getByRole('button', { name: /^تغيير حجم الطبقة من/ })).toHaveCount(8);
    const trim = timeline.getByRole('slider', { name: /^بداية طبقة/ });
    await trim.press('ArrowRight');
    await expect(trim).toHaveAttribute('aria-valuenow', '100');
    await timeline.getByRole('button', { name: 'تشغيل المعاينة' }).click();
    await timeline.getByRole('button', { name: 'إيقاف المعاينة مؤقتًا' }).click();
    await timeline.scrollIntoViewIfNeeded();
    await page.screenshot({path: test.info().outputPath('studio9.png')});
    // The media library and the studio now have separate collapsible sections.
    await clickNav(page, 'مكتبة الوسائط');
    await page.getByRole('alertdialog').getByRole('button', { name: 'البقاء هنا' }).click();
    await expect(name).toHaveValue(title);
    const waiting = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/graphics-studio/drafts/graphics-*', async route => {
      if (route.request().method() === 'PUT') await waiting;
      await route.continue();
    });
    await page.getByRole('button', { name: 'حفظ المسودة', exact: true }).click();
    await expect(page.getByText('جارٍ حفظ المسودة…')).toBeVisible();
    await back.click();
    await expect(page.getByText('انتظر تأكيد الخادم قبل مغادرة الاستوديو.')).toBeVisible();
    release();
    await expect(page.getByText('حُفظت المسودة في مدار.')).toBeVisible();
    await back.click();
    await expect(page).toHaveURL(/\/media$/);
    await expect(page).toHaveTitle(/^مكتبة الوسائط · مدار$/);
    await expect(studioButton).not.toHaveAttribute('aria-current', 'page');
    await studioLink.click();
    await expect(page).toHaveURL(/\/media\/graphics-studio$/);
    await page.goto('/media/graphics-studio');
    await expect(studioButton).toHaveAttribute('aria-current', 'page');
    const label = title + ' · مراجعة 1';
    await page.getByRole('button', { name: label }).click();
    await expect(name).toHaveValue(title);
    await expect(page.getByLabel('نص الطبقة', { exact: true })).toHaveValue('مباشر');
    const submit = page.getByRole('button', { name: 'إرسال المراجعة المحفوظة للتصديق' });
    await page.route('**/certification-candidates', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      const draftId = route.request().url().split('/').at(-2);
      await route.fulfill({ json: { draftId, revision: 1, state: 'certification_failed' } });
    });
    await submit.click();
    await expect(page.getByText(/فشل التصديق/)).toBeVisible();
    await page.unroute('**/certification-candidates');
    await page.getByRole('button', { name: 'إعادة محاولة التصديق' }).click();
    await expect(page.getByText(/نجح التصديق/)).toBeVisible();
    reviewer = await signIn(browser, accounts[1].d.email, { serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
    const desk = reviewer.page;
    await expect(desk.locator('#login-email')).toBeHidden();
    await desk.getByRole('button', { name: 'فتح القائمة الرئيسية', exact: true }).click();
    await desk.getByRole('group', { name: 'وضع واجهة الجوال' }).getByRole('button', { name: 'مبسّط' }).click();
    await desk.locator('aside nav').getByRole('button', { name: studioName, exact: true }).click();
    await expect(desk).toHaveURL(/\/media\/graphics-studio$/);
    await expect(desk.getByRole('heading', { name: studioName, level: 1, exact: true })).toBeVisible();
    await expect(desk.getByRole('link', { name: studioName, exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(desk.getByRole('button', { name: 'مسودة جرافيك جديدة' })).toHaveCount(0);
    await desk.getByRole('button', { name: label }).click();
    await expect(desk.getByRole('img', { name: 'معاينة ' + title })).toBeVisible();
    await desk.getByRole('button', { name: 'اعتماد القالب بعد الفحص' }).click();
    await desk.getByRole('alertdialog').getByRole('button', { name: 'اعتماد القالب', exact: true }).click();
    await expect(desk.getByRole('link', { name: 'تنزيل حزمة ' + title })).toBeVisible();
    const rehearsalReads: string[] = [];
    desk.on('request', request => {
      if (request.url().includes('/rehearsal/')) rehearsalReads.push(request.method() + ' ' + request.url());
    });
    const library = desk.getByRole('region', { name: 'القوالب المعتمدة' });
    const preview = library.getByRole('button', { name: 'معاينة', exact: true });
    await preview.click();
    const guest = library.getByRole('textbox', { name: /اسم المراسل/ });
    await guest.fill('هالة مراد');
    expect(rehearsalReads).toEqual([]);
    await library.getByRole('button', { name: 'بروفة خارج الهواء' }).click();
    const stage = library.getByRole('region', { name: 'بروفة القالب خارج الهواء' });
    await stage.getByRole('button', { name: 'دخول', exact: true }).click();
    await expect(stage.getByText('هالة مراد')).toBeVisible();
    await guest.fill('ماهر علي');
    await stage.getByRole('button', { name: 'تحديث النص' }).click();
    await expect(stage.getByText('ماهر علي')).toBeVisible();
    await stage.getByRole('button', { name: 'خروج', exact: true }).click();
    await expect(stage.getByText('ماهر علي')).toHaveCount(0);
    expect(rehearsalReads).toEqual([expect.stringMatching(/^GET .*\/library\/[^/]+\/rehearsal\/1$/)]);
    await library.getByRole('button', { name: 'إغلاق المعاينة' }).click();
    await preview.click();
    await expect(guest).toHaveValue('');
    await expect(stage).toHaveCount(0);
    await expect(library.getByRole('button', { name: 'نسخ إلى مسوداتي' })).toHaveCount(0);
    await page.getByRole('button', { name: 'تحديث قائمة الجرافيك' }).click();
    await page.getByRole('button', { name: 'معاينة', exact: true }).click();
    await page.getByRole('button', { name: 'نسخ إلى مسوداتي' }).click();
    await expect(name).toHaveValue('نسخة ' + title);
    await page.getByRole('button', { name: 'حفظ المسودة', exact: true }).click();
    await expect(page.getByRole('button', { name: 'نسخة ' + label })).toBeVisible();
    const copyId = (await (await page.request.get('/api/v1/graphics-studio/drafts')).json()).items
      .find((item: { name: string }) => item.name === 'نسخة ' + title).id;
    const path = '/api/v1/graphics-studio/drafts/' + encodeURIComponent(copyId);
    const copy = await (await page.request.get(path)).json();
    const savedElsewhere = await page.request.put(path, { headers: { 'X-NRCS-Client': 'web' }, data: {
      revision: copy.revision, source: JSON.stringify({ ...JSON.parse(copy.source), name: 'حفظ من جهاز آخر' }),
    } });
    expect(savedElsewhere.status()).toBe(200);
    await name.fill('تعديل متزامن');
    await page.getByRole('button', { name: 'حفظ المسودة', exact: true }).click();
    await expect(page.getByText(/حُفظت مراجعة أحدث/)).toBeVisible();
    await expect(name).toHaveValue('تعديل متزامن');
    await page.getByRole('button', { name: 'حفظ كنسخة', exact: true }).click();
    await expect(name).toHaveValue('نسخة تعديل متزامن');
    expect((await (await page.request.get(path)).json()).name).toBe('حفظ من جهاز آخر');
    expect([...author.errors, ...reviewer.errors]).toEqual([]);
  } finally {
    release();
    await reviewer?.close();
    await author?.close();
    await admin.close();
  }
});

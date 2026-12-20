import { expect, test } from '@playwright/test';
import { openSettingsSection, signIn } from './helpers';

test('daily work comes first and a large editorial queue can be browsed from the dashboard', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const { page } = admin;
  try {
    const data = await (await page.request.get('/api/v1/data')).json();
    const sample = data.collections.news[0].d;
    const title = 'معاينة الطابور: ';
    const ops = Array.from({ length: 12 }, (_, index) => {
      const id = 'dashboard-queue-' + index;
      return { c: 'news', id, op: 'upsert', d: { ...sample, id, title: title + index, status: 'DRAFT', deletedAt: null } };
    });
    const save = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops } });
    expect((await save.json()).results.every((result: { ok: boolean }) => result.ok)).toBe(true);
    await page.goto('/');
    const mine = page.getByTestId('my-work');
    const overview = page.getByRole('region', { name: 'نظرة على العمل' });
    await expect(mine).toBeVisible();
    await expect(overview).toBeVisible();
    if (process.env.UX_DAILY_CAPTURE) await page.screenshot({ path: process.env.UX_DAILY_CAPTURE + '-home-desk.png' });
    const order = await mine.evaluate(element => Boolean(element.compareDocumentPosition(
      document.getElementById('operational-overview-title')!,
    ) & Node.DOCUMENT_POSITION_FOLLOWING));
    expect(order).toBe(true);

    const queue = page.getByRole('region', { name: 'طوابير سير العمل التحريري' });
    const statuses = queue.getByRole('tablist', { name: 'حالة الخبر' });
    await statuses.getByRole('tab', { name: /بانتظار المراجعة/ }).press('Home');
    const drafts = statuses.getByRole('tab', { name: /مسودات/ });
    await expect(drafts).toBeFocused();
    await expect(drafts).toHaveAttribute('aria-selected', 'true');
    const items = queue.getByRole('list', { name: 'مواد الطابور' });
    await expect(items.getByRole('listitem')).toHaveCount(6);
    const first = await items.getByRole('listitem').first().textContent();
    await queue.getByRole('button', { name: 'التالي' }).click();
    await expect(items.getByRole('listitem').first()).not.toHaveText(first);
    await queue.getByRole('button', { name: 'السابق' }).click();
    await expect(items.getByRole('listitem').first()).toHaveText(first);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(queue.getByRole('combobox', { name: 'حالة الخبر' })).toHaveValue('DRAFT');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (process.env.UX_DAILY_CAPTURE) await queue.screenshot({ path: process.env.UX_DAILY_CAPTURE + '-queue-phone.png' });
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (process.env.UX_DAILY_CAPTURE) await queue.screenshot({ path: process.env.UX_DAILY_CAPTURE + '-queue-dark.png', animations: 'disabled' });
    await items.getByRole('button').first().click();
    await expect(page).toHaveURL(/\/news\//);
    expect(admin.errors).toEqual([]);
  } finally { await admin.close(); }
});

test('settings search offers keyboard traversal and opens the selected settings on mobile', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const { page } = admin;
  try {
    await page.goto('/settings');
    await openSettingsSection(page, 'المؤسسة والفريق');
    const search = page.getByRole('searchbox', { name: 'البحث في الإعدادات' });
    await search.fill('المؤسسة');
    if (process.env.UX_DAILY_CAPTURE) await page.screenshot({ path: process.env.UX_DAILY_CAPTURE + '-settings-phone.png' });
    await search.press('ArrowDown');
    const nav = page.getByRole('navigation', { name: 'أقسام الإعدادات' });
    await expect(nav.getByRole('button', { name: 'المؤسسة والفريق', exact: true })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    const stations = nav.getByRole('button', { name: 'المحطات والتكليفات', exact: true });
    await expect(stations).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('');
    const picker = nav.getByRole('combobox', { name: 'قسم الإعدادات' });
    await picker.selectOption('stations');
    const contents = page.getByRole('group', { name: 'محتوى قسم المحطات والتكليفات' });
    await expect(contents).toBeFocused();
    await picker.selectOption('production');
    await expect(page.getByRole('group', { name: 'محتوى قسم قوائم الإنتاج' })).toBeFocused();
    await expect.poll(() => picker.evaluate(node => {
      const box = node.getBoundingClientRect();
      return box.height >= 44 && box.width >= 44 && [box.top + 4, box.bottom - 4].every(y =>
        document.elementFromPoint(box.left + box.width / 2, y) === node);
    })).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(admin.errors).toEqual([]);
  } finally { await admin.close(); }
});

test('a bulletin can be filtered by Arabic title and status, then its story saved with mobile actions', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await page.goto('/bulletins');
    const date = await page.getByLabel('التاريخ', { exact: true }).inputValue();
    const data = await (await page.request.get('/api/v1/data')).json();
    const matchingTitle = 'نشرة إبراهيم المسائية';
    const bulletin = data.collections.bulletins[0].d;
    const ops = [
      { id: 'ux-bulletin-planning', title: matchingTitle, status: 'PLANNING' },
      { id: 'ux-bulletin-done', title: 'نشرة الساحل', status: 'DONE' },
    ].map(entry => ({ c: 'bulletins', id: entry.id, op: 'upsert', d: { ...bulletin, ...entry, date } }));
    const response = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops } });
    expect((await response.json()).results.every((result: { ok: boolean }) => result.ok)).toBe(true);
    await page.reload();
    const filters = page.getByRole('group', { name: 'تصفية نشرات اليوم' });
    await filters.getByRole('searchbox').fill('ابراهيم');
    const open = page.getByRole('button', { name: 'فتح ' + matchingTitle, exact: true });
    await expect(open).toBeVisible();
    await expect(page.getByRole('button', { name: 'فتح نشرة الساحل', exact: true })).toHaveCount(0);
    await filters.getByLabel('حالة النشرة').selectOption('DONE');
    await expect(page.getByText('لا نشرات تطابق البحث والحالة المحددة.')).toBeVisible();
    await filters.getByRole('button', { name: 'مسح التصفية' }).click();
    await expect(open).toBeVisible();
    if (process.env.UX_DAILY_CAPTURE) await page.screenshot({ path: process.env.UX_DAILY_CAPTURE + '-bulletins-phone.png' });
    await open.click();
    await page.getByRole('button', { name: 'قصة جديدة', exact: true }).click();
    await page.getByRole('menuitem', { name: /قراءة/ }).click();
    const form = page.getByTestId('story-editor');
    const actions = form.locator('[data-form-save-bar]');
    await form.locator('#story-slug').fill('قصة من شاشة الجوال');
    await form.locator('#story-script').fill('نص القصة لقراءة المذيع في نشرة المساء من الاستديو.');
    await expect(actions.getByRole('status')).toHaveText('مسودة محفوظة على هذا الجهاز');
    await expect(actions.getByRole('button', { name: 'حفظ', exact: true })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (process.env.UX_DAILY_CAPTURE) await page.screenshot({ path: process.env.UX_DAILY_CAPTURE + '-story-phone.png' });
    await actions.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(form).not.toBeVisible();
    const refreshed = await (await page.request.get('/api/v1/data')).json();
    expect(refreshed.collections.bulletinStories.some((row: { d: { bulletinId: string; slug: string; status: string } }) =>
      row.d.bulletinId === 'ux-bulletin-planning' && row.d.slug === 'قصة من شاشة الجوال' && row.d.status === 'DRAFT',
    )).toBe(true);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('the producer reaches the preparation steps first and saves from the script panel', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'producer@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await page.goto('/episodes');
    await page.getByRole('button', { name: 'فتح مساحة العمل', exact: true }).last().click();
    const steps = page.getByRole('navigation', { name: 'خطوات إعداد الحلقة' });
    const checklist = page.getByRole('region', { name: 'قائمة تحضير الحلقة' });
    const [stepsBox, checklistBox] = await Promise.all([steps.boundingBox(), checklist.boundingBox()]);
    expect(stepsBox!.y).toBeLessThan(checklistBox!.y);
    await steps.getByRole('button', { name: 'سكريبت المقدمة والأوتوكيو' }).click();
    const script = page.getByRole('heading', { name: 'سكريبت المقدمة الترحيبية' });
    await expect(script).toBeInViewport();
    const field = page.getByRole('textbox', { name: 'نص مقدمة الحلقة للمذيع' });
    await field.fill('مقدمة الحلقة محفوظة من شاشة هاتف المنتج.');
    const actions = page.locator('[data-form-save-bar]').filter({ has: page.getByRole('button', { name: 'حفظ السكريبت', exact: true }) });
    await expect(actions.getByRole('status', { name: 'حالة حفظ السكريبت' })).toHaveText('تغييرات غير محفوظة');
    const [scriptBox, followUpBox] = await Promise.all([script.boundingBox(), checklist.boundingBox()]);
    expect(scriptBox!.y).toBeLessThan(followUpBox!.y);
    await actions.getByRole('button', { name: 'حفظ السكريبت', exact: true }).click();
    await expect(actions.getByRole('status')).toHaveText('تم الحفظ على الخادم');
    if (process.env.UX_DAILY_CAPTURE) await page.screenshot({ path: process.env.UX_DAILY_CAPTURE + '-script-phone.png' });
    expect(errors).toEqual([]);
  } finally { await close(); }
});

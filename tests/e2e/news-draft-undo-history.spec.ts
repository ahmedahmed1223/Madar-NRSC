import { expect, test, type Page } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

const web = { 'X-NRCS-Client': 'web' };
const oldTitle = 'عنوان قبل تعديل المسودة';
const currentTitle = 'عنوان المسودة المحفوظ على الخادم';
const unsavedTitle = 'عنوان محلي لم أحفظه بعد';
const loadLabel = 'تحميل هذه النسخة في المحرر (لا تُحفظ حتى تضغط حفظ)';

async function readFixture(page: Page, id: string) {
  const response = await page.request.get('/api/v1/data');
  expect(response.ok()).toBe(true);
  const { collections } = await response.json();
  const row = collections.news.find((record: { id: string }) => record.id === id);
  expect(row).toBeDefined();
  return row;
}

test('news history preserves unsaved typing and loads a clean prior draft without reversing server state', async ({ browser }) => {
  const writer = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 1440, height: 900 } });
  const { page } = writer;
  try {
    const me = await (await page.request.get('/api/v1/auth/me')).json();
    const id = 'news-draft-undo-history';
    const save = async (d: object, baseV?: number) => {
      const response = await page.request.post('/api/v1/data/sync', { headers: web, data: { ops: [{
        c: 'news', id, op: 'upsert', d, baseV,
      }] } });
      expect((await response.json()).results[0]).toMatchObject({ ok: true });
    };
    await save({ id, authorId: me.user.id, title: oldTitle, shortTitle: 'مختصر ثابت', slug: id,
      content: '<p>هذا النص لا يتغيّر.</p>', summary: '', sourceId: '', categoryId: 'cat-1',
      priority: 'NORMAL', status: 'DRAFT', keywords: [] });
    const initial = await readFixture(page, id);
    await save({ ...initial.d, title: currentTitle }, initial.v);
    const before = await readFixture(page, id);

    await page.goto('/news/' + id);
    const title = page.getByLabel(/العنوان الرئيسي للمادة الصحفية/);
    await expect(title).toHaveValue(currentTitle);
    const notices = page.getByRole('button', { name: 'سجل النسخ', exact: true }).filter({ visible: true });
    const dialog = page.getByRole('dialog', { name: 'سجل نسخ الخبر', exact: true });
    const load = dialog.getByRole('button', { name: loadLabel, exact: true });
    const requestWrites: string[] = [];
    page.on('request', request => {
      if (!request.url().includes('/api/v1/') || request.method() !== 'POST') return;
      if (request.url().endsWith('/undo-draft-title') ||
          (request.url().endsWith('/data/sync') && request.postDataJSON()?.ops?.some(
            (op: { c: string; id: string }) => op.c === 'news' && op.id === id))) requestWrites.push(request.url());
    });

    await title.fill(unsavedTitle);
    await notices.click();
    await expect(load).toBeDisabled({ timeout: 1500 });
    await expect(dialog.getByText('احفظ تعديلاتك الحالية أو ألغها قبل تحميل نسخة أقدم.', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(title).toHaveValue(unsavedTitle);
    expect(await readFixture(page, id)).toEqual(before);

    await title.fill(currentTitle);
    await notices.click();
    await expect(load).toBeEnabled();
    await expect(dialog.getByText('التحميل لا يغيّر النسخة المحفوظة ولا ينشر الخبر.', { exact: true })).toBeVisible();
    await load.click();
    await expect(dialog).toBeHidden();
    await expect(title).toHaveValue(oldTitle);
    expect(await readFixture(page, id)).toEqual(before);
    expect(requestWrites).toEqual([]);
  } finally {
    await writer.close();
  }
});

for (const width of [390, 1440]) {
  test(`discards history after close and denied reload at ${width}px`, async ({ browser }) => {
    // Exercise the explicit denied response below, including in WebKit.
    const writer = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width, height: 900 }, serviceWorkers: 'block' });
    const { page } = writer;
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let observed!: () => void;
    const started = new Promise<void>((resolve) => { observed = resolve; });
    const id = `news-history-reload-${width}`;
    try {
      const me = await (await page.request.get('/api/v1/auth/me')).json();
      const save = async (d: object, baseV?: number) => {
        const response = await page.request.post('/api/v1/data/sync', {
          headers: web, data: { ops: [{ c: 'news', id, op: 'upsert', d, baseV }] },
        });
        expect((await response.json()).results[0]).toMatchObject({ ok: true });
      };
      await save({ id, authorId: me.user.id, title: oldTitle, shortTitle: 'مختصر ثابت', slug: id,
        content: '<p>نص ثابت</p>', summary: '', sourceId: '', categoryId: 'cat-1',
        priority: 'NORMAL', status: 'DRAFT', keywords: [] });
      const initial = await readFixture(page, id);
      await save({ ...initial.d, title: currentTitle }, initial.v);
      const before = await readFixture(page, id);
      await page.goto('/news/' + id);
      const title = page.getByLabel(/العنوان الرئيسي للمادة الصحفية/);
      await expect(title).toHaveValue(currentTitle);
      const notices = page.getByRole('button', { name: 'سجل النسخ', exact: true }).filter({ visible: true });
      const disclosure = page.locator('summary').filter({ hasText: 'إجراءات إضافية' });
      const open = async () => {
        if (width === 390 && !await notices.isVisible()) await disclosure.click();
        await notices.click();
      };
      const dialog = page.getByRole('dialog', { name: 'سجل نسخ الخبر', exact: true });
      const load = dialog.getByRole('button', { name: loadLabel, exact: true });
      await open();
      await expect(load).toBeEnabled();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();

      const historyUrl = '/api/v1/history/news/' + id;
      const deniedMessage = 'تغيّر إذنك لقراءة سجل النسخ';
      let reads = 0;
      let writes = 0;
      page.on('request', (req) => {
        if (req.method() === 'POST' && (req.url().endsWith('/undo-draft-title') ||
          (req.url().endsWith('/data/sync') && req.postDataJSON()?.ops?.some(
            (op: { c: string; id: string }) => op.c === 'news' && op.id === id)))) writes++;
      });
      await page.route('**' + historyUrl, async (route) => {
        if (++reads === 1) {
          const response = await route.fetch();
          observed();
          await held;
          await route.fulfill({ response });
          return;
        }
        await route.fulfill({ status: 403, json: { error: deniedMessage } });
      });
      await open();
      await started;
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await open();
      await expect(dialog.getByRole('alert')).toContainText(deniedMessage);
      await expect(load).toHaveCount(0);
      const list = dialog.getByRole('list', { name: 'نسخ الخبر' });
      await expect(list).toHaveCount(0);

      const late = page.waitForResponse((response) => response.url().endsWith(historyUrl) && response.status() === 200);
      release();
      await (await late).finished();
      await expect(dialog.getByRole('alert')).toContainText(deniedMessage);
      await expect(list).toHaveCount(0);
      await expect(load).toHaveCount(0);
      await expect(title).toHaveValue(currentTitle);
      expect(await readFixture(page, id)).toEqual(before);
      expect(writes).toBe(0);
    } finally {
      release();
      await writer.close();
    }
  });
}

for (const width of [390, 1440]) {
  test(`configures and applies a saved draft title restoration at ${width}px`, async ({ browser }) => {
    const administrator = await signIn(browser, 'admin@akhbar.tv', { viewport: { width, height: 900 } });
    const writer = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width, height: 900 } });
    const { page } = writer;
    const previous = oldTitle + ' ' + width;
    const edited = currentTitle + ' ' + width;
    try {
      const settings = administrator.page;
      await openNav(settings, 'الإعدادات');
      await openSettingsSection(settings, 'الأخبار والتحرير');
      const undoSettings = settings.getByRole('group', { name: 'استعادة عنوان مسودة خبر' });
      const windowField = undoSettings.getByRole('spinbutton', { name: 'مهلة الاستعادة بالدقائق' });
      if (width === 390) await expect(windowField).toHaveValue('10');
      await undoSettings.getByRole('checkbox', { name: /السماح لصاحب المسودة/ }).check();
      await windowField.fill(width === 390 ? '20' : '25');
      await settings.getByRole('button', { name: 'حفظ إعدادات التحرير', exact: true }).click();
      await expect.poll(async () =>
        (await (await settings.request.get('/api/v1/data')).json()).collections.settings[0].d.editorialPublishing?.draftTitleUndo
      ).toEqual({ enabled: true, windowMinutes: width === 390 ? 20 : 25 });

      const text = 'يواصل فريق التحرير متابعة العمل ضمن تجربة الحفظ بعد مراجعة البيانات والتحقق من التفاصيل قبل التسليم.';
      await page.goto('/news/new');
      await page.locator('#news-headline-input').fill(previous);
      await page.locator('#news-short-title-input').fill('عنوان مختصر ثابت');
      await page.locator('#news-summary-textarea').fill(text);
      await page.locator('[contenteditable="true"]').first().fill(text);
      const created = page.waitForResponse(response => response.url().endsWith('/api/v1/data/sync') &&
        response.request().method() === 'POST' && response.request().postDataJSON()?.ops?.some(
          (op: { c: string; d?: { title?: string } }) => op.c === 'news' && op.d?.title === previous));
      await page.getByRole('button', { name: 'حفظ كمسودة', exact: true }).click();
      const createdResult = (await (await created).json()).results[0];
      expect(createdResult).toMatchObject({ ok: true });
      const id: string = createdResult.row.id;
      await expect(page).toHaveURL(url => url.pathname === '/news/' + id);
      const before = await readFixture(page, id);
      const title = page.getByLabel(/العنوان الرئيسي للمادة الصحفية/);
      await expect(title).toHaveValue(previous);
      await title.fill(edited);
      await page.getByRole('button', { name: 'حفظ التغييرات', exact: true }).click();
      await expect.poll(async () => (await readFixture(page, id)).d.title).toBe(edited);
      const saved = await readFixture(page, id);
      expect(saved.v).toBe(before.v + 1);
      expect(saved.d.slug).not.toBe(before.d.slug);
      await expect(title).toHaveValue(edited);
      const dialog = page.getByRole('dialog', { name: 'سجل نسخ الخبر', exact: true });
      const openHistory = page.getByRole('button', { name: 'سجل النسخ', exact: true }).filter({ visible: true });
      if (width === 390 && !await openHistory.isVisible())
        await page.locator('summary').filter({ hasText: 'إجراءات إضافية' }).click();
      await openHistory.click();
      await dialog.getByRole('button', { name: 'مراجعة استعادة العنوان', exact: true }).click();
      const review = dialog.getByRole('region', { name: 'استعادة عنوان المسودة' });
      await expect(review.getByText(previous, { exact: true })).toBeVisible();
      await expect(review.getByText(edited, { exact: true })).toBeVisible();
      expect(await readFixture(page, id)).toEqual(saved);

      const confirm = review.getByRole('button', { name: 'تأكيد استعادة العنوان', exact: true });
      await expect(confirm).toBeEnabled();
      await confirm.focus();
      await confirm.press('Enter');
      await expect(dialog).toBeHidden();
      await expect(title).toHaveValue(previous);
      const restored = await readFixture(page, id);
      expect(restored.v).toBe(saved.v + 1);
      expect(restored.d).toMatchObject({ status: 'DRAFT', title: previous, slug: before.d.slug, content: saved.d.content });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally {
      await Promise.all([administrator.close(), writer.close()]);
    }
  });
}

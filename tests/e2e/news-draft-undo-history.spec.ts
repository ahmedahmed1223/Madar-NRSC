import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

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
    await page.context().close();
  }
});

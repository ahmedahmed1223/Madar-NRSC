import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const syncPath = '**/api/v1/data/sync';
const web = { 'X-NRCS-Client': 'web' };
type Row = { id: string; v: number; d: Record<string, unknown> };
type Operation = { id: string; c: string; d?: Row['d'] };
const getSnapshot = async (page: Page) => {
  const reply = await page.request.get('/api/v1/data');
  expect(reply.ok()).toBe(true);
  return await reply.json() as { rev: number; dbId: string; collections: Record<string, Row[]> };
};

test('the full newsroom form focuses and describes the first invalid headline or body in either editing mode', async ({ browser }, info) => {
  const { page } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    let writes = 0;
    await page.route(syncPath, route => {
      if ((route.request().postDataJSON()?.ops as Operation[] | undefined)?.some(op => op.c === 'news')) {
        writes++;
        return route.abort();
      }
      return route.continue();
    });
    await page.goto('/news/new');
    const title = page.locator('#news-headline-input');
    const text = page.getByRole('textbox', { name: 'محتوى الخبر', exact: true });
    await text.press('Control+Enter');
    const titleProblem = await page.locator('#news-content-error').textContent();
    expect(titleProblem).toContain('اكتب عنواناً فعلياً');
    await expect(title).toBeFocused();
    await expect(title).toHaveAttribute('aria-invalid', 'true');
    await expect(title).toHaveAccessibleDescription(titleProblem!);

    await title.fill('عنوان بروفة صالح للإرسال');
    await title.press('Control+Enter');
    const bodyProblem = await page.locator('#news-content-error').textContent();
    expect(bodyProblem).toContain('نص الخبر فارغ');
    await expect(text).toBeFocused();
    await expect(text).toHaveAttribute('aria-invalid', 'true', { timeout: 2500 });
    await expect(text).toHaveAccessibleDescription(bodyProblem!);
    await page.locator('#news-content-error').scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('w06-body-error-390.png') });

    await page.getByRole('button', { name: 'عرض وتحرير شيفرة HTML', exact: true }).press('Enter');
    await expect(page.getByRole('button', { name: 'العودة إلى المحرر المرئي', exact: true }))
      .toHaveAttribute('aria-pressed', 'true', { timeout: 4_000 });
    const html = page.getByRole('textbox', { name: 'شيفرة HTML لمحتوى الخبر', exact: true });
    await html.press('Control+Enter');
    await expect(html).toBeFocused();
    await expect(html).toHaveAttribute('aria-invalid', 'true');
    await expect(html).toHaveAccessibleDescription(bodyProblem!);
    await html.fill('<p>أضيف النص إلى المسودة دون إرسال أو نشر.</p>');
    await expect(html).not.toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#news-content-error')).toHaveCount(0);
    expect(writes).toBe(0);
  } finally { await page.context().close(); }
});

test('rejected newsroom Ctrl+S keeps the edited full form and its local recovery without server mutation', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const id = 'news-w06-rejected-key';
    const me = (await (await page.request.get('/api/v1/auth/me')).json()).user;
    const initial = await getSnapshot(page);
    const reply = await page.request.post('/api/v1/data/sync', { headers: web, data: { ops: [{
      c: 'news', id, op: 'upsert', d: { ...initial.collections.news[0].d, id, authorId: me.id, status: 'DRAFT',
        title: 'خبر ببيانات الخادم الأصلية', content: '<p>النص الأصلي</p>', deletedAt: undefined, embargoUntil: undefined,
        isBreaking: false, workflowLogs: [] },
    }] } });
    expect((await reply.json()).results[0]).toMatchObject({ ok: true });
    const data = await getSnapshot(page);
    const row = data.collections.news.find(item => item.id === id)!;
    const titleCopy = 'مسودة خبر لم تُحفظ لدى الخادم';
    const bodyCopy = 'محتوى يبقى بعد رفض اختصار الحفظ';
    const attempts: Operation[] = [];
    await page.route(syncPath, route => {
      const ops = route.request().postDataJSON()?.ops as Operation[];
      const request = ops?.find(op => op.c === 'news' && op.id === id && op.d?.title === titleCopy);
      if (!request) return route.continue();
      attempts.push(request);
      return route.fulfill({ json: { dbId: data.dbId, rev: data.rev, results: ops.map(op => ({
        c: op.c, id: op.id, ok: false, code: 'CONFLICT', message: 'رفض الحفظ في الاختبار', current: row,
      })) } });
    });
    await page.goto('/news/' + id);
    const title = page.locator('#news-headline-input');
    const content = page.getByRole('textbox', { name: 'محتوى الخبر', exact: true });
    await expect(title).toBeEditable();
    await title.fill(titleCopy);
    await content.fill(bodyCopy);
    await content.press('Control+s');
    await expect(page.getByRole('status', { name: 'حالة حفظ الخبر' })).toContainText('تعذر الحفظ؛ تعديلاتك باقية في المحرر');
    expect(attempts).toHaveLength(1);
    expect(attempts[0].d?.content).toContain(bodyCopy);
    await expect(title).toHaveValue(titleCopy);
    await expect(content).toHaveText(bodyCopy);
    expect(new URL(page.url()).pathname).toBe('/news/' + id);
    const draft = await page.evaluate(key => JSON.parse(localStorage.getItem(key) || 'null'),
      'nrcs_record_draft:' + JSON.stringify([data.dbId, me.id, id]));
    expect(draft).toMatchObject({ title: titleCopy, content: expect.stringContaining(bodyCopy) });
    const unchanged = (await getSnapshot(page)).collections.news.find(item => item.id === id)!;
    expect(unchanged.v).toBe(row.v);
    expect(unchanged.d).toMatchObject({ title: row.d.title, content: row.d.content, status: 'DRAFT' });
  } finally { await close(); }
});

test('the episode-linked assignment Ctrl+S preserves the form after refusal and saves one linked task on retry', async ({ browser }) => {
  const { page } = await signIn(browser, 'producer@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const data = await getSnapshot(page);
    const episode = data.collections.episodes.find(row => !row.d.deletedAt)!;
    const member = data.collections.users.find(row => row.d.email === 'journalist@akhbar.tv')!;
    const titleCopy = 'تكليف البروفة المرتبط بحلقة';
    const delivery = '2036-06-15T09:00';
    let refused = true;
    const attempts: Operation[] = [];
    await page.route(syncPath, route => {
      const ops = route.request().postDataJSON()?.ops as Operation[];
      const request = ops?.find(op => op.c === 'tasks' && op.d?.title === titleCopy);
      if (!request) return route.continue();
      attempts.push(request);
      if (!refused) return route.continue();
      return route.fulfill({ json: { dbId: data.dbId, rev: data.rev, results: ops.map(op => ({
        c: op.c, id: op.id, ok: false, code: 'FORBIDDEN', message: 'تعذر حفظ التكليف في الاختبار',
      })) } });
    });
    await page.goto('/episodes/' + episode.id);
    await page.getByRole('button', { name: 'تكليف متابعة الحلقة', exact: true }).click();
    const form = page.locator('#form-page-root');
    const title = form.getByLabel('عنوان التكليف', { exact: true });
    const select = form.getByRole('combobox', { name: 'المسؤول عن التكليف', exact: true });
    const due = form.getByLabel('موعد التسليم', { exact: true });
    await title.fill(titleCopy);
    await select.selectOption(member.id);
    await due.fill(delivery);
    await title.press('Control+s');
    await expect(form.getByRole('alert')).toContainText('تعذر حفظ التكليف في الاختبار');
    await expect(title).toHaveValue(titleCopy);
    await expect(select).toHaveValue(member.id);
    await expect(due).toHaveValue(delivery);
    const tasks = async () => (await getSnapshot(page)).collections.tasks.filter(row => row.d.title === titleCopy);
    expect(await tasks()).toHaveLength(0);
    expect(attempts).toHaveLength(1);
    refused = false;
    await title.press('Control+s');
    await expect(title).toHaveCount(0);
    const [saved] = await tasks();
    expect(await tasks()).toHaveLength(1);
    expect(saved).toMatchObject({ id: attempts[0].id, d: { relatedEntityType: 'EPISODE', relatedEntityId: episode.id, assigneeId: member.id } });
    expect(attempts.map(op => op.id)).toEqual([saved.id, saved.id]);
    const unchanged = (await getSnapshot(page)).collections.episodes.find(item => item.id === episode.id)!;
    expect(unchanged.v).toBe(episode.v);
  } finally { await page.context().close(); }
});

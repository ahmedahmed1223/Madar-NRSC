import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

async function openField(page: Page, title: string, body: string) {
  await page.goto('/news/new?breaking=1');
  const quick = page.getByRole('form', { name: 'خبر عاجل', exact: true });
  const headline = quick.getByLabel('العنوان', { exact: true });
  const place = quick.getByLabel('المكان', { exact: true });
  const line = quick.getByLabel('سطر واحد', { exact: true });
  await headline.fill(title);
  await line.fill(body);
  await headline.press('Enter');
  await expect(place).toBeFocused();
  await place.press('Enter');
  await expect(line).toBeFocused();
  await expect(line).toHaveValue(body);
  return { quick, line, send: quick.getByRole('button', { name: 'إرسال العاجل للمراجعة' }) };
}

test('an acknowledged field report preserves newer writing across reload without truncating at 400', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'reporter@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const title = 'تقرير التعديل أثناء الإرسال ' + Date.now();
  const original = 'تقرير من الميدان عن عمل فرق الإنقاذ في الموقع. '.repeat(11).trim();
  const latest = original + ' تحديث لم يؤكده الخادم بعد.';
  try {
    const { line, quick, send } = await openField(page, title, original);
    let requests = 0;
    await page.route('**/api/v1/data/sync', async route => {
      if (route.request().postDataJSON().ops.some((op: { c: string }) => op.c === 'news')) {
        requests++;
        await waiting;
      }
      await route.continue();
    });
    await send.click();
    await expect.poll(() => requests).toBe(1);
    await line.fill(latest);
    release();
    await expect(quick.getByRole('status').filter({ hasText: 'بقيت تعديلاتك الأحدث' })).toBeVisible();
    await expect(line).toHaveValue(latest);
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    expect(collections.news.filter((row: any) => row.d.title === title).map((row: any) => row.d.summary)).toEqual([original]);
    page.removeAllListeners('dialog');
    page.on('dialog', dialog => void dialog.accept());
    await page.reload();
    await expect(line).toHaveValue(latest);
  } finally {
    release();
    await close();
  }
});

test('a field report stays editable after server refusal and clears only after successful retry', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'reporter@akhbar.tv', { serviceWorkers: 'block' });
  const title = 'عاجل عند رفض الحفظ ' + Date.now();
  const body = 'تصريح المراسل محفوظ في المسودة';
  try {
    const { line, quick, send } = await openField(page, title, body);
    const data = await (await page.request.get('/api/v1/data')).json();
    let rejectedId = '';
    await page.route('**/api/v1/data/sync', async route => {
      const { ops } = route.request().postDataJSON();
      if (!ops.some((op: any) => op.c === 'news')) return route.continue();
      rejectedId = ops.find((op: { c: string }) => op.c === 'news').id;
      await route.fulfill({ json: { rev: data.rev, dbId: data.dbId, results: ops.map((op: any) => ({
        c: op.c, id: op.id, ok: false, code: 'INVALID', message: 'تعذّر قبول البلاغ التجريبي',
      })) } });
    });
    await send.click();
    await expect(quick.getByRole('alert').filter({ hasText: 'تعذّر قبول البلاغ التجريبي' })).toBeVisible();
    await expect(line).toHaveValue(body);
    const stored = () => page.evaluate(text => Object.values(localStorage).some(raw => raw.includes('"fieldLine":"' + text + '"')), body);
    await expect.poll(stored).toBe(true);
    await page.unroute('**/api/v1/data/sync');
    await send.click();
    await expect(quick).toHaveCount(0);
    await expect.poll(stored).toBe(false);
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    expect(collections.news.filter((row: any) => row.d.title === title).map((row: any) => row.id)).toEqual([rejectedId]);
  } finally { await close(); }
});

test('an offline submission stays pending and keeps later edits when sync resumes', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'reporter@akhbar.tv', { serviceWorkers: 'block' });
  const title = 'عاجل مؤجل للمزامنة ' + Date.now();
  const original = 'النسخة المرسلة للمراجعة';
  const changed = original + ' مع إضافة لاحقة';
  try {
    const { quick, send, line } = await openField(page, title, original);
    await page.context().setOffline(true);
    await send.click();
    await expect(quick.getByRole('button', { name: 'بانتظار التأكيد' })).toBeDisabled();
    await line.fill(changed);
    await page.context().setOffline(false);
    await expect(quick.getByRole('status').filter({ hasText: 'بقيت تعديلاتك الأحدث' })).toBeVisible({ timeout: 20000 });
    await expect(line).toHaveValue(changed);
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    expect(collections.news.filter((row: any) => row.d.title === title).map((row: any) => row.d.summary)).toEqual([original]);
  } finally {
    await page.context().setOffline(false);
    await close();
  }
});

test('switching to the full editor while queued retains both drafts and the pending receipt', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block' });
  const title = 'انتقال بعد الإرسال المعلّق ' + Date.now();
  const body = 'أول سطر أُرسل لمراجعة الديسك';
  const revised = body + ' وتحديث بعد الإرسال';
  const fullCopy = 'متابعة مستقلة في المحرر الكامل';
  try {
    const { quick, line, send } = await openField(page, title, body);
    const editor = page.locator('#news-body-editor [contenteditable=true]');
    await page.context().setOffline(true);
    await send.click();
    const pending = quick.getByRole('button', { name: 'بانتظار التأكيد' });
    await expect(pending).toBeDisabled();
    await line.fill(revised);
    await quick.getByRole('button', { name: 'المحرر الكامل' }).click();
    await editor.fill(fullCopy);
    await page.getByRole('button', { name: 'نموذج العاجل الميداني', exact: true }).click();
    await expect(pending).toBeDisabled();
    await expect(line).toHaveValue(revised);
    await page.context().setOffline(false);
    await expect(quick.getByRole('status').filter({ hasText: 'بقيت تعديلاتك الأحدث' })).toBeVisible({ timeout: 20000 });
    await expect(line).toHaveValue(revised);
    await quick.getByRole('button', { name: 'المحرر الكامل' }).click();
    await expect(editor).toHaveText(fullCopy);
  } finally {
    await page.context().setOffline(false);
    await close();
  }
});

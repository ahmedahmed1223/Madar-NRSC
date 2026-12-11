import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('inserts before an anchored graphics row and keeps edits off the published output', async ({ browser }, info) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const urgent = [{ id: 'u1', title: 'عاجل أول', enabled: true, state: 'saved' }, { id: 'u2', title: 'عاجل أخير', enabled: true, state: 'saved' }];
  const bulletin = ['موجز أول', 'موجز أخير'].map((title, i) => ({ id: 'b' + i, values: { Title: title }, media: [], skipped: false }));
  const headlines = ['شريط أول', 'شريط أخير'];
  const fields = [{ name: 'Title', label: 'العنوان', kind: 'text', required: true }];
  const commands: string[] = [];
  let urgentRevision = 7;
  const draft = () => ({ state: 'editing', draft: { revision: 'draft-' + headlines.length, canInsert: true,
    canManage: false, sharedDraftKey: 'shared-draft', items: headlines, maxItems: 5 } });
  const bulletinEditor = () => ({ id: 'bulletin-1', name: 'الموجز التجريبي', design: 'تصميم تجريبي', revision: bulletin.length + 3,
    rows: bulletin, page: 0, pageCount: 1, total: bulletin.length, fields, canInsert: true, onAir: false });
  try {
    await page.route(/\/api\/v1\/cg(?:\/|$)/, async route => {
      const url = new URL(route.request().url());
      const path = url.pathname.replace(/^\/api\/v1\/cg(?:\/gaza)?/, '');
      const body = route.request().method() === 'POST' ? route.request().postDataJSON() : null;
      if (body) commands.push(path + '/' + body.action);
      switch (path) {
        case '': return route.fulfill({ json: { canEdit: true, canAir: false, stations: [
          { id: 'gaza', name: 'غزة', configured: true, allowAir: false, modules: ['urgent', 'bulletins', 'ticker'] },
        ] } });
        case '/urgent':
          if (body) {
            expect(body).toEqual({ action: 'insert', id: 'u2', revision: 7, row: { enabled: true, values: { Title: 'عاجل وسط' } } });
            urgent.splice(1, 0, { id: 'u3', title: body.row.values.Title, enabled: true, state: 'saved' });
            return route.fulfill({ json: { id: 'u3', revision: ++urgentRevision } });
          }
          return route.fulfill({ json: { items: urgent, revision: urgentRevision, page: 0, pageCount: 1, total: urgent.length, fields, canInsert: true } });
        case '/bulletins':
          return route.fulfill({ json: { items: [{ id: 'bulletin-1', title: 'الموجز التجريبي' }], page: 0, pageCount: 1, total: 1 } });
        case '/bulletins/bulletin-1/editor': return route.fulfill({ json: bulletinEditor() });
        case '/bulletins/editor':
          expect(body).toMatchObject({ action: 'insert', id: 'bulletin-1', rowId: 'b1', revision: 5, page: 0, values: { Title: 'موجز وسط' } });
          bulletin.splice(1, 0, { id: 'b2', values: body.values, media: [], skipped: false });
          return route.fulfill({ json: bulletinEditor() });
        case '/ticker':
          if (body) {
            expect(body).toEqual({ action: 'insert', index: 1, revision: 'draft-2', text: 'شريط وسط', review: 'shared-draft' });
            headlines.splice(1, 0, body.text);
          }
          return route.fulfill({ json: draft() });
        case '/ticker/published':
          return route.fulfill({ json: { items: [{ title: 'نص منشور مستقل' }], page: 0, pageCount: 1, total: 1 } });
        default:
          return body ? route.fulfill({ status: 405, json: { error: 'Unexpected graphics command' } }) : route.fulfill({ json: {} });
      }
    });
    await page.goto('/breaking');
    await page.getByRole('button', { name: 'إدراج عاجل قبل عاجل أخير', exact: true }).click();
    const urgentEditor = page.getByRole('form', { name: /إدراج عاجل قبل/ });
    await urgentEditor.getByRole('textbox', { name: 'العنوان', exact: true }).fill('عاجل وسط');
    await page.evaluate(() => document.fonts.ready);
    await urgentEditor.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('madar-graphics-mobile.png') });
    await urgentEditor.getByRole('button', { name: 'إلغاء', exact: true }).click();
    expect(commands).toEqual([]);
    await page.getByRole('button', { name: 'إدراج عاجل قبل عاجل أخير', exact: true }).click();
    await urgentEditor.getByRole('textbox', { name: 'العنوان', exact: true }).fill('عاجل وسط');
    await urgentEditor.getByRole('button', { name: 'حفظ العاجل', exact: true }).click();
    await expect(page.getByRole('table', { name: 'جدول العواجل' }).getByRole('heading')).toHaveText(['عاجل أول', 'عاجل وسط', 'عاجل أخير']);

    await page.getByRole('tab', { name: 'الموجز', exact: true }).click();
    await page.getByRole('button', { name: 'فتح الموجز التجريبي', exact: true }).click();
    await page.getByRole('button', { name: 'إدراج قبل صف الموجز 2', exact: true }).click();
    const bulletinForm = page.getByRole('form', { name: 'إدراج قبل صف الموجز 2' });
    await bulletinForm.getByRole('textbox', { name: 'العنوان', exact: true }).fill('موجز وسط');
    await bulletinForm.getByRole('button', { name: 'حفظ الصف', exact: true }).click();
    await expect(page.locator('article dd')).toHaveText(['موجز أول', 'موجز وسط', 'موجز أخير']);

    await page.getByRole('tab', { name: 'شريط الأخبار', exact: true }).click();
    await page.getByRole('button', { name: 'إدراج قبل خبر الشريط 2', exact: true }).click();
    const tickerForm = page.getByRole('form', { name: 'إدراج خبر قبل العنوان 2' });
    await tickerForm.getByRole('textbox', { name: 'نص الخبر', exact: true }).fill('شريط وسط');
    await tickerForm.getByRole('button', { name: 'حفظ الخبر', exact: true }).click();
    await expect(page.locator('ol bdi')).toHaveText(['شريط أول', 'شريط وسط', 'شريط أخير', 'نص منشور مستقل']);
    expect(commands).toEqual(['/urgent/insert', '/bulletins/editor/insert', '/ticker/insert']);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('tab', { name: 'العواجل', exact: true }).click();
    await expect(page.getByRole('table', { name: 'جدول العواجل' })).toBeVisible();
    await page.getByRole('button', { name: 'إدراج عاجل قبل عاجل وسط', exact: true }).focus();
    await page.screenshot({ path: info.outputPath('madar-graphics-desktop.png') });
    expect(errors).toEqual([]);
  } finally { await close(); }
});

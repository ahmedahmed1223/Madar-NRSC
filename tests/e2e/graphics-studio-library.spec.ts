import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('private graphic designs can be paged, found, starred, copied and restored on mobile', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
    serviceWorkers: 'block', viewport: { width: 390, height: 844 },
  });
  try {
    const root = '/api/v1/graphics-studio/drafts';
    const name = 'تعريف الضيف';
    for (let i = 0; i < 13; i++) {
      const source = JSON.stringify({ name: i === 0 ? name : 'عنوان ' + i, schemaVersion: 1, aspectRatio: '16:9',
        layers: [{ id: 'shape', kind: 'shape', color: '#ffffff', width: 320, height: 48, x: 10, y: 20, startMs: 0, endMs: 1000 }] });
      const response = await page.request.put(root + '/browser-' + i, {
        headers: { 'X-NRCS-Client': 'web' }, data: { revision: 0, source },
      });
      expect(response.status()).toBe(200);
    }
    await page.goto('/media/graphics-studio');
    const drafts = page.getByRole('region', { name: 'مسوداتي في الجرافيك' });
    const button = (name: string) => drafts.getByRole('button', { name, exact: true });
    const label = name + ' · مراجعة 1';
    await button('التالي').click();
    await expect(button(label)).toBeVisible();
    await button('إضافة إلى المفضلة · ' + name).click();
    await expect(button('إزالة من المفضلة · ' + name)).toBeVisible();
    await button('المفضلة').click();
    await expect(drafts.getByRole('listitem')).toHaveCount(1);
    await button('تكرار').click();
    await expect(button('نسخة ' + label)).toBeVisible();
    const search = drafts.getByRole('searchbox');
    await search.fill('نسخة');
    await expect(drafts.getByRole('listitem')).toHaveCount(1);
    await button('نقل إلى السلة').click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'نقل إلى السلة' }).click();
    await expect(drafts.getByRole('listitem')).toHaveCount(0);
    await drafts.getByLabel('مجلد المسودات').selectOption('trash');
    await button('استعادة').click();
    await expect(search).toHaveValue('');
    await expect(button('نسخة ' + label)).toBeEnabled();
    await expect(drafts.evaluate(el => el.scrollWidth - el.clientWidth)).resolves.toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('compares renamed approvals by stable identity even after the first revision is archived', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const headers = { 'X-NRCS-Client': 'web' };
    const root = '/api/v1/graphics-studio/drafts';
    const owner = (await (await page.request.get('/api/v1/auth/me')).json()).user.id;
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const row = collections.users.find((item: { id: string }) => item.id === owner);
    const account = await page.request.post('/api/v1/data/sync', { headers, data: {
      ops: [{ c: 'users', id: owner, op: 'upsert', baseV: row.v, d: { ...row.d, stationId: 'gaza', departmentId: 'newsroom' } }],
    } });
    expect((await account.json()).results[0].ok).toBe(true);
    const settings = await page.request.put('/api/v1/graphics-studio/settings', { headers,
      data: { revision: 0, requireIndependentReview: false } });
    expect(settings.status()).toBe(200);
    for (const revision of [1, 2]) {
      const name = revision === 1 ? 'شارة الضيف' : 'تعريف المراسل';
      const source = JSON.stringify({ name, schemaVersion: 1, aspectRatio: '16:9',
        layers: [{ id: 'text', kind: 'text', color: '#ffffff', width: 320, height: 48, x: 10, y: 20, startMs: 0, endMs: 1000,
          value: name, field: revision === 1 ? 'guest' : 'reporter', alignment: 'right', direction: 'rtl', fontSize: 32 }] });
      const path = root + '/compare';
      expect((await page.request.put(path, { headers, data: { revision: revision - 1, source } })).status()).toBe(200);
      const staged = await page.request.post(path + '/certification-candidates', { headers, data: { revision } });
      expect(staged.status()).toBe(201);
      const id = (await staged.json()).id;
      const review = root + '/review/' + owner + '/' + id;
      const { packageSha256 } = await (await page.request.get(review)).json();
      expect((await page.request.post(review, { headers, data: { revision, packageSha256 } })).status()).toBe(200);
      if (revision === 1) expect((await page.request.post(root + '/library/' + id + '/manage',
        { headers, data: { revision, action: 'archive' } })).status()).toBe(200);
    }
    await page.goto('/media/graphics-studio');
    const library = page.getByRole('region', { name: 'القوالب المعتمدة' });
    await library.getByRole('button', { name: 'مقارنة المراجعات' }).click();
    const comparison = library.getByRole('region', { name: 'فروق المراجعات' });
    await expect(comparison).toContainText('محذوف · guest');
    await expect(comparison).toContainText('مضاف · reporter');
    await expect(comparison.getByRole('img')).toHaveCount(2);
    await library.getByText('هوية القسم وقوالب البداية').click();
    const picker = library.getByLabel('إضافة قالب لهوية القسم');
    await picker.selectOption({ index: 1 });
    await library.getByRole('button', { name: 'حفظ هوية القسم' }).click();
    await page.getByRole('alertdialog', { name: 'حفظ هوية القسم' }).getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(library.getByText('حُفظت هوية القسم.')).toBeVisible();
    await page.reload();
    await library.getByText('هوية القسم وقوالب البداية').click();
    await library.getByRole('button', { name: 'مسودة بألوان القسم' }).click();
    await expect(page.getByLabel('اسم القالب', { exact: true })).toHaveValue('نسخة تعريف المراسل');
    expect(errors).toEqual([]);
  } finally { await close(); }
});

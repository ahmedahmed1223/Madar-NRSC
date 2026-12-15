import { expect, test } from '@playwright/test';
import { openBulletinTools, openNav, signIn } from './helpers';

test('rejected story save keeps script open', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'producer@akhbar.tv', { serviceWorkers: 'block' });
  const data = await (await page.request.get('/api/v1/data')).json();
  const row = data.collections.bulletins[0];
  const story = data.collections.bulletinStories.find((r: any) => r.d.bulletinId === row.id);
  await openNav(page, 'النشرات');
  await page.getByLabel('التاريخ', { exact: true }).fill(row.d.date);
  await page.getByRole('button', { name: `فتح ${row.d.title}`, exact: true }).click();
  await page.getByRole('button', { name: `فتح ${story.d.slug}`, exact: true }).click();
  const form = page.getByTestId('story-editor');
  await form.locator('textarea').first().fill('نص معدل يبقى عند رفض الحفظ');
  const latest = { ...story, v: story.v + 1, d: { ...story.d, script: 'نص الزميل المحفوظ على الخادم' } };
  await page.route('**/api/v1/data/sync', async route => {
    const ops = route.request().postDataJSON().ops;
    if (!ops.some((op: any) => op.c === 'bulletinStories')) return route.continue();
    await route.fulfill({ json: { rev: data.rev, results: ops.map((op: any) => ({ c: op.c, id: op.id, ok: false, code: 'CONFLICT', message: 'رفض قصة للاختبار', current: latest })) } });
  });
  await form.getByRole('button', { name: 'حفظ', exact: true }).click();
  await expect(form.locator('textarea').first()).toHaveValue('نص معدل يبقى عند رفض الحفظ');
  await expect(form.getByRole('alert')).toContainText('رفض قصة للاختبار');
  await expect(form.getByRole('region', { name: 'أحدث نسخة محفوظة' })).toContainText('نص الزميل المحفوظ على الخادم');
  await page.unroute('**/api/v1/data/sync');
  await form.getByRole('button', { name: 'إغلاق', exact: true }).click();
  await close();
});

test('rejected bulletin metadata keeps fields open and retry saves on the server', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'producer@akhbar.tv', { serviceWorkers: 'block' });
  const data = await (await page.request.get('/api/v1/data')).json();
  const row = data.collections.bulletins.find((r: any) => r.d.title.startsWith('نشرة الثامنة'));
  await openNav(page, 'النشرات');
  await page.getByLabel('التاريخ', { exact: true }).fill(row.d.date);
  await page.locator('button[aria-label^="فتح نشرة الثامنة"]').first().click();
  await openBulletinTools(page);
  await page.getByRole('button', { name: 'تعديل النشرة', exact: true }).click();
  const form = page.locator('#form-page-root');
  const title = `${row.d.title} (تعديل محفوظ بعد إعادة المحاولة)`;
  await form.getByLabel('العنوان', { exact: true }).fill(title);
  await page.route('**/api/v1/data/sync', async route => {
    const body = route.request().postDataJSON();
    if (!body.ops.some((op: any) => op.c === 'bulletins')) return route.continue();
    await route.fulfill({ json: { rev: data.rev, results: body.ops.map((op: any) => ({ c: op.c, id: op.id, ok: false, code: 'CONFLICT', message: 'رفض حفظ النشرة للاختبار', current: row })) } });
  });
  await form.getByRole('button', { name: 'حفظ', exact: true }).click();
  await expect(form.getByLabel('العنوان', { exact: true })).toHaveValue(title);
  await expect(form.getByRole('alert')).toBeVisible();
  await expect(page.getByText('حُفظت بيانات النشرة', { exact: true })).not.toBeVisible();
  await page.unroute('**/api/v1/data/sync');
  await form.getByRole('button', { name: 'حفظ', exact: true }).click();
  await expect(page.getByText('حُفظت بيانات النشرة', { exact: true })).toBeVisible();
  await expect.poll(async () => {
    const saved = await (await page.request.get('/api/v1/data')).json();
    return saved.collections.bulletins.find((r: any) => r.id === row.id).d.title;
  }).toBe(title);
  await close();
});

for (const collection of ['bulletinFormats', 'bulletinStories']) {
  test(`rejected ${collection} write does not announce success`, async ({ browser }) => {
    const { page, close } = await signIn(browser, 'producer@akhbar.tv', { serviceWorkers: 'block' });
    let data = await (await page.request.get('/api/v1/data')).json();
    const news = data.collections.news.find((item: { id: string }) => item.id === 'nws-1')?.d;
    let row = data.collections.bulletins[0];
    if (collection === 'bulletinStories') {
      expect(news?.status).toMatch(/^(APPROVED|PUBLISHED)$/);
      // The demo bulletin already contains the existing approved newsroom stories.
      // Use a separate empty bulletin so this known source remains eligible.
      const id = 'bul-save-confirmation-' + Date.now();
      const now = new Date().toISOString();
      const created = await page.request.post('/api/v1/data/sync', {
        headers: { 'X-NRCS-Client': 'web' },
        data: { ops: [{ c: 'bulletins', op: 'upsert', id, d: {
          id, title: 'نشرة بروفة تأكيد إضافة الخبر', kind: 'MAIN', date: row.d.date, startTime: '10:00',
          plannedSeconds: 1200, anchors: [], status: 'PLANNING', editorId: 'usr-2', createdAt: now, updatedAt: now,
        } }] },
      });
      expect((await created.json()).results[0]).toMatchObject({ ok: true });
      data = await (await page.request.get('/api/v1/data')).json();
      row = data.collections.bulletins.find((item: { id: string }) => item.id === id);
      expect(row).toBeTruthy();
    }
    await openNav(page, 'النشرات');
    await page.getByLabel('التاريخ', { exact: true }).fill(row.d.date);
    await page.locator(`button[aria-label="فتح ${row.d.title}"]`).click();
    await page.route('**/api/v1/data/sync', async route => {
      const body = route.request().postDataJSON();
      if (!body.ops.some((op: any) => op.c === collection)) return route.continue();
      await route.fulfill({ json: { rev: data.rev, results: body.ops.map((op: any) => ({ c: op.c, id: op.id, ok: false, code: 'FORBIDDEN', message: 'رفض الحفظ للاختبار' })) } });
    });
    if (collection === 'bulletinFormats') {
      await openBulletinTools(page);
      await page.getByRole('button', { name: 'حفظ كقالب', exact: true }).click();
      await page.getByLabel('اسم القالب', { exact: true }).fill('قالب رفض اختباري');
      await page.getByRole('dialog').getByRole('button', { name: 'موافق', exact: true }).click();
      await expect(page.getByRole('status').filter({ hasText: 'رفض الحفظ للاختبار' }).first()).toBeVisible();
      await expect(page.getByText(/حُفظت بنية النشرة كقالب/)).not.toBeVisible();
      await page.getByRole('button', { name: 'حفظ كقالب', exact: true }).click();
      await expect(page.getByLabel('اسم القالب', { exact: true })).toHaveValue('قالب رفض اختباري');
      await page.keyboard.press('Escape');
    } else {
      await page.getByRole('button', { name: 'من غرفة الأخبار', exact: true }).click();
      const form = page.locator('#form-page-root');
      const newsRow = form.getByRole('listitem').filter({ has: page.getByText(news.title, { exact: true }) });
      const checkbox = newsRow.getByRole('checkbox');
      const add = form.getByRole('button', { name: /إضافة.*للنشرة/ });
      const matches = async () => {
        const current = await (await page.request.get('/api/v1/data')).json();
        return current.collections.bulletinStories.filter((item: { d: { bulletinId: string; newsId: string } }) =>
          item.d.bulletinId === row.id && item.d.newsId === news.id);
      };
      await expect(checkbox).toBeEnabled();
      await checkbox.check();
      await add.click();
      await expect(form.getByRole('alert')).toContainText('رفض الحفظ للاختبار');
      await expect(checkbox).toBeChecked();
      await expect(page.getByText(/أُضيفت (?:قصة واحدة كمسودة|.* قصة كمسودات)/)).not.toBeVisible();
      expect(await matches()).toEqual([]);
      await page.unroute('**/api/v1/data/sync');
      await add.click();
      await expect(page.getByText('أُضيفت قصة واحدة كمسودة في آخر النشرة', { exact: true })).toBeVisible();
      expect(await matches()).toEqual([expect.objectContaining({ d: expect.objectContaining({ status: 'DRAFT' }) })]);
    }
    await page.unroute('**/api/v1/data/sync');
    await close();
  });
}

import { test, expect } from '@playwright/test';
import { signIn } from './helpers';

test('verified native banner follows the news title locally and survives a reload without submission', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  let author: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const headers = { 'X-NRCS-Client': 'web' };
    const { collections } = await (await admin.page.request.get('/api/v1/data')).json();
    const row = collections.users.find((user: { id: string }) => user.id === 'usr-2');
    const changed = await admin.page.request.post('/api/v1/data/sync', { headers, data: {
      ops: [{ c: 'users', id: row.id, op: 'upsert', baseV: row.v,
        d: { ...row.d, stationId: 'gaza', departmentId: 'newsroom', role: 'EDITOR',
          customPermissions: ['media.view', 'media.upload', 'news.create', 'news.view'] } }],
    } });
    expect((await changed.json()).results[0].ok).toBe(true);
    author = await signIn(browser, row.d.email, { serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
    const { page } = author;
    const path = '/api/v1/graphics-studio/drafts/private-news-test';
    const source = JSON.stringify({
      name: 'تجربة خاصة', schemaVersion: 1, aspectRatio: '16:9',
      layers: [{ id: 'name', kind: 'text', value: 'عنوان البنر', field: 'title', color: '#ffffff',
        alignment: 'right', direction: 'rtl', fontSize: 32, width: 400, height: 50, x: 10, y: 20, startMs: 0, endMs: 1000 }],
    });
    expect((await page.request.put(path, { headers, data: { revision: 0, source } })).ok()).toBe(true);
    const candidate = await page.request.post(path + '/certification-candidates', { headers, data: { revision: 1 } });
    const result = await candidate.json();
    expect(result.state).toBe('verified_evidence');
    const writes: string[] = [];
    const title = 'عنوان بروفة خاص';
    page.on('request', request => {
      if (request.method() !== 'GET' && request.postData()?.includes(title)) writes.push(request.url());
    });
    await page.goto('/news/new');
    await page.locator('#news-headline-input').fill(title);
    await page.getByLabel('قالب البروفة').selectOption(result.id);
    const caption = page.getByLabel(/عنوان البنر/);
    await expect(caption).toHaveValue(title);
    await page.getByRole('button', { name: 'معاينة الحركة', exact: true }).click();
    await expect(page.getByRole('slider', { name: /معاينة عند/ })).toBeVisible();
    await expect(page.locator('iframe[title="بروفة البنر الخاصة"]')).toHaveCount(0);
    const confirm = page.getByLabel('اعتماد للبروفة فقط');
    await confirm.check();
    await caption.fill(title + ' ٢');
    await expect(confirm).not.toBeChecked();
    await confirm.check();
    await page.getByRole('button', { name: 'حفظ على الجهاز فقط', exact: true }).click();
    await expect(page.getByText('حُفظت البروفة على هذا الجهاز فقط.', { exact: true }).first()).toBeVisible();
    page.removeAllListeners('dialog');
    page.once('dialog', dialog => dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss());
    await page.reload();
    await page.getByRole('button', { name: 'استعادة المسودة الآن' }).click();
    await expect(caption).toHaveValue(title + ' ٢');
    await expect(confirm).toBeChecked();
    await expect(page.getByRole('button', { name: 'حفظ وإرسال للمراجعة' })).toHaveCount(0);
    expect(writes).toEqual([]);
  } finally {
    await author?.close();
    await admin.close();
  }
});

import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

// Intercept the sync response in Playwright before the PWA worker can handle it.

test('new and updated bulletin formats survive a refusal, retry and reload', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await page.goto('/bulletins');
    const formats = page.getByRole('tab', { name: 'القوالب والجدولة' });
    await formats.click();
    await page.getByRole('button', { name: 'قالب جديد' }).click();
    const form = page.locator('#form-page-root');
    const field = form.getByLabel(/اسم القالب/);
    const submit = form.getByRole('button', { name: 'حفظ القالب', exact: true });
    const name = 'نشرة الأسبوع ' + Date.now();
    const path = '**/api/v1/data/sync';
    const snapshot = async () => (await page.request.get('/api/v1/data')).json();
    let id = '';
    for (const title of [name, name + ' المعدلة']) {
      const before = await snapshot();
      const original = before.collections.bulletinFormats.find((row: any) => row.id === id);
      if (original) await page.getByRole('button', { name: 'تعديل ' + original.d.name, exact: true }).click();
      await field.fill(title);
      await page.route(path, async route => {
        const { ops } = route.request().postDataJSON();
        const attempted = ops.find((op: any) => op.c === 'bulletinFormats');
        if (!attempted) return route.continue();
        id = attempted.id;
        await route.fulfill({ json: { rev: before.rev, results: ops.map((op: any) => ({
          c: op.c, id: op.id, ok: false, code: 'FORBIDDEN', message: 'رفض اختباري للقالب', current: original,
        })) } });
      });
      await submit.click();
      await expect(form.getByRole('alert')).toContainText('رفض اختباري للقالب');
      await expect(field).toHaveValue(title);
      await expect(page.getByText('حُفظ القالب', { exact: true })).not.toBeVisible();
      await page.unroute(path);
      await submit.click();
      await expect(field).toBeHidden();
      const persisted = (await snapshot()).collections.bulletinFormats.filter((row: any) => row.d.name === title);
      expect(persisted).toMatchObject([{ id, d: { name: title } }]);
      await page.reload();
      await formats.click();
      await expect(page.getByRole('button', { name: 'تعديل ' + title, exact: true })).toBeVisible();
    }
  } finally {
    await close();
  }
});

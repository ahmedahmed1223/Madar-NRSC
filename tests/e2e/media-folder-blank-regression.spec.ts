import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('MDR-013: a blank storage folder name retains the dialog and makes no request', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const endpoint = '**/api/v1/storage/destinations';
  const names: string[] = [];
  try {
    await page.route(endpoint, route => route.fulfill({ json: { data: [{
      id: 'test', label: 'وجهة تجريبية', provider: 'gdrive', root: '', writable: true, binding: 'fixture',
    }] } }));
    await page.route(endpoint + '/test?**', route => route.fulfill({ json: { data: { entries: [], watches: [] } } }));
    await page.route(endpoint + '/test/entry', route => {
      const body = route.request().postDataJSON();
      names.push(body.name);
      return route.fulfill({ json: { data: { name: body.name } } });
    });
    await page.goto('/media-storage');
    await page.getByRole('button', { name: 'مجلد جديد', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'مجلد جديد', exact: true });
    const field = dialog.getByRole('textbox', { name: 'اسم المجلد' });
    await field.fill('  ');
    await field.press('Enter');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('أدخل اسم المجلد للمتابعة.')).toBeVisible();
    await expect(field).toHaveAttribute('aria-required', 'true');
    await expect(dialog.getByRole('button', { name: 'موافق', exact: true })).toBeDisabled();
    expect(names).toEqual([]);
    await field.fill('مجلد تجربة التحقق');
    await field.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => names).toEqual(['مجلد تجربة التحقق']);
  } finally {
    await close();
  }
});

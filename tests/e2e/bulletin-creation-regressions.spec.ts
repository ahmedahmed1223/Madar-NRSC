import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('MDR-004: a blank bulletin title shows an Arabic error and stores no bulletin', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    const ids = async () => (await (await page.request.get('/api/v1/data')).json()).collections.bulletins
      .map((row: { id: string }) => row.id).sort();
    await page.goto('/bulletins');
    await page.getByRole('button', { name: 'نشرة جديدة', exact: true }).click();
    const before = await ids();
    const form = page.locator('#form-page-root');
    const title = form.getByLabel('عنوان النشرة', { exact: true });
    await title.fill('  ');
    await form.getByRole('button', { name: 'إنشاء وفتح الرانداون', exact: true }).click();
    await expect(title).toHaveAttribute('aria-invalid', 'true');
    await expect(form.getByText('أدخل عنوان النشرة.', { exact: true })).toBeVisible();
    await expect(title).toBeFocused();
    expect(await ids()).toEqual(before);
    await title.fill('نشرة اختبار عنوانها معتمد');
    await form.getByRole('button', { name: 'إنشاء وفتح الرانداون', exact: true }).click();
    await expect(page.getByTestId('bulletin-rundown')).toBeVisible();
    expect(await ids()).toHaveLength(before.length + 1);
  } finally {
    await close();
  }
});

test('MDR-023: direct bulletin entry loads active studio choices without first visiting programmes', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  const stamp = Date.now();
  const active = 'استوديو النشرة التجريبي ' + stamp;
  const inactive = 'استوديو مؤرشف ' + stamp;
  try {
    const resources = [
      { id: 'qa-active-' + stamp, name: active, kind: 'STUDIO', isActive: true },
      { id: 'qa-inactive-' + stamp, name: inactive, kind: 'STUDIO', isActive: false },
    ];
    const update = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: resources.map(d => ({ c: 'resources', op: 'upsert', id: d.id, d })) },
    });
    expect((await update.json()).results).toMatchObject([{ ok: true }, { ok: true }]);
    await page.goto('/bulletins');
    await page.getByRole('button', { name: 'نشرة جديدة', exact: true }).click();
    const studio = page.locator('#form-page-root').getByLabel('الاستوديو', { exact: true });
    const options = page.locator('datalist[id="' + await studio.getAttribute('list') + '"] option');
    await expect.poll(() => options.allTextContents()).toContain(active);
    expect(await options.allTextContents()).not.toContain(inactive);
  } finally {
    await close();
  }
});

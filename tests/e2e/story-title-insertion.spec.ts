import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('floating assistant reviews a selected story title and rejects a stale edit without saving the bulletin', async ({ browser }) => {
  const { page, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const data = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
    const settings = (await data()).settings[0];
    const enabled = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v,
        d: { ...settings.d, moduleAccess: { ...settings.d.moduleAccess, aiWorkspace: { mode: 'everyone' } } } }] },
    });
    expect((await enabled.json()).results).toMatchObject([{ ok: true }]);
    const effects: string[] = [];
    await page.route('**/api/v1/ai-workspace/**/generate*', route => { effects.push('generate'); return route.abort(); });
    await page.route('**/api/v1/data/sync', route => {
      for (const op of route.request().postDataJSON().ops) if (['bulletins', 'bulletinStories'].includes(op.c)) effects.push(op.c);
      return route.continue();
    });
    const preferred = 'المنتدى الاقتصادي يختتم اجتماعاته';
    await page.route('**/api/v1/ai-workspace/threads/*/turns*', route => route.fulfill({ json: {
      data: [{ id: 'reply', input: 'اقترح عنوانين', output: 'حصيلة القمة\n' + preferred, createdAt: Date.now(), state: 'complete' }],
    } }));
    await page.goto('/bulletins/bul-demo-main');
    await page.getByRole('button', { name: 'فتح القمة الاقتصادية', exact: true }).click();
    const editor = page.getByTestId('story-editor');
    const title = editor.locator('#story-slug');
    const script = editor.locator('#story-script');
    const original = 'القمة الاقتصادية';
    await expect(title).toBeEditable();
    await script.fill('هذا نص المحرر الذي يجب أن يبقى.');
    const dock = page.locator('.aiw-dock[aria-label="مساحة مساعد مدار"]');
    const insert = dock.getByRole('button', { name: 'استخدام الرد في المحرر' });
    const review = page.getByRole('dialog', { name: 'مراجعة عنوان القصة' });
    const apply = review.getByRole('button', { name: 'تطبيق العنوان على المسودة' });
    await editor.getByRole('button', { name: 'الوضع الحر', exact: true }).click();
    await dock.getByRole('button', { name: 'إنشاء محادثة جديدة' }).click();
    await insert.click();
    await expect(review).toContainText(original);
    await expect(apply).toBeDisabled();
    await review.getByRole('combobox').selectOption(preferred);
    await expect(title).toHaveValue(original);
    await review.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(title).toHaveValue(original);

    const reopen = async () => {
      await editor.getByRole('button', { name: 'الوضع الحر', exact: true }).click();
      await insert.click();
      await review.getByRole('combobox').selectOption(preferred);
    };
    await reopen();
    await review.getByRole('textbox').fill('أ'.repeat(201));
    await expect(apply).toBeDisabled();
    await review.getByRole('textbox').fill(preferred);
    await apply.click();
    await expect(title).toHaveValue(preferred);
    await expect(script).toHaveValue('هذا نص المحرر الذي يجب أن يبقى.');

    await reopen();
    await review.getByRole('textbox').fill('عنوان قديم قيد المراجعة');
    await expect(apply).toBeEnabled();
    await title.evaluate(node => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, 'تعديل أحدث');
      node.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(review.getByRole('alert')).toContainText('تغيّرت القصة');
    await expect(apply).toBeDisabled();
    await review.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(title).toHaveValue('تعديل أحدث');
    expect((await data()).bulletinStories.find((row: {id: string}) => row.id === 'bst-demo-2').d.slug).toBe(original);
    expect(effects).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await page.context().close(); }
});

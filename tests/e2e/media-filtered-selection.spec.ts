import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('the move dialog and drag payload both exclude selected files hidden by search', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    const titles = ['فحص النقل المرئي', 'فحص النقل المخفي'];
    const ids = ['move-visible', 'move-hidden'];
    const write = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: ids.map((id, i) => ({
        c: 'media', op: 'upsert', id, d: { id, title: titles[i], fileName: id + '.pdf', mediaType: 'PDF', tags: [] },
      })) },
    });
    expect((await write.json()).results.map((r: {ok: boolean}) => r.ok)).toEqual([true, true]);
    await page.goto('/media');
    const folders = page.getByRole('region', { name: 'مجلدات الوسائط' });
    await folders.getByRole('button', { name: 'مجلد جديد', exact: true }).click();
    const form = page.getByRole('dialog', { name: 'مجلد وسائط جديد' });
    await form.getByLabel('اسم المجلد').fill('وجهة فحص التحديد');
    await form.getByRole('button').last().click();
    await expect(folders.getByRole('button', { name: 'وجهة فحص التحديد', exact: true })).toBeVisible();
    await folders.getByRole('button', { name: 'تحديد الملفات' }).click();
    for (const title of titles) await page.getByRole('checkbox', { name: 'تحديد ' + title, exact: true }).check();
    await page.getByRole('searchbox', { name: 'البحث في مكتبة الوسائط' }).fill(titles[0]);
    const visible = page.getByRole('article').filter({ hasText: titles[0] });
    await expect(page.getByRole('article').filter({ hasText: titles[1] })).toHaveCount(0);
    const drag = await visible.evaluate(el => {
      const dataTransfer = new DataTransfer();
      el.dispatchEvent(new DragEvent('dragstart', { dataTransfer, bubbles: true, cancelable: true }));
      return dataTransfer.getData('application/x-madar-media-ids');
    });
    expect.soft(JSON.parse(drag)).toEqual([ids[0]]);
    await folders.getByRole('button', { name: /نقل المحدد/ }).click();
    const move = page.getByRole('dialog', { name: 'نقل ملفات الوسائط' });
    await move.getByLabel('المجلد الوجهة').selectOption({ label: 'وجهة فحص التحديد' });
    await expect(move).toContainText('نقل «' + titles[0] + '»');
    await move.getByRole('button', { name: 'تأكيد النقل' }).click();
    await expect(move).toHaveCount(0);
    await page.getByRole('searchbox', { name: 'البحث في مكتبة الوسائط' }).clear();
    await expect(page.getByRole('article').filter({ hasText: titles[1] })).toBeVisible();
    await expect(visible).toHaveCount(0);
  } finally { await close(); }
});

import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';
import type { SyncOp } from '../../src/shared/collections';

for (const remove of [false,true]) test('M090 account ' + (remove ? 'deletion' : 'suspension') + ' waits for acknowledgement and survives a refusal', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  try {
    await openNav(page, 'المستخدمون والصلاحيات');
    await page.getByRole('button', { name: 'عرض جدول' }).click();
    const freeze = page.getByRole('button', { name: remove ? /^حذف حساب/ : /^تجميد حساب/ }).and(page.locator(':enabled')).first();
    await expect(freeze).toBeVisible();
    const label = (await freeze.getAttribute('aria-label'))!;
    const target = page.getByRole('button', { name: label, exact: true });
    const success = page.getByText('تم ' + label, { exact: true });
    const { dbId, rev, collections } = await (await page.request.get('/api/v1/data')).json();
    let attempts = 0;
    await page.route('**/api/v1/data/sync', async route => {
      const { ops } = route.request().postDataJSON() as { ops: SyncOp[] };
      if (!ops.some(o => o.c === 'users') || ++attempts > 1) return route.continue();
      await wait;
      await route.fulfill({ json: { dbId, rev, results: ops.map(op => ({
        c: op.c, id: op.id, ok: false, code: 'FORBIDDEN', message: 'رفض تغيير الحساب للاختبار',
        current: collections.users.find((u: { id: string }) => u.id === op.id),
      })) } });
    });
    await target.click();
    if (remove) await page.getByRole('button', {name:'تأكيد',exact:true}).click();
    await expect.poll(() => attempts).toBe(1);
    await expect(target).toBeDisabled();
    await expect(success).toHaveCount(0);
    release();
    await expect(target).toBeEnabled();
    await expect(success).toHaveCount(0);
    await target.click();
    if (remove) await page.getByRole('button', {name:'تأكيد',exact:true}).click();
    await expect(success).toHaveCount(1);
    expect(attempts).toBe(2);
  } finally { release(); await close(); }
});

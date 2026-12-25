import { expect, test } from '@playwright/test';
import { clickNav, signIn } from './helpers';

for (const style of ['modern', 'midone'] as const) test(`air workspace entry, internal navigation and return do not operate the shared lock or start a show in ${style}`, async ({ browser }) => {
  const writes: string[] = [];
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block',
    beforeNavigate: async page => {
      await page.addInitScript(value => localStorage.setItem('nrcs-ui-style', value), style);
      await page.route('**/api/v1/data/sync', route => {
        const air = route.request().postDataJSON().ops.find((op: { c: string }) => ['onAir', 'broadcastState'].includes(op.c));
        if (!air) return route.continue();
        writes.push(air.c);
        return route.abort();
      });
    },
  });
  try {
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', style);
    const dialog = page.getByRole('alertdialog');
    const returnToApp = async () => {
      if (style === 'midone') await page.getByRole('button', { name: 'العودة إلى النظام', exact: true }).click();
      else await clickNav(page, 'الرئيسية');
    };
    const start = page.url();
    await clickNav(page, 'وضع الهواء');
    await expect(dialog).toContainText('لن يبدأ البث');
    await dialog.getByRole('button', { name: 'البقاء هنا' }).click();
    await expect(page).toHaveURL(start);
    await clickNav(page, 'وضع الهواء');
    await dialog.getByRole('button', { name: 'فتح وضع الهواء' }).click();
    await expect(page).toHaveURL(/\/on-air/);
    await page.getByRole('tab', { name: /سجل البث الفعلي/ }).click();
    await expect(dialog).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'وضع الهواء', exact: true })).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await returnToApp();
    await expect(dialog).toContainText('يستمر أي بث قائم');
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/\/on-air/);
    await returnToApp();
    await dialog.getByRole('button', { name: 'العودة إلى التطبيق' }).click();
    await expect(page).toHaveURL(start);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('shared lock waits for explicit confirmation and matching server version on both button and shortcut', async ({ browser }) => {
  const attempts: boolean[] = [];
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block',
    beforeNavigate: async page => {
      await page.route('**/api/v1/data/sync', async route => {
        const { ops, syncScope } = route.request().postDataJSON();
        const op = ops.find((o: { c: string }) => o.c === 'broadcastState');
        if (!op) return route.continue();
        attempts.push(op.d.liveLock);
        if (attempts.length === 1) await wait;
        const result = attempts.length === 2
          ? { ok: false, code: 'CONFLICT', message: 'stale' }
          : { ok: true, row: { c: op.c, id: op.id, p: 0, d: op.d, v: op.baseV + 1 } };
        return route.fulfill({ json: { dbId: syncScope.dbId, results: [result] } });
      });
    },
  });
  try {
    const lock = page.getByRole('button', { name: /^قفل البث المباشر/ });
    const dialog = page.getByRole('alertdialog');
    await expect(lock).toHaveAttribute('aria-pressed', 'false');
    await lock.click();
    await expect(dialog).toContainText('جميع المحطات');
    await dialog.getByRole('button', { name: 'إلغاء' }).click();
    expect(attempts).toEqual([]);
    await page.keyboard.press('Control+Alt+l');
    await dialog.getByRole('button', { name: 'تفعيل القفل' }).click();
    await expect.poll(() => attempts).toEqual([true]);
    await expect(lock).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press('Control+Alt+l');
    await expect(dialog).toHaveCount(0);
    release();
    await expect(lock).toHaveAttribute('aria-pressed', 'true');
    await lock.click();
    await dialog.getByRole('button', { name: 'رفع القفل' }).click();
    await expect(page.getByText(/تغيّر قفل البث أثناء التأكيد/)).toBeVisible();
    await expect(lock).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Control+Alt+l');
    await dialog.getByRole('button', { name: 'رفع القفل' }).click();
    await expect(lock).toHaveAttribute('aria-pressed', 'false');
    expect(attempts).toEqual([true, false, false]);
    expect(errors).toEqual([]);
  } finally { release(); await close(); }
});

test('disabling the air module hides navigation and lock controls, preserving the active safety indicator', async ({ browser }) => {
  let locked = false;
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block',
    beforeNavigate: async page => {
      await page.route('**/api/v1/data', async route => {
        const response = await route.fetch();
        const data = await response.json();
        data.modules.air = false;
        data.collections.broadcastState[0].d.liveLock = locked;
        return route.fulfill({ response, json: data });
      });
    },
  });
  try {
    const lock = page.getByRole('button', { name: /^قفل البث المباشر/ });
    await expect(lock).toHaveCount(0);
    await expect(page.locator('aside nav button', { hasText: 'وضع الهواء' })).toHaveCount(0);
    await page.keyboard.press('Control+Alt+l');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    locked = true;
    await page.goto('/on-air');
    await expect(lock).toBeDisabled();
    await expect(lock).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'بدء البث', exact: true })).toHaveCount(0);
  } finally { await close(); }
});

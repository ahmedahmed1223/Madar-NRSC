import { expect, test } from '@playwright/test';
import { DEMO_PASSWORD, enterWorkspace, openNav, signIn } from './helpers';

test('saved episode preview cannot follow its owner into another account in the same browser tab', async ({ browser }) => {
  const { page, errors } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  const panel = page.getByRole('region', { name: 'متابعة الحلقة المحفوظة' });
  const open = panel.getByRole('button', { name: 'عرض ملخص الحلقة المحفوظة' });
  const title = 'حلقة لاختبار حدود معاينة الحساب';
  const id = 'e2e-g03-episode-owner-switch';
  const states: Array<{ userId: string; dbId: string }> = [];
  let release = () => {};
  const halt = new Promise<void>(resolve => { release = resolve; });
  try {
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const source = collections.episodes[0].d;
    const created = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'episodes', id, op: 'upsert', d: { ...source, id, title,
        status: 'PLANNING', seasonNumber: 99, episodeNumber: 99,
        guests: [], questions: [], rundown: [], rundownSegments: [], topics: [],
      } }] },
    });
    expect((await created.json()).results).toMatchObject([{ ok: true }]);
    await page.goto('/episodes');
    await page.getByRole('searchbox', { name: 'البحث في الحلقات' }).fill(title);
    await page.getByRole('button', { name: 'حفظ مرجع الحلقة للمتابعة: ' + title, exact: true }).click();
    await open.click();
    await expect(panel.getByRole('heading', { name: title, exact: true })).toBeVisible();

    let received = () => {};
    const requestHeld = new Promise<void>(resolve => { received = resolve; });
    let acknowledgeAttempt = () => {};
    const settled = new Promise<void>(resolve => { acknowledgeAttempt = resolve; });
    let holdOwnerReply = true;
    await page.route('**/api/v1/data/references', async route => {
      const body = route.request().postDataJSON();
      if (body.collection !== 'episodes' || body.ids?.[0] !== id || !body.scope) { await route.continue(); return; }
      states.push(body.scope);
      if (!holdOwnerReply) { await route.continue(); return; }
      holdOwnerReply = false;
      try {
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const result = await response.json();
        expect(result.rows.map((row: { id: string }) => row.id)).toEqual([id]);
        received();
        await halt;
        await route.fulfill({ response }).catch(() => { /* Unmount can abort the owner request. */ });
      } finally { acknowledgeAttempt(); }
    });
    await open.click();
    await requestHeld;
    await expect(open).toBeDisabled();
    await page.getByRole('button', { name: /^الحساب / }).click();
    await page.getByRole('button', { name: 'تسجيل الخروج', exact: true }).click();
    await expect(page.locator('#login-email')).toBeVisible();
    await page.fill('#login-email', 'producer@akhbar.tv');
    await page.fill('#login-password', DEMO_PASSWORD);
    await page.click('button[type=submit]');
    await enterWorkspace(page);
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    expect(user.email).toBe('producer@akhbar.tv');
    expect(user.id).not.toBe(states[0].userId);
    await openNav(page, 'الحلقات');
    await expect(page.getByRole('searchbox', { name: 'البحث في الحلقات' })).toBeVisible();
    await expect(panel).toHaveCount(0);
    release();
    await settled;
    await expect(panel).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('searchbox', { name: 'البحث في الحلقات' })).toBeVisible();
    await expect(panel).toHaveCount(0);
    expect(states).toEqual([{ userId: 'usr-1', dbId: expect.any(String) }]);
    expect(errors).toEqual([]);
  } finally {
    release();
    await page.context().close();
  }
});

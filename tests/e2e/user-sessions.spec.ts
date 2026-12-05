import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('authorized staff can filter and review sessions on a narrow screen', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const calls: URLSearchParams[] = [];
    const ended: string[] = [];
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const colleague = collections.users.find((row: { d: { email: string } }) => row.d.email === 'journalist@akhbar.tv').d;
    await page.route('**/api/v1/admin/sessions/revoke', async route => {
      ended.push(route.request().postDataJSON().userId);
      return route.fulfill({ json: { success: true } });
    });
    await page.route('**/api/v1/admin/sessions?*', async route => {
      const params = new URL(route.request().url()).searchParams;
      calls.push(params);
      const devices = ended.length ? 0 : 2;
      const historyOffset = Number(params.get('historyOffset'));
      const history = {
        id: 'event-' + historyOffset, userId: colleague.id, name: colleague.fullName,
        action: historyOffset ? 'LOGOUT' : 'LOGIN', at: '2026-12-05T14:00:00Z',
      };
      return route.fulfill({ json: { success: true, data: {
        generatedAt: '2026-12-05T14:05:00Z', recentWithinMinutes: 5, signedInCount: devices ? 1 : 0,
        activeNowCount: devices ? 1 : 0, deviceCount: devices,
        active: { items: devices ? [{ userId: colleague.id, name: colleague.fullName, devices, activeNow: true,
          lastSeenAt: '2026-12-05T14:04:30Z', canRevoke: true, ip: 'local-private-fixture' }] : [], total: devices ? 1 : 0 },
        history: { items: [history], total: 60 },
      } } });
    });
    await page.goto('/users');
    const sessions = page.getByRole('tab', { name: 'الجلسات', exact: true });
    await sessions.click();
    await expect(page).toHaveURL(/\/users\/sessions$/);
    await expect(sessions).toHaveAttribute('aria-selected', 'true');
    const panel = page.getByRole('tabpanel', { name: 'الجلسات', exact: true });
    const activeList = panel.getByRole('list', { name: 'الحسابات المسجّلة الدخول', exact: true });
    await expect(activeList.getByText(colleague.fullName, { exact: true })).toBeVisible();
    await expect(panel.getByText('local-private-fixture')).toHaveCount(0);
    await panel.getByRole('combobox', { name: 'المستخدم', exact: true }).selectOption(colleague.id);
    await panel.getByRole('checkbox', { name: 'النشطون الآن فقط' }).check();
    await expect.poll(() => calls.at(-1)?.get('recent')).toBe('1');
    expect(calls.at(-1)?.get('userId')).toBe(colleague.id);
    const revoke = panel.getByRole('button', { name: 'إنهاء جلسات ' + colleague.fullName, exact: true });
    await revoke.click();
    const confirmation = page.getByRole('alertdialog');
    await confirmation.getByRole('button', { name: 'تراجع', exact: true }).click();
    expect(ended).toEqual([]);
    await revoke.click();
    await confirmation.getByRole('button', { name: 'إنهاء الجلسات', exact: true }).click();
    await expect.poll(() => ended).toEqual([colleague.id]);
    await panel.getByRole('tab', { name: 'سجل الجلسات' }).click();
    await expect(panel.getByText('تسجيل الدخول', { exact: true })).toBeVisible();
    await panel.getByRole('button', { name: 'الصفحة التالية', exact: true }).click();
    await expect(panel.getByText('تسجيل الخروج', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.reload();
    await expect(sessions).toHaveAttribute('aria-selected', 'true');
  } finally {
    await close();
  }
});


test('a staff account without audit access cannot open the sessions directory', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'journalist@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await page.goto('/users/sessions');
    await expect(page.locator('#app-main')).toBeVisible();
    await expect(page.getByRole('tab', { name: 'الجلسات', exact: true })).toHaveCount(0);
    expect((await page.request.get('/api/v1/admin/sessions')).status()).toBe(403);
  } finally {
    await close();
  }
});

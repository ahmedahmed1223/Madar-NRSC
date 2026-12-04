import { expect, test } from '@playwright/test';
import { revealWorkControls, headers, sync } from './work-controls-helpers';
import { DEMO_PASSWORD, stationDay } from './helpers';

test('reads my saved night shift after reopening in airplane mode and identifies uncached periods', async ({ page, context, browser, baseURL }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const login = await page.request.post('/api/v1/auth/login', {
    headers, data: { email: 'journalist@akhbar.tv', password: DEMO_PASSWORD, rememberMe: true },
  });
  expect(login.ok()).toBe(true);
  const { user } = await (await page.request.get('/api/v1/auth/me')).json();
  const date = await stationDay(page);
  const adminContext = await browser.newContext({ baseURL });
  try {
    const admin = await adminContext.newPage();
    expect((await admin.request.post('/api/v1/auth/login', {
      headers, data: { email: 'admin@akhbar.tv', password: DEMO_PASSWORD },
    })).ok()).toBe(true);
    const id = `${date}:newsroom:NIGHT:${user.id}`;
    const roster = (await (await admin.request.get('/api/v1/data')).json()).collections.roster;
    await sync(admin, [{ c: 'roster', op: 'upsert', id, baseV: roster.find((row: { id: string }) => row.id === id)?.v,
      d: { date, shift: 'NIGHT', departmentId: 'newsroom', userId: user.id, userName: user.fullName } }]);
  } finally { await adminContext.close(); }

  try {
    await page.goto('/work-log');
    await revealWorkControls(page);
    await page.getByRole('button', { name: 'سجل العمل دون اتصال', exact: true }).click();
    await page.getByRole('button', { name: 'تجهيز السجل', exact: true }).click();
    const offlineTabs = page.getByRole('combobox', { name: 'أقسام العمل دون اتصال' });
    await offlineTabs.selectOption('roster');
    await expect(page.getByText('نسخة على الجهاز · آخر تحديث للجدول', { exact: false })).toBeVisible();
    await expect(page.getByRole('list', { name: 'وردياتي' }).getByText('حتى اليوم التالي', { exact: true }).first()).toBeVisible();
    await expect.poll(() => page.evaluate(async () => Boolean(await caches.match('/active-app', { cacheName: 'madar-control-app' })))).toBe(true);

    await context.setOffline(true);
    await page.reload();
    await page.getByRole('button', { name: 'فتح سجل العمل دون اتصال', exact: true }).click();
    await page.getByRole('button', { name: 'فتح السجل', exact: true }).click();
    await offlineTabs.selectOption('roster');
    await expect(page.getByRole('list', { name: 'وردياتي' }).getByText('حتى اليوم التالي', { exact: true }).first()).toBeVisible();
    const roster = page.getByRole('region', { name: 'جدول دوامي', exact: true });
    const periods = roster.getByRole('combobox', { name: 'فترة جدول دوامي' });
    await periods.selectOption('day');
    await expect(roster.getByText('22:00 – 06:00', { exact: true })).toBeVisible();
    await periods.selectOption('month');
    await roster.getByRole('button', { name: 'الفترة السابقة' }).click();
    await roster.getByRole('button', { name: 'الفترة السابقة' }).click();
    await expect(roster.getByText('هذه الفترة غير محفوظة على الجهاز', { exact: true })).toBeVisible();
    await expect(roster.getByText('لا توجد ورديات مجدولة لك في هذه الفترة.')).toHaveCount(0);
  } finally { await context.setOffline(false); }
});

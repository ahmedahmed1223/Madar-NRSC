import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { sync } from './work-controls-helpers';

test('bookings share the station day and keep the exact repeated-hour slot on save', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
    timezoneId: 'America/Los_Angeles', viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  try {
    const state = (await (await page.request.get('/api/v1/data')).json()).collections;
    const settings = state.settings[0];
    const resource = state.resources.find((row: { id: string }) => row.id === 'res-studio-2');
    const overnightTitle = 'حجز تجريبي يعبر منتصف الليل';
    const endsTitle = 'حجز تجريبي ينتهي عند منتصف الليل';
    const finalTitle = 'حجز الساعة المكررة الثانية';
    const create = (id: string, title: string, start: string, end: string, resourceId = resource.id) => ({
      c: 'bookings', op: 'upsert', id, d: { id, resourceId, title, start, end, status: 'CONFIRMED' },
    });
    await sync(page, [
      { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v,
        d: { ...settings.d, defaultTimezone: 'America/New_York', dateTime: { ...settings.d.dateTime, timeBasis: 'station' } } },
      create('f03-after-midnight', overnightTitle, '2030-10-31T23:30:00-04:00', '2030-11-01T00:30:00-04:00'),
      create('f03-exact-midnight', endsTitle, '2030-10-31T23:00:00-04:00', '2030-11-01T00:00:00-04:00', 'res-studio-1'),
    ]);

    await page.goto('/bookings');
    await expect(page.getByText('America/New_York', { exact: true })).toBeVisible();
    const day = page.getByLabel('اليوم', { exact: true });
    await day.fill('2030-11-01');
    const table = page.getByRole('region', { name: 'جدول الموارد' });
    await expect(table.getByRole('button', { name: new RegExp(overnightTitle) })).toBeVisible();
    await expect(table.getByRole('button', { name: new RegExp(endsTitle) })).toHaveCount(0);

    await page.setViewportSize({ width: 1440, height: 900 });
    await day.fill('2030-11-03');
    const slot = table.getByRole('button', { name: `حجز ${resource.d.name} الساعة 01:00 (UTC−05:00)`, exact: true });
    await expect(slot).toBeVisible();
    await expect(table.getByRole('button', { name: `حجز ${resource.d.name} الساعة 01:00 (UTC−04:00)`, exact: true })).toBeVisible();
    await slot.click();
    const form = page.locator('#form-page-root');
    await expect(form.getByLabel('من', { exact: true })).toHaveValue('2030-11-03T01:00');
    await form.getByLabel('الغرض', { exact: true }).fill(finalTitle);
    await form.getByRole('button', { name: 'احجز', exact: true }).click();
    await expect.poll(async () => {
      const { collections } = await (await page.request.get('/api/v1/data')).json();
      return collections.bookings.find((row: { d: { title: string } }) => row.d.title === finalTitle)?.d.start;
    }).toBe('2030-11-03T06:00:00.000Z');
  } finally {
    await close();
  }
});

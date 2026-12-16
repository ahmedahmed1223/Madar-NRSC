import { test, expect } from '@playwright/test';
import { signIn } from './helpers';
test.use({ actionTimeout: 10000 });

test('M036 keeps the event end and explicit assignee when booking from the diary', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const date = await page.evaluate(() => new Date().toLocaleDateString('sv-SE'));
    const timestamp = new Date().toISOString();
    const events = [{ startTime: '08:00', endTime: '08:45', minutes: 45 }, { startTime: '10:00', endTime: '15:00', minutes: 300 }];
    const resourceId = 'test-diary-crew';
    const ops = events.map(({ startTime, endTime, minutes }) => {
      const id = 'event-' + minutes;
      return { c: 'diary', op: 'upsert', id, d: { id, title: 'حدث تجريبي ' + minutes, date, startTime, endTime,
        kind: 'EVENT', coverage: 'COVER', priority: 'NORMAL', assigneeIds: ['usr-2', 'usr-3'], createdAt: timestamp, updatedAt: timestamp } };
    });
    const setup = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: [
      { c: 'resources', op: 'upsert', id: resourceId, d: { id: resourceId, kind: 'CAMERA', name: 'كاميرا التجربة', isActive: true } }, ...ops,
    ] } });
    for (const result of (await setup.json()).results) expect(result.ok, result.message).toBe(true);
    for (const { minutes } of events) {
      await page.goto('/diary');
      await page.getByText('حدث تجريبي ' + minutes, { exact: true }).click();
      const book = page.getByRole('button', { name: /حجز كاميرا/ });
      await expect(book).toBeDisabled();
      await page.getByLabel('المكلّف بالحجز').selectOption('usr-3');
      await book.click();
      await page.getByRole('combobox', { name: 'المورد', exact: true }).selectOption(resourceId);
      await expect(page.getByLabel('المستخدم / المسؤول')).toHaveValue('usr-3');
      await page.getByRole('button', { name: 'احجز', exact: true }).click();
      await expect(page.getByRole('combobox', { name: 'المورد', exact: true })).toHaveCount(0);
      await expect.poll(async () => {
        const data = (await (await page.request.get('/api/v1/data')).json()).collections;
        const saved = data.bookings.find((r: { d: { link?: { id: string } } }) => r.d.link?.id === 'event-' + minutes)?.d;
        return saved && [saved.assigneeId, (Date.parse(saved.end) - Date.parse(saved.start)) / 60000];
      }).toEqual(['usr-3', minutes]);
    }
  } finally { await close(); }
});

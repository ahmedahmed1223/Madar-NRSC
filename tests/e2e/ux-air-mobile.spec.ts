import { visitScreen } from './ux-navigation';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { addDaysIso, stationTimeZone, zoneOffsetMinutes } from '../../src/shared/dates';
import { stationWall } from '../../src/shared/stationTime';
import { signIn, stationDay } from './helpers';

async function measure(locator: Locator) {
  await expect(locator).toBeVisible();
  return locator.evaluate(async element => {
    await document.fonts.ready;
    const { top, bottom, height, width } = element.getBoundingClientRect();
    return { top, bottom, height, width, lines: Math.round(height / parseFloat(getComputedStyle(element).lineHeight)) };
  });
}

/** The demo seed follows the server calendar, not necessarily the station's operational date. */
async function schedulePreparingEpisode(page: Page, date: string) {
  const response = await page.request.get('/api/v1/data');
  expect(response.ok()).toBe(true);
  const { collections } = await response.json();
  const episode = collections.episodes.find((row: { id: string }) => row.id === 'ep-102');
  expect(episode?.d.status).toBe('PREPARING');
  expect(episode?.d.rundown).toHaveLength(0);
  const saved = await page.request.post('/api/v1/data/sync', {
    headers: { 'X-NRCS-Client': 'web' },
    data: { ops: [{ c: 'episodes', id: episode.id, op: 'upsert', baseV: episode.v, d: { ...episode.d, recordingDate: date, broadcastDate: date } }] },
  });
  expect(saved.ok()).toBe(true);
  expect((await saved.json()).results).toMatchObject([{ ok: true }]);
}

for (const theme of ['light', 'dark'] as const) {
  test(`air and studio labels have room beside or above their controls (${theme})`, async ({ browser }, info) => {
    const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', {
      serviceWorkers: 'block', locale: 'ar', timezoneId: 'Asia/Gaza',
      beforeNavigate: async page => {
        await page.addInitScript(value => localStorage.setItem('nrcs-theme', value), theme);
        await page.route('**/*', route => ['localhost', '127.0.0.1'].includes(new URL(route.request().url()).hostname)
          ? route.continue() : route.abort());
      },
    });
    try {
      // Tomorrow in the station calendar stays eligible even if midnight falls during this test.
      await schedulePreparingEpisode(page, addDaysIso(await stationDay(page), 1));
      const main = page.locator('#app-main');
      for (const route of ['on-air', 'studio-screen']) {
        await visitScreen(page, '/' + route);
        if (route === 'on-air') {
          const select = main.locator('#onair-show');
          await expect(select.locator('option[value="ep-102"]')).toHaveCount(1);
          await select.selectOption('ep-102');
        }
        for (const [width, height] of [[320, 700], [390, 844], [1366, 768]]) {
          await page.setViewportSize({ width, height });
          if (route === 'on-air') {
            const warning = main.getByRole('region', { name: 'جاهزية الحلقة' });
            const heading = await measure(warning.getByRole('heading'));
            const hint = await measure(warning.getByText('أضف فقرة إلى الرانداون.'));
            const review = await measure(warning.getByRole('button', { name: 'مراجعة قائمة تحضير الحلقة' }));
            expect(heading.lines).toBe(1);
            expect(hint.lines).toBe(1);
            expect(review.height).toBeGreaterThanOrEqual(44);
            expect(review.top >= hint.bottom).toBe(width < 640);
          } else {
            const status = await measure(main.getByText('خارج الهواء', { exact: true }));
            const title = await measure(main.getByText('اختر الاستديو والعرض لمتابعة البث', { exact: true }));
            expect(title.width).toBeGreaterThanOrEqual(200);
            expect(title.lines).toBeLessThanOrEqual(width < 640 ? 2 : 1);
            expect(title.top >= status.bottom).toBe(width < 640);
          }
          expect(await main.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
          await page.screenshot({ path: info.outputPath(`${route}-${theme}-${width}.png`), animations: 'disabled' });
        }
      }
      expect(errors).toEqual([]);
    } finally { await close(); }
  });
}


test('preparing episode remains eligible today but not after station midnight', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block', locale: 'ar', timezoneId: 'Asia/Gaza' });
  try {
    const response = await page.request.get('/api/v1/auth/station');
    expect(response.ok()).toBe(true);
    const zone = stationTimeZone((await response.json()).data.defaultTimezone);
    expect(zone).toBeTruthy();
    const day = await stationDay(page);
    await schedulePreparingEpisode(page, day);
    const wallMidnight = Date.parse(addDaysIso(day, 1) + 'T00:00:00Z');
    const boundary = wallMidnight - zoneOffsetMinutes(zone!, new Date(wallMidnight)) * 60_000;
    const before = new Date(boundary - 30_000);
    const after = new Date(boundary + 30_000);
    expect(stationWall(before, zone).date).toBe(day);
    expect(stationWall(after, zone).date).toBe(addDaysIso(day, 1));
    await page.clock.setFixedTime(before);
    await visitScreen(page, '/on-air');
    const select = page.locator('#app-main #onair-show');
    await expect(select.locator('option[value="ep-102"]')).toHaveCount(1);
    await select.selectOption('ep-102');
    await expect(page.getByRole('region', { name: 'جاهزية الحلقة' }).getByText('أضف فقرة إلى الرانداون.')).toBeVisible();
    await page.clock.setFixedTime(after);
    await visitScreen(page, '/on-air');
    await expect(select).toBeVisible();
    await expect(select.locator('option[value="ep-102"]')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

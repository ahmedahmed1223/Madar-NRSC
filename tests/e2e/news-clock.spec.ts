import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { sync } from './work-controls-helpers';

test('station and device preview one publication time without changing the submitted value', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { timezoneId: 'UTC', serviceWorkers: 'block' });
  try {
    const state = (await (await page.request.get('/api/v1/data')).json()).collections;
    const settings = state.settings[0];
    const id = 'news-clock-' + Date.now();
    const title = 'فحص توقيت الخبر في محطتين';
    const content = 'هذا نص تجريبي كامل يستخدم لاختبار عرض توقيت النشر في منطقة المحطة ومنطقة المراسل في آن واحد دون بث';
    await sync(page, [
      { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: {
        ...settings.d, defaultTimezone: 'Asia/Riyadh', dateTime: { ...settings.d.dateTime, timeBasis: 'station' },
        breakingDurationHours: 0.25, editorialByStation: {},
      } },
      { c: 'news', op: 'upsert', id, d: {
        ...state.news[0].d, id, title, content, status: 'UNDER_REVIEW', isBreaking: false, workflowLogs: [],
        scheduledDate: undefined, embargoUntil: undefined, deletedAt: undefined,
      } },
    ]);
    const news = async () => (await (await page.request.get('/api/v1/data')).json()).collections.news
      .find((row: {id: string}) => row.id === id);
    const review = await news();
    await sync(page, [{ c: 'news', id, op: 'upsert', baseV: review.v, d: { ...review.d, status: 'APPROVED' } }]);
    await page.goto('/news/' + id);
    await expect(page.getByText(/مدة العرض بعد النشر.*15 دقيقة/)).toBeVisible();
    const embargo = page.locator('#news-embargo');
    await embargo.fill('2030-01-01T01:15');
    const timing = page.getByLabel('عرض التوقيت').first();
    await expect(timing).toHaveValue('both');
    await expect(page.getByText(/UTC.*22:15/).first()).toBeVisible();
    await embargo.fill('');
    await page.getByRole('button', { name: 'جدولة النشر', exact: true }).filter({ visible: true }).first().click();
    const input = page.locator('#schedule-at-input');
    await input.fill('2030-01-01T01:15');
    const hint = page.locator('#schedule-clock');
    await expect(hint).toContainText('Asia/Riyadh');
    await expect(hint).toContainText('22:15');
    await hint.getByRole('combobox').selectOption('station');
    await expect(hint).not.toContainText('22:15');
    await expect(input).toHaveValue('2030-01-01T01:15');
    await expect(hint).toContainText('01:15');
    expect(errors).toEqual([]);
  } finally { await close(); }
});

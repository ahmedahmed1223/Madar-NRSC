import { test, expect } from '@playwright/test';
import { signIn } from './helpers';

test('source health, programme and studio impact, and station/device clocks are scoped to the selected setting', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block', timezoneId: 'Pacific/Honolulu' });
  try {
    // No feed is configured on the server. These read fixtures represent two monitored sources.
    const ids = ['quiet-wire', 'broken-wire'];
    await page.route('**/api/v1/data', async route => {
      const response = await route.fetch();
      const data = await response.json();
      const collections = data.collections;
      const row = (id: string, fields: object) => ({ id, v: 1, p: 1, d: { ...fields, id } });
      collections.sources.unshift(...ids.map(id => row(id, { name: id, feedEnabled: true, feedUrl: 'https://example.invalid/' + id, type: 'RSS' })));
      collections.programTypes.unshift(row('type-impact', { nameAr: 'حوار محلي' }));
      collections.programs.unshift(...[1, 2, 3].map(n => row('show-' + n, { ...collections.programs[0].d, typeId: 'type-impact', name: 'برنامج تجريبي ' + n })));
      collections.resources.unshift(row('studio-a', { name: 'إستديو الساحل', kind: 'STUDIO', isActive: true }),
        row('studio-b', { name: 'استديو الساحل', kind: 'STUDIO', isActive: true }));
      collections.bookings.unshift(...[1, 2].map(n => row('booking-' + n, { title: 'موعد ' + n, resourceId: 'studio-a', status: 'CONFIRMED',
        start: '2038-01-0' + n + 'T08:00Z', end: '2038-01-0' + n + 'T09:00Z' })));
      await route.fulfill({ response, json: data });
    });
    await page.route('**/api/v1/wires/status', route => route.fulfill({ json: { data: { feeds: ids.map((id, i) => ({
      sourceId: id, ok: !i, lastContentAt: '2026-01-01T08:00Z', checkedAt: '2026-01-03T08:00Z',
    })) } } }));
    const section = (name: RegExp) => page.getByRole('navigation', { name: 'أقسام الإعدادات' }).getByRole('button', { name }).click();
    await page.goto('/settings');
    await section(/الوكالات والمصادر/);
    await expect(page.locator('#source-row-quiet-wire')).toContainText('متصل بلا جديد منذ يوم');
    await expect(page.locator('#source-row-broken-wire')).toContainText('تعذّر الاتصال');
    await section(/أنواع البرامج/);
    const type = page.getByText('حوار محلي', { exact: true }).locator('..');
    for (const n of [1, 2, 3]) await expect(type).toContainText('برنامج تجريبي ' + n);
    await section(/التاريخ والوقت/);
    await expect(page.getByText('Pacific/Honolulu', { exact: true })).toBeVisible();
    await section(/قوائم الإنتاج/);
    await page.getByRole('tab', { name: 'الاستديوهات' }).click();
    await page.getByRole('button', { name: 'تعديل إستديو الساحل', exact: true }).click();
    const form = page.getByRole('form', { name: 'بيانات الاستديو' });
    await expect(form).toContainText('اسم مشابه في القائمة');
    await form.getByLabel('نشط').uncheck();
    for (const n of [1, 2]) await expect(form).toContainText('موعد ' + n);
    await form.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(form.getByRole('alert')).toContainText('انقل الحجوزات');
    expect(errors).toEqual([]);
  } finally { await close(); }
});

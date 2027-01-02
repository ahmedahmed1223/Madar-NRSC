import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('editing defers popup and display receipt, then expired notices stay searchable without acknowledgement', async ({ browser }) => {
  const writer = await signIn(browser, 'admin@akhbar.tv');
  const reader = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { page } = reader;
    const base = '/api/v1/announcements';
    const title = 'تعميم مؤقت ' + Date.now();
    await page.goto('/alerts');
    const search = page.getByRole('searchbox', { name: 'بحث في الإشعارات' });
    await search.fill(title);
    const published = await writer.page.request.post(base, {
      headers: { 'X-NRCS-Client': 'web' },
      data: { title, body: 'اختبار تأجيل العرض', presentation: 'popup', expiresAt: new Date(Date.now() + 120_000).toISOString() },
    });
    expect(published.ok()).toBe(true);
    const { row } = await published.json();
    const report = async () => (await (await writer.page.request.get(base + '/' + row.id + '/report')).json()).data;
    const refresh = () => Promise.all([
      page.waitForResponse(response => response.url().endsWith(base) && response.ok()),
      page.evaluate(() => window.dispatchEvent(new Event('focus'))),
    ]);
    await refresh();
    const alert = page.getByRole('alertdialog', { name: 'تعميم إداري جديد' });
    const history = page.getByRole('region', { name: 'الإشعارات والتنبيهات' });
    await expect(history).toContainText(title, { timeout: 22_000 });
    await expect(search).toBeFocused();
    await expect(alert).toHaveCount(0);
    expect(await report()).toMatchObject({ displayed: 0, acknowledged: 0 });
    await search.press('Tab');
    await expect(alert).toContainText(title);
    await expect.poll(async () => (await report()).displayed).toBe(1);
    await page.clock.setFixedTime(new Date(Date.now() + 240_000));
    await refresh();
    await expect(alert).toHaveCount(0);
    await history.getByRole('button', { name: 'منتهية الصلاحية', exact: true }).click();
    await expect(history).toContainText(title);
    await history.getByRole('button', { name: 'التفاصيل', exact: true }).click();
    await expect(page.getByRole('region', { name: 'تفاصيل الإشعار' })).toContainText('انتهت صلاحية التعميم');
    expect(await report()).toMatchObject({ displayed: 1, acknowledged: 0 });
  } finally {
    await reader.close();
    await writer.close();
  }
});

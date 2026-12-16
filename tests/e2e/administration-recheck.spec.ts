import { expect, test } from '@playwright/test';
import { openSettingsSection, signIn } from './helpers';

test('compares a partial import before writing and keeps backup, copy and live incidents separate', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  page.setDefaultTimeout(9000);
  try {
    const initial = (await (await page.request.get('/api/v1/data')).json()).collections.news[0];
    const overview = (await (await page.request.get('/api/v1/admin/overview')).json()).data;
    const storage = (await (await page.request.get('/api/v1/storage/status')).json()).data;
    const open = { level: 'warning', text: 'التحديث محجوب أثناء البث النشط.', owner: 'مسؤول البث' };
    const backup = { level: 'error', text: 'فشل النسخ الاحتياطي', owner: 'مسؤول الخادم', lastSuccessAt: '2026-12-05T12:00:00Z' };
    let repaired = false;
    await page.route('**/api/v1/admin/overview', route => route.fulfill({ json: { data: { ...overview, alerts: repaired ? [open] : [open, backup] } } }));
    await page.route('**/api/v1/storage/status', route => route.fulfill({ json: { data: {
      ...storage, primaryMedia: 'dropbox', primaryBackups: 'gdrive',
      share: { ...storage.share, mode: 'bridge', enabled: true, bridgeOnline: true },
      lastCopies: { dropbox: { state: 'FAILED', at: '2026-12-05T10:00:00Z' } },
      lastBackupDelivery: { status: 'ok', target: 'gdrive', at: '2026-12-05T12:00:00Z' },
    } } }));
    await page.goto('/settings');
    await openSettingsSection(page, 'البيانات');
    const incoming = { data: { NEWS: [{ id: initial.id, title: 'معاينة تعارض' }, { id: 'local-check-only', title: 'اختبار' }] },
      exportedAt: '2026-12-05T00:00:00.000Z' };
    await page.locator('#settings-panel-import-export input[type=file]').setInputFiles({
      name: 'partial.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(incoming)),
    });
    await expect(page.getByText(/NEWS\//)).toContainText(initial.id);
    await expect(page.getByText(/NEWS\//)).toContainText('2026-12-05');
    await page.keyboard.press('Escape');
    const after = (await (await page.request.get('/api/v1/data')).json()).collections.news;
    expect(after.some((row: { id: string }) => row.id === 'local-check-only')).toBe(false);
    expect(after.find((row: { id: string }) => row.id === initial.id).v).toBe(initial.v);
    await openSettingsSection(page, 'التخزين');
    await page.getByRole('tab', { name: 'الحفظ والنسخ' }).click();
    await page.getByText('وظائف وجهات التخزين المحفوظة وأثر التعطل').click();
    const table = page.locator('details').filter({ hasText: 'وظائف وجهات التخزين المحفوظة وأثر التعطل' }).first();
    await expect(table.getByRole('row').filter({ hasText: 'Dropbox' }).first()).toContainText('فشل النسخ');
    await expect(table.getByRole('row').filter({ hasText: 'جسر الشبكة' })).toContainText('متصل');
    await expect(table.getByRole('row').filter({ hasText: 'النسخ الاحتياطي' })).toContainText('Google Drive');
    await expect(table.getByRole('row').filter({ hasText: 'النسخ الاحتياطي' })).toContainText('12:00:00');
    await openSettingsSection(page, 'مراقبة النظام');
    const alerts = page.getByRole('list', { name: 'ما يحتاج تدخلاً' });
    await expect(alerts.getByRole('listitem')).toHaveCount(2);
    await expect(alerts).toContainText('آخر نجاح');
    repaired = true;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(alerts.getByRole('listitem')).toHaveCount(1);
    await expect(alerts).toContainText(open.text);
  } finally { await close(); }
});

import { expect, test } from '@playwright/test';
import { openSettingsSection, signIn } from './helpers';

test('monitor distinguishes registered media and local storage, then marks a failed refresh as stale', async ({ browser }, testInfo) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const overview = (await (await page.request.get('/api/v1/admin/overview')).json()).data;
    let fail = false;
    await page.route('**/api/v1/admin/overview', route => fail
      ? route.fulfill({ status: 503, json: { error: 'تعذر قراءة حالة النظام' } })
      : route.fulfill({ json: { data: { ...overview, alerts: [], jobs: [], integrations: [],
        storage: { ...overview.storage, disk: { freeBytes: 100000000000, totalBytes: 200000000000 }, uploads: { files: 26, bytes: 2500000000 },
          local: { status: 'complete', measuredAt: new Date().toISOString(),
            uploads: { files: 0, apparentBytes: 0, allocatedBytes: 0, complete: true },
            backups: { files: 2, apparentBytes: 1000000, complete: true },
            temporary: { files: 0, apparentBytes: 0, complete: true },
          },
          inventory: { recordedRemote: { files: 26, bytes: 2500000000 }, expectedLocal: { files: 0, bytes: 0 },
            recordedCopies: { files: 24, bytes: 2400000000 }, managedReferences: { files: 2, bytes: 100000000 },
            evicted: { files: 26, bytes: 2500000000 } },
        } } } }));
    await page.goto('/settings');
    await openSettingsSection(page, 'مراقبة النظام');
    const monitor = page.getByRole('region', { name: 'مراقبة النظام' });
    await expect(monitor.getByText('لا شيء يحتاج تدخلاً الآن.')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('monitor-desktop.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(monitor.getByText(/حجم الوسائط المسجّل/)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
    await page.screenshot({ path: testInfo.outputPath('monitor-mobile.png'), fullPage: true });
    fail = true;
    await monitor.getByRole('button', { name: 'تحديث', exact: true }).click();
    await expect(monitor.getByText('تعذر قراءة حالة النظام')).toBeVisible();
    await expect(monitor.getByText('لا شيء يحتاج تدخلاً الآن.')).toHaveCount(0);
    await expect(monitor.getByText(/آخر قراءة غير مؤكدة/)).toBeVisible();
    await expect(monitor.getByText(/حجم الوسائط المسجّل/)).toBeVisible();
    await expect(monitor.getByText(/ملفات محلية قِيست/)).toBeVisible();
    fail = false;
    await monitor.getByRole('button', { name: 'تحديث', exact: true }).click();
    await expect(monitor.getByText('لا شيء يحتاج تدخلاً الآن.')).toBeVisible();
  } finally { await close(); }
});

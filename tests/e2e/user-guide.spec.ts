import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('mobile guide reads work journeys and downloads the actual PDF', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await page.goto('/guide/work-journeys');
    await expect(page.getByRole('heading', { name: 'رحلات العمل حسب الدور', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'من تسجيل الإنجاز إلى اعتماد سجل العمل', exact: true })).toBeVisible();

    const workLog = page.getByRole('region', { name: 'من تسجيل الإنجاز إلى اعتماد سجل العمل', exact: true });
    await workLog.getByText('صور الخطوات من مدار', { exact: true }).click();
    const screenshot = workLog.getByRole('img', { name: /سجل العمل على الجوال/ });
    await expect(screenshot).toBeVisible();
    await expect(screenshot).toHaveJSProperty('naturalWidth', 390);

    const link = page.getByRole('link', { name: 'تنزيل الدليل PDF' });
    await expect(link).toBeVisible();
    const download = page.waitForEvent('download');
    await link.click();
    const file = await download;
    expect(file.suggestedFilename()).toBe('دليل-استخدام-مدار.pdf');
    expect(await file.failure()).toBeNull();
    const response = await page.request.get(file.url());
    expect(response.headers()['content-type']).toContain('application/pdf');
    expect((await response.body()).subarray(0, 5).toString()).toBe('%PDF-');
  } finally {
    await close();
  }
});

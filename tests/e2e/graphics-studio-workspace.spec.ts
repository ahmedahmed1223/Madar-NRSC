import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('the focused desktop studio fits the canvas and timeline between the layer and property panels', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', {
    serviceWorkers: 'block', viewport: { width: 1366, height: 768 },
  });
  try {
    await page.goto('/media/graphics-studio');
    const design = page.getByRole('region', { name: 'تصميم القالب', exact: true });
    await design.getByRole('button', { name: 'ملء شاشة التصميم' }).click();
    const leave = design.getByRole('button', { name: 'العودة إلى مساحة العمل' });
    await expect(leave).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('studio-focus.png'), animations: 'disabled' });
    for (const name of ['طبقات التصميم', 'خصائص الطبقة', 'الخط الزمني']) {
      const panel = design.getByRole('region', { name, exact: true });
      await expect(panel).toBeInViewport({ ratio: 0.99 });
    }
    await leave.click();
    await expect(design.getByLabel('اسم القالب', { exact: true })).toHaveValue('شارة تعريف');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('the mobile studio keeps edits and history while moving between sections and trying a local sample', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', {
    serviceWorkers: 'block', viewport: { width: 390, height: 844 },
    beforeNavigate: async page => { await page.addInitScript(() => localStorage.setItem('nrcs-ui-style', 'midone')); },
  });
  try {
    const writes: string[] = [];
    page.on('request', request => {
      if (request.url().includes('/graphics-studio/drafts') && request.method() !== 'GET') writes.push(request.method());
    });
    await page.goto('/media/graphics-studio');
    const name = page.getByLabel('اسم القالب', { exact: true });
    await expect(name).toBeEnabled();
    const layers = page.getByRole('region', { name: 'طبقات التصميم' });
    const properties = page.getByRole('region', { name: 'خصائص الطبقة' });
    const canvas = page.getByRole('group', { name: 'معاينة شارة تعريف', exact: true });
    await properties.getByLabel('نص المعاينة').fill('ضيف تجريبي');
    await expect(canvas).toContainText('ضيف تجريبي');
    await expect(properties.getByLabel('اسم الحقل')).toHaveValue('اسم الضيف');
    const visibility = layers.getByRole('button', { name: 'إظهار الطبقة 2 في المعاينة فقط' });
    await visibility.click();
    await expect(canvas).not.toContainText('ضيف تجريبي');
    await visibility.click();
    await page.getByRole('button', { name: 'خلفية البروفة' }).click();
    await expect(canvas).not.toContainText('بروفة');
    await properties.getByRole('button', { name: 'الحركة' }).click();
    await expect(properties.getByLabel('حركة الدخول')).toBeVisible();
    await properties.getByRole('button', { name: 'التصميم' }).click();
    await expect(properties.getByLabel('حجم الخط')).toBeVisible();
    await properties.getByRole('button', { name: 'الحقول' }).click();
    await expect(properties.getByLabel('نص المعاينة')).toHaveValue('ضيف تجريبي');
    await page.screenshot({ path: test.info().outputPath('studio-mobile.png'), animations: 'disabled' });
    await expect(page.getByRole('region', { name: 'معاينة شاشة البث الآمنة 16:9' })).toHaveCount(0);
    await expect(page.locator('iframe[title="محرر OGraf Studio"]')).toHaveCount(0);
    await name.fill('شارة المراسل');
    await page.getByRole('button', { name: 'إضافة نص', exact: true }).click();
    const navigation = page.getByRole('navigation', { name: 'أقسام استوديو الجرافيك' });
    for (const [label, heading] of [
      ['مسوداتي', 'مسوداتي في الجرافيك'], ['المراجعات', 'بانتظار المراجعة'],
      ['المكتبة المعتمدة', 'القوالب المعتمدة'], ['التصميم', 'تصميم القالب'],
    ]) {
      await navigation.getByRole('button', { name: label, exact: true }).click();
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeFocused();
    }
    await page.getByRole('button', { name: 'تجربة نماذج الشارات محليًا' }).click();
    await page.getByLabel('السطر الرئيسي', { exact: true }).fill('تجربة خاصة');
    await page.getByRole('button', { name: 'إخفاء نماذج الشارات' }).click();
    await expect(name).toHaveValue('شارة المراسل');
    await expect(page.getByRole('region', { name: 'الخط الزمني' }).getByRole('listitem')).toHaveCount(3);
    await page.getByRole('button', { name: 'تراجع', exact: true }).click();
    await expect(page.getByRole('region', { name: 'الخط الزمني' }).getByRole('listitem')).toHaveCount(2);
    expect(writes).toEqual([]);
    await page.getByRole('button', { name: 'حفظ المسودة', exact: true }).click();
    await expect(page.getByText('حُفظت المسودة في مدار.')).toBeVisible();
    expect(writes).toEqual(['PUT']);
    const root = '/api/v1/graphics-studio/drafts';
    const { items } = await (await page.request.get(root)).json();
    const saved = await (await page.request.get(root + '/' + encodeURIComponent(items[0].id))).json();
    expect(saved.source).not.toContain('ضيف تجريبي');
    expect(JSON.parse(saved.source).layers).toHaveLength(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

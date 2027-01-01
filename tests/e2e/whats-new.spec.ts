import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('saved changes follow moved items and survive copy edits, filtering and reload within the original workspace', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 320, height: 610 } });
  try {
    await page.goto('/whats-new');
    await page.getByLabel('بحث في ملاحظات الإصدارات').fill('10.10.1');
    const moved = page.getByRole('button', { name: /^حفظ التغيير اعرف رصيد إجازاتك/ });
    await moved.click();
    const key = await page.evaluate(() => Object.keys(localStorage).find(key => key.startsWith('["release-marks",'))!);
    const old = 'بطاقة رصيد الإجازات الشخصي حسب النوع والفترة، والمتاح والمستخدم المؤكد والمعلّق كتوقع مستقل، ومعاينة الخصم قبل الإرسال دون اعتماد تلقائي أو افتراض رصيد.';
    const other = 'قراءة سجلات المحطة والموظف بكفاءة أعلى مع حفظ التبعية التاريخية والصلاحيات.';
    await page.evaluate(({ key, old, other }) => {
      const saved = JSON.parse(localStorage.getItem(key)!);
      localStorage.setItem(key, JSON.stringify([old, ...saved, other, old + ' ']));
      localStorage.setItem(key + '-another', JSON.stringify([old]));
    }, { key, old, other });
    await page.reload();
    await page.getByLabel('نطاق المستجدات').selectOption('saved');
    await expect(page.getByRole('button', { name: /^حفظ التغيير / })).toHaveCount(2);
    await expect(moved).toHaveAttribute('aria-pressed', 'true');
    await moved.scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'test-results/whats-new-bookmark-320.png' });
    await page.getByLabel('بحث في ملاحظات الإصدارات').fill('10.9.0');
    await expect(moved).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^حفظ التغيير تفتح تقارير الموظفين/ })).toBeVisible();
    await page.getByLabel('بحث في ملاحظات الإصدارات').clear();
    await moved.click();
    await page.reload();
    await page.getByLabel('نطاق المستجدات').selectOption('saved');
    await expect(moved).toHaveCount(0);
    expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), key)).toEqual(['10.9.0:JAO9tSmYpnch', old + ' ']);
    expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key + '-another')!), key)).toEqual([old]);
  } finally { await close(); }
});

test('the release history groups historical changes by area', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv');
  try {
    await page.goto('/whats-new');
    const search = page.getByLabel('بحث في ملاحظات الإصدارات');
    await search.fill('5.0.1');
    const release = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'مدار 5 لغرفة الأخبار وإدارة البيانات' }) });
    await expect(release).toContainText('v5.0.1');
    await expect(release.getByRole('heading', { level: 3 })).toHaveText([
      'التحرير والإنتاج والتكليفات',
      'محذوفات الأقسام',
      'تخزين الوسائط باستخدام Dropbox',
      'النسخ الاحتياطية وتجربة الاستعادة',
      'مساحة الصلاحيات',
      'المزامنة ورفع الملفات',
    ]);
    await expect(release.getByText(/بصمات ملفات الوسائط/)).toBeVisible();
    await search.fill('4.8.2');
    await expect(page.getByRole('heading', { name: 'التخزين الأساسي وتنظيم التكليفات والنشرات' })).toBeVisible();
    await search.clear();
    const marks = page.getByRole('button', { name: /^حفظ التغيير / });
    await marks.nth(0).click();
    await marks.nth(1).click();
    await page.reload();
    await page.getByLabel('نطاق المستجدات').selectOption('saved');
    await expect(marks).toHaveCount(2);
    await page.getByLabel('نطاق المستجدات').selectOption('all');
    await search.fill('5.0.1');
    await expect(release).toBeVisible();
  } finally {
    await close();
  }
});

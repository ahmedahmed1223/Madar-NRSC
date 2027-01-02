import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('the seven 10.11 shortcuts open the named destinations or local controls', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const history = async () => {
      await page.goto('/whats-new');
      await page.getByLabel('بحث في ملاحظات الإصدارات').fill('10.11.0');
    };
    const row = (text: string) => page.getByRole('article').getByRole('listitem').filter({ hasText: text });
    await history();
    await row('ابحث عن الشاشة بالاسم').getByRole('button', { name: 'طريقة التخصيص' }).click();
    await expect(page).toHaveURL(/\/help\/getting-started$/);
    await expect(page.getByRole('article').getByText(/في القائمة الجانبية اختر «مبسّط»/)).toBeVisible();
    await history();
    await row('ابحث في التنبيهات').getByRole('button', { name: 'فتح القسم' }).click();
    await expect(page).toHaveURL(/\/alerts$/);
    await expect(page.getByLabel('بحث في الإشعارات')).toBeVisible();
    await history();
    await row('حدّد التبعية الإدارية').getByRole('button', { name: 'فتح القسم' }).click();
    await expect(page).toHaveURL(/\/users$/);
    await expect(page.getByRole('button', { name: 'التبعية الإدارية', exact: true })).toBeVisible();
    await history();
    await row('الرمز التعبيري').getByRole('button', { name: 'فتح القسم' }).click();
    await expect(page).toHaveURL(/\/messages$/);
    await expect(page.getByRole('heading', { name: 'المراسلات', exact: true })).toBeVisible();
    await history();
    await row('خطوات التشغيل والإغلاق').getByRole('button', { name: 'تطبيقات الاستوديو' }).click();
    await expect(page).toHaveURL(/\/studio-apps$/);
    await expect(page.getByRole('heading', { name: 'تطبيقات الاستوديو', exact: true })).toBeVisible();
    await history();
    await row('ما إنجازاتي').getByRole('button', { name: 'فتح المساعد' }).click();
    const dock = page.getByRole('complementary', { name: 'مساحة مساعد مدار' });
    await expect(dock).toBeVisible();
    await expect(dock.getByRole('button', { name: 'محادثة عامة', exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/whats-new$/);
    await history();
    await row('الرمز التعبيري').getByRole('button', { name: /^حفظ التغيير/ }).click();
    await row('تبقى التغييرات').getByRole('button', { name: 'عرض المحفوظات' }).click();
    await expect(page.getByLabel('نطاق المستجدات')).toHaveValue('saved');
    await expect(page.getByLabel('بحث في ملاحظات الإصدارات')).toHaveValue('');
    await expect(page.getByRole('article').getByRole('listitem')).toHaveCount(1);
    await expect(row('الرمز التعبيري')).toBeVisible();
  } finally { await close(); }
});

test('restricted roles keep permitted release links and saved text without gaining admin actions', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    await page.goto('/whats-new');
    const scope = page.getByLabel('نطاق المستجدات');
    const search = page.getByLabel('بحث في ملاحظات الإصدارات');
    await search.fill('10.11.0');
    const restricted = page.getByRole('listitem').filter({ hasText: 'حدّد التبعية الإدارية' });
    await expect(restricted).toBeVisible();
    await expect(restricted.getByRole('button', { name: 'فتح القسم' })).toHaveCount(0);
    await restricted.getByRole('button', { name: /^حفظ التغيير/ }).click();
    await scope.selectOption('saved');
    await expect(restricted).toBeVisible();
    await expect(restricted.getByRole('button', { name: 'فتح القسم' })).toHaveCount(0);
    await scope.selectOption('role');
    await expect(restricted).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'طريقة التخصيص' })).toBeVisible();
    await search.fill('10.10.1');
    await page.getByRole('listitem').filter({ hasText: 'تظهر تنبيهاتك على زر الجرس' })
      .getByRole('button', { name: 'فتح القسم' }).click();
    await expect(page).toHaveURL(/\/alerts$/);
    await expect(page.getByLabel('بحث في الإشعارات')).toBeVisible();
  } finally { await close(); }
});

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

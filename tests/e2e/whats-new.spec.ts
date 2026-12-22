import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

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

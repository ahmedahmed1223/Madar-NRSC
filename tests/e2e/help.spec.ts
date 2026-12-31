import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';
import { HELP_ARTICLES } from '../../src/content/help';

test('help exposes comprehensive guides and searches full article contents', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'producer@akhbar.tv');
  await openNav(page, 'المساعدة');
  const nav = page.getByRole('navigation', { name: 'موضوعات المساعدة' });
  await expect(nav.getByRole('button')).toHaveCount(HELP_ARTICLES.length);
  for (const title of ['دليل الأدوار والصلاحيات', 'حماية المسودات والتحديث العرضي',
    'جدول البث والتقويم', 'العمل الجماعي وتسليم الورديات', 'حل المشكلات والأسئلة الشائعة',
    'أمان الحساب وحماية المحتوى', 'التقارير وسجل التدقيق وحالة النظام', 'تسليم الوردية ومواعيد المراجعة']) {
    await nav.getByRole('button').filter({ hasText: title }).click();
    await expect(page.getByRole('article').getByRole('heading', { name: title, exact: true })).toBeVisible();
  }
  await page.getByRole('searchbox', { name: 'بحث في المساعدة' }).fill('تحديث عرضي');
  // Every guide that mentions it matches (Arabic-aware: «التحديث العرضي»); the best match comes first.
  await expect(nav.getByRole('button').first()).toContainText('حماية المسودات والتحديث العرضي');
  await expect(nav.getByRole('button')).not.toHaveCount(HELP_ARTICLES.length);
  await expect(page.getByRole('article')).toContainText('افتح النموذج نفسه بالحساب نفسه');
  await page.getByRole('searchbox', { name: 'بحث في المساعدة' }).fill('لايوجدهذاالموضوع');
  await expect(page.getByText('لا توجد نتائج. جرّب كلمات أخرى.')).toBeVisible();
  expect(errors).toEqual([]);
  await close();
});

test('help keeps recovery guidance readable on a phone and filters by department', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'producer@akhbar.tv', {
    viewport: { width: 390, height: 844 },
  });
  await openNav(page, 'المساعدة');
  await page.getByRole('checkbox', { name: 'ما يخص قسمي فقط' }).check();
  const nav = page.getByRole('navigation', { name: 'موضوعات المساعدة' });
  await expect(nav.getByRole('button').filter({ hasText: 'كتابة خبر وإرساله للمراجعة' })).toHaveCount(0);
  await nav.getByRole('button').filter({ hasText: 'حماية المسودات والتحديث العرضي' }).click();
  await expect(page.getByRole('article')).toContainText('هذه ليست نسخة احتياطية مؤسسية');
  await expect(page.getByRole('article').getByRole('heading', { name: 'حماية المسودات والتحديث العرضي', exact: true })).toBeFocused();
  const directLink = page.getByRole('article').getByRole('link', { name: 'رابط الموضوع' });
  await expect(directLink).toHaveAttribute('href', /^\/help\/[^/]+$/);
  const directPath = await directLink.getAttribute('href');
  await page.goto(directPath!);
  await expect(page.getByRole('article').getByRole('heading', { name: 'حماية المسودات والتحديث العرضي', exact: true })).toBeVisible();
  const search = page.getByRole('searchbox', { name: 'بحث في المساعدة' });
  const tours = page.locator('#help-tours-title');
  expect(await search.evaluate((el, target) => !!(el.compareDocumentPosition(document.querySelector(target)!) & Node.DOCUMENT_POSITION_FOLLOWING), '#help-tours-title')).toBe(true);
  await expect(tours).toBeAttached();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/help-mobile.png', fullPage: true });
  expect(errors).toEqual([]);
  await close();
});

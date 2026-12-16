import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';
import { expectTextContrast } from './theme-contrast';

test('staff find the Academy in Help and can practice according to their permissions without mutating work', async ({ browser }, info) => {
  const reporter = await signIn(browser, 'reporter@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const producer = await signIn(browser, 'producer@akhbar.tv', { serviceWorkers: 'block' });
  const trainee = await signIn(browser, 'trainee@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { page } = reporter;
    await openNav(page, 'المساعدة');
    const academy = page.getByRole('link', { name: /أكاديمية مدار/ });
    await expect(academy).toBeVisible();
    const writes: string[] = [];
    page.on('request', request => {
      const pathname = new URL(request.url()).pathname;
      if (/\/api\//.test(pathname) && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())) writes.push(pathname);
    });
    await academy.click();
    await expect(page).toHaveURL(/\/help\/academy$/);
    await expect(page.getByRole('heading', { name: 'أكاديمية مدار' })).toBeVisible();
    await page.getByText('بروفة تسليم بلاغ بين المراسل والديسك').click();
    await page.getByLabel('اسم المراسل').fill('نور');
    await page.getByLabel('اسم الديسك').fill('عمر');
    for (const name of ['بدء البروفة', 'تسليم البلاغ للديسك', 'اعتماد البلاغ']) {
      await page.getByRole('button', { name, exact: true }).click();
    }
    await page.getByText('الدليل · إنشاء الخبر').click();
    await expect(page.getByText('اختر القسم والمصدر والأولوية، وأضف الوسوم.')).toBeVisible();
    await page.getByText('إعادة للمراسل لاستكمال المصدر').click();
    await page.getByLabel(/استعد البلاغ/).fill('بلدية المدينة');
    await page.getByText('تصحيح وإعادة التسليم').click();
    await page.getByText('تأكيد استلام البلاغ المصحح').click();
    await expect(page.getByText(/عمر · تعطل القرار/)).toBeVisible();
    await expect(page.getByText(/نور · تصحيح المصدر والتسليم الثاني/)).toBeVisible();
    await expect(page.getByText(/عمر · استلام البلاغ المصحح/)).toBeVisible();
    await expect(page.getByText('تجهيز ترتيب فقرات الحلقة', { exact: true })).toHaveCount(0);
    const reporterPath = page.locator('details').filter({ has: page.getByText('رحلة المراسل', { exact: true }) }).first();
    await expect(reporterPath).toBeVisible();
    await reporterPath.locator('summary').click();
    const simulatedSteps = reporterPath.locator('fieldset');
    await expect(simulatedSteps).toHaveCount(5);
    for (let index = 0; index < 5; index += 1) {
      await simulatedSteps.nth(index).getByRole('radio').first().check();
    }
    await reporterPath.getByRole('button', { name: 'مراجعة نتيجة المحاكاة' }).click();
    await expect(reporterPath.getByRole('status')).toContainText('اجتزت المحاكاة');
    await reporterPath.getByRole('button', { name: 'فتح الأخبار', exact: true }).click();
    await expect(page).toHaveURL(/\/news$/);
    await page.goto('/help/academy');
    const exercise = page.locator('summary').filter({ hasText: 'من المعلومة إلى مسودة خبر' });
    await exercise.focus();
    await page.keyboard.press('Enter');
    const item = page.locator('details').filter({ has: exercise });
    await item.getByRole('radio', { name: /أنشر النسخة/ }).check();
    await item.getByRole('button', { name: 'مراجعة الإجابة' }).click();
    await expect(item.getByRole('status')).toContainText('جرّب خيارًا آخر');
    await item.getByRole('radio', { name: /أحفظ مسودة/ }).check();
    await item.getByRole('button', { name: 'مراجعة الإجابة' }).click();
    await expect(item.getByRole('status')).toContainText('إجابة صحيحة');
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: info.outputPath('madar-academy-mobile.png') });
    expect(writes.filter(path => /sync|on-air|playout|\/cg\//.test(path))).toEqual([]);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    await page.screenshot({ path: info.outputPath('madar-academy-dark-mobile.png'), animations: 'disabled' });
    const pathCard = page.locator('details').filter({ has: page.getByText('رحلة المراسل', { exact: true }) }).first();
    await expectTextContrast(pathCard.locator('summary'));
    await expectTextContrast(page.locator('label:has(input:checked)').first());
    const exerciseCard = page.locator('details').filter({ has: page.getByText('من المعلومة إلى مسودة خبر', { exact: true }) }).first();
    await expectTextContrast(exerciseCard.locator('summary'));
    await expectTextContrast(exerciseCard.locator('form > p').first());
    await expectTextContrast(exerciseCard.getByRole('status').locator('p').first());
    await page.evaluate(() => document.documentElement.classList.remove('dark'));
    await page.reload();
    await expect(page.getByRole('heading', { name: 'أكاديمية مدار' })).toBeVisible();
    await page.getByRole('link', { name: 'المساعدة', exact: true }).click();
    await expect(page).toHaveURL(/\/help$/);

    await producer.page.goto('/help/academy');
    const episodeExercise = producer.page.locator('summary').filter({ hasText: 'تجهيز ترتيب فقرات الحلقة' });
    await expect(producer.page.getByText('رحلة المنتج', { exact: true })).toBeVisible();
    await expect(episodeExercise).toBeVisible();
    await episodeExercise.click();
    await producer.page.evaluate(() => document.fonts.ready);
    await producer.page.screenshot({ path: info.outputPath('madar-academy-desktop.png') });
    await trainee.page.goto('/help/academy');
    await expect(trainee.page.getByText('استلام العمل في بداية المناوبة', { exact: true })).toBeVisible();
    await expect(trainee.page.getByText('رحلة مسؤول النظام', { exact: true })).toHaveCount(0);
    await expect(trainee.page.getByText('مراجعة الخبر قبل اعتماده', { exact: true })).toHaveCount(0);
    await expect(trainee.page.getByText('فحص الرانداون قبل الهواء', { exact: true })).toHaveCount(0);
    expect(reporter.errors).toEqual([]);
  } finally {
    await reporter.close();
    await producer.close();
    await trainee.close();
  }
});

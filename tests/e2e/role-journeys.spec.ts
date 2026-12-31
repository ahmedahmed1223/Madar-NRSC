import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { openNav, signIn } from './helpers';

const journeys = [
  { role: 'SUPER_ADMIN', email: 'admin@akhbar.tv', screens: ['المستخدمون والصلاحيات', 'الإعدادات', 'سجل التدقيق'] },
  { role: 'ADMIN', email: 'director@akhbar.tv', screens: ['وضع الهواء', 'التقارير', 'جدول الدوام'] },
  { role: 'EDITOR', email: 'editor@akhbar.tv', screens: ['الأخبار', 'النشرات', 'المهام'] },
  { role: 'JOURNALIST', email: 'journalist@akhbar.tv', screens: ['الأخبار', 'المهام', 'حجز الموارد'] },
  { role: 'PRODUCER', email: 'producer@akhbar.tv', screens: ['البرامج', 'الحلقات', 'الضيوف'] },
  { role: 'PRESENTER', email: 'presenter@akhbar.tv', screens: ['الحلقات', 'وضع الهواء', 'شاشة الاستديو'] },
  { role: 'REPORTER', email: 'reporter@akhbar.tv', screens: ['أجندة التغطية', 'الأخبار', 'المهام'] },
  { role: 'MEDIA', email: 'media@akhbar.tv', screens: ['طلبات الأقسام', 'مكتبة الوسائط', 'المهام'] },
  { role: 'CREW', email: 'crew@akhbar.tv', screens: ['طلبات الأقسام', 'جدول الدوام', 'شاشة الاستديو'] },
  { role: 'VIEWER', email: 'trainee@akhbar.tv', screens: ['الأخبار', 'الحلقات', 'مكتبة الوسائط'] },
];

const fullMatrix = process.env.MADAR_UX_SWEEP === 'full';

for (const journey of journeys) {
  test(`${journey.role}: signs in and follows the core read-only journey`, async ({ browser }, info) => {
    const { page, errors, close } = await signIn(browser, journey.email);
    const matrix: Array<{ screen: string; theme: string; width: number; overflow: number; rtl: boolean; actualTheme: string }> = [];
    for (const screen of journey.screens) {
      await openNav(page, screen);
      await expect(page.locator('main h1').first()).toBeVisible();
      await expect(page.locator('main')).not.toContainText('حدث خطأ غير متوقع');
      if (fullMatrix) {
        // The broad administrator sweep already measures all routes. Here
        // exercise each role's actual allowed screens on common work devices.
        for (const theme of ['light', 'dark'] as const) {
          await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
          for (const width of [390, 768, 1366]) {
            await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
            await expect(page.locator('main h1').first()).toBeVisible();
            await expect(page.locator('main')).not.toContainText('حدث خطأ غير متوقع');
            const result = await page.locator('main').evaluate(async main => {
              await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
              const doc = document.documentElement;
              return { overflow: Math.ceil(Math.max(0, doc.scrollWidth - doc.clientWidth, main.scrollWidth - main.clientWidth)),
                rtl: getComputedStyle(main).direction === 'rtl', actualTheme: doc.classList.contains('dark') ? 'dark' : 'light' };
            });
            matrix.push({ screen, theme, width, ...result });
          }
        }
        // Continue normal sidebar navigation at a laptop width.
        await page.setViewportSize({ width: 1366, height: 900 });
        await page.emulateMedia({ colorScheme: 'light' });
        writeFileSync(info.outputPath('role-matrix.json'), JSON.stringify(matrix));
      }
    }
    if (journey.role === 'VIEWER') {
      await openNav(page, 'الأخبار');
      await expect(page.getByRole('button', { name: 'إنشاء خبر جديد' })).toHaveCount(0);
      await expect(page.locator('button[title="تحرير الخبر"]')).toHaveCount(0);
    }
    if (!['SUPER_ADMIN', 'ADMIN', 'EDITOR'].includes(journey.role)) {
      await expect(page.locator('aside nav button', { hasText: 'المستخدمون والصلاحيات' })).toHaveCount(0);
      await expect(page.locator('aside nav button', { hasText: 'الإعدادات' })).toHaveCount(0);
    }
    expect(errors).toEqual([]);
    if (fullMatrix) expect(matrix.filter(item => item.overflow > 2 || !item.rtl || item.theme !== item.actualTheme)).toEqual([]);
    await close();
  });
}

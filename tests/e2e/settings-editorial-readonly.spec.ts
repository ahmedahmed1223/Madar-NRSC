import { expect, test } from '@playwright/test';
import { openSettingsSection, signIn } from './helpers';

test('MDR-007: reordered stored editorial keys do not mark read-only navigation dirty', async ({ browser }) => {
  let fixtureReads = 0;
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 1440, height: 900 },
    serviceWorkers: 'block',
    beforeNavigate: async page => {
      await page.route('**/api/v1/data', async route => {
        const response = await route.fetch();
        if (!response.ok()) return route.fulfill({ response });
        const json = await response.json();
        const row = json.collections?.settings?.[0];
        if (row) {
          fixtureReads++;
          row.d.editorialPublishing = {
            draftTitleUndo: { windowMinutes: 12, enabled: true },
            stylebook: { numbers: 'keep', dates: 'keep', terms: [], currencies: 'keep' },
            preferredTags: ['#اختبار'],
          };
        }
        return route.fulfill({ response, json });
      });
    },
  });
  try {
    await page.goto('/settings');
    await openSettingsSection(page, 'الأخبار والتحرير');
    const stylebook = page.getByRole('region', { name: 'دليل الأسلوب والنشر الرقمي' });
    const tags = stylebook.getByLabel('الوسوم المفضلة لـ X وTelegram');
    await expect(tags).toHaveValue('#اختبار');
    expect(fixtureReads).toBeGreaterThan(0);
    await expect(stylebook.getByRole('button', { name: 'حفظ دليل الأسلوب والوسوم' })).toBeDisabled();
    await openSettingsSection(page, 'النشرات');
    await expect(stylebook).toBeHidden();
    await expect(page.getByRole('alertdialog', { name: 'تغييرات غير محفوظة' })).toBeHidden();

    await openSettingsSection(page, 'الأخبار والتحرير');
    await tags.fill('#تعديل_اختباري');
    await openSettingsSection(page, 'النشرات');
    await expect(page.getByRole('alertdialog', { name: 'تغييرات غير محفوظة' })).toBeVisible();
  } finally {
    await close();
  }
});

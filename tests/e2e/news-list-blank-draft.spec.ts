import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('news list reopens its untouched tab without adopting edited, explicit or restored drafts', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', {
    serviceWorkers: 'block',
    beforeNavigate: async page => {
      await page.route('**/*', route => {
        const host = new URL(route.request().url()).hostname;
        return ['localhost', '127.0.0.1', '[::1]'].includes(host) ? route.continue() : route.abort();
      });
    },
  });
  try {
    const tabs = page.getByRole('navigation', { name: 'مسودات الأخبار المفتوحة' });
    const tab = (n: number) => tabs.getByRole('button', { name: `مسودة ${n}`, exact: true });
    const body = page.locator('#news-body-editor [contenteditable=true]');
    const createFromList = async () => {
      await openNav(page, 'الأخبار');
      await page.locator('#app-main').getByRole('button', { name: 'إنشاء خبر جديد', exact: true }).click();
      await expect(body).toBeVisible();
    };

    await createFromList();
    await expect(page).toHaveURL(/\/news\/new\?.*draft=/);
    const first = page.url();
    for (let i = 0; i < 8; i++) {
      await createFromList();
      await expect(tab(1)).toHaveAttribute('aria-current', 'true');
      await expect(tab(2)).toHaveCount(0);
      await expect(page).toHaveURL(first);
    }

    // Body only, leaving before the normal autosave timer expires.
    await body.fill('تحرير محفوظ دون عنوان');
    await createFromList();
    await expect(tab(2)).toHaveAttribute('aria-current', 'true');
    await expect(body).toHaveText('');
    await tabs.getByRole('button', { name: 'مسودة جديدة', exact: true }).click();
    await expect(tab(3)).toHaveAttribute('aria-current', 'true');
    await createFromList();
    await expect(tab(2)).toHaveAttribute('aria-current', 'true');
    await expect(tab(3)).toBeVisible();

    // After reload a local reference alone cannot prove the draft was untouched.
    await page.reload();
    await expect(body).toBeVisible();
    await createFromList();
    await expect(tab(4)).toHaveAttribute('aria-current', 'true');
    await tab(1).click();
    await expect(body).toHaveText('تحرير محفوظ دون عنوان');
  } finally {
    await close();
  }
});

import { expect, test } from '@playwright/test';
import { openNav, signIn, stationDay } from './helpers';
import { mp3Fixture } from '../uploadFixtures';

test('library uploads opt into one persistent station-day folder and leave ordinary uploads at the root', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await openNav(page, 'مكتبة الوسائط');
    const parts = (await stationDay(page)).split('-');
    const folders = page.getByRole('region', { name: 'مجلدات الوسائط' });
    const path = folders.getByRole('navigation', { name: 'مسار المجلد' });
    const root = path.getByRole('button', { name: 'المكتبة', exact: true });
    const children = folders.getByRole('list', { name: 'المجلدات', exact: true });
    const stamp = Date.now();
    const preview = (title: string) => page.getByRole('button', { name: 'معاينة المادة: ' + title, exact: true });
    const first = 'نشرة الصباح ' + stamp;
    const second = 'نشرة المساء ' + stamp;
    const ordinary = 'مادة في الجذر ' + stamp;

    await folders.getByRole('button', { name: 'رفع إلى مجلد اليوم', exact: true }).click();
    await expect(page.getByTestId('library-date-path')).toHaveText(parts.join('/'));
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('library-date-path')).toHaveCount(0);
    await expect(children.getByRole('button', { name: parts[0], exact: true })).toHaveCount(0);

    const upload = async (title: string, mode: 'opt-in' | 'reuse' | 'opt-out') => {
      await expect(root).toHaveAttribute('aria-current', 'page');
      await page.getByRole('button', { name: 'رفع مادة وسائط جديدة' }).click();
      const today = page.getByRole('checkbox', { name: 'الحفظ في مجلد اليوم', exact: true });
      const datePath = page.getByTestId('library-date-path');
      await expect(today).toBeVisible();
      const dated = mode !== 'opt-out';
      await expect(today).toBeChecked({ checked: mode !== 'opt-in' });
      if (mode === 'opt-in') await expect(datePath).toBeHidden();
      if (mode !== 'reuse') await today.setChecked(dated);
      if (dated) await expect(datePath).toContainText(parts.join('/'));
      else await expect(datePath).toBeHidden();
      const file = 'report-' + stamp + '-' + mode;
      await page.locator('#media-file-input').setInputFiles({ name: file + '.mp3', mimeType: 'audio/mpeg', buffer: mp3Fixture });
      const headline = page.getByLabel('عنوان المادة أو الملف');
      await expect(headline).toHaveValue(file);
      await headline.fill(title);
      await page.getByRole('button', { name: 'حفظ في مكتبة مدار' }).click();
      await expect(path.getByRole('button')).toHaveText(dated ? ['المكتبة', ...parts] : ['المكتبة']);
      await expect(preview(title)).toBeVisible();
    };

    await upload(first, 'opt-in');
    await root.click();
    await folders.getByRole('button', { name: 'مجلد اليوم', exact: true }).click();
    await expect(preview(first)).toBeVisible();
    await root.click();
    await page.setViewportSize({ width: 360, height: 800 });
    await upload(second, 'reuse');
    await expect(preview(first)).toBeVisible();

    // Reload only after the outstanding background reads have settled. WebKit
    // reports requests cancelled by a hard navigation as page errors.
    await page.waitForLoadState('networkidle');
    await page.reload();
    await root.click();
    await upload(ordinary, 'opt-out');
    await expect(preview(first)).toHaveCount(0);
    await expect(preview(second)).toHaveCount(0);
    // Only match children, since the day can have the same name as the month.
    for (const name of parts) {
      const next = children.getByRole('button', { name, exact: true });
      await expect(next).toHaveCount(1);
      await next.click();
    }
    await expect(path.getByRole('button')).toHaveText(['المكتبة', ...parts]);
    await expect(preview(first)).toBeVisible();
    await expect(preview(second)).toBeVisible();
    await expect(preview(ordinary)).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

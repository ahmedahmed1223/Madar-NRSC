import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { signIn } from './helpers';

test('R-T08 management reports share a scoped preview, ordered layouts, documents, clipboard and RTL navigation', async ({
  browser,
}, info) => {
  test.setTimeout(170000);
  const session = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const p = session.page;
    await p.goto('/reports');
    const nav = p.getByRole('navigation', { name: 'أقسام التقارير' });
    const menu = p.locator('#report-section-rail');
    await expect(nav.getByRole('button', { name: 'نظرة عامة' })).toHaveAttribute('aria-current', 'page');
    for (const width of [1366, 1024, 768, 390, 320]) {
      await p.setViewportSize({ width, height: 820 });
      expect(await menu.evaluate((n) => n.scrollWidth - n.clientWidth)).toBeLessThanOrEqual(1);
      expect((await nav.boundingBox())!.height).toBeLessThan(84);
      await p.screenshot({ path: info.outputPath('report-list-' + width + '.png'), animations: 'disabled' });
      await nav.getByRole('button', { name: 'عرض كل أقسام التقارير' }).click();
      await expect(nav.getByRole('searchbox')).toBeFocused();
      await expect(nav.getByRole('button', { name: 'توفر الموظفين' })).toBeVisible();
      expect(await menu.evaluate((n) => n.scrollWidth - n.clientWidth)).toBeLessThanOrEqual(1);
      await p.screenshot({ path: info.outputPath('report-list-open-' + width + '.png'), animations: 'disabled' });
      await p.keyboard.press('Escape');
      await expect(nav.getByRole('button', { name: 'عرض كل أقسام التقارير' })).toBeFocused();
    }
    await p.setViewportSize({ width: 1366, height: 820 });
    await nav.getByRole('button', { name: 'عرض كل أقسام التقارير' }).click();
    await nav.getByRole('searchbox', { name: 'بحث في التقارير' }).fill('العاجل');
    await nav.getByRole('button', { name: 'لوحة الإدارة والتشغيل' }).click();
    await expect(p).toHaveURL(/reports\/management$/);
    const dash = p.getByRole('region', { name: 'لوحة الإدارة والتشغيل' });
    const select = dash.getByRole('combobox', { name: 'نوع تقرير الإدارة' });
    const outputs = dash.getByRole('group', { name: 'تصدير تقرير الإدارة' });
    const more = dash.getByRole('button', { name: 'التصفية', exact: true });
    await expect(outputs).toBeVisible();
    await expect(select).toHaveValue('graphics');
    await more.click();
    await expect(dash.locator('summary').getByText('محطة الموظف وقت الأمر', { exact: true })).toBeVisible();
    await expect(dash.locator('summary').getByText('محطة البث', { exact: true })).toBeVisible();
    await select.selectOption('usage');
    await expect(select).toHaveValue('usage');
    await expect(outputs).toBeVisible();
    await more.click();
    await expect(dash.getByLabel('الموظف', { exact: true }).first()).toBeVisible();
    await more.click();
    for (const width of [320, 390, 768, 1024, 1366, 1440]) {
      await p.setViewportSize({ width, height: 850 });
      for (const dark of [false, true]) {
        await p.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), dark);
        await expect
          .poll(() => p.locator('#app-main').evaluate((n) => n.scrollWidth - n.clientWidth))
          .toBeLessThanOrEqual(2);
        await p.screenshot({
          path: info.outputPath('management-' + width + '-' + (dark ? 'dark' : 'light') + '.png'),
          animations: 'disabled',
        });
      }
    }
    await p.evaluate(() =>
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            document.body.dataset.summary = text;
          },
        },
      }),
    );
    const keys = await select.locator('option').evaluateAll((items) => items.map((o) => (o as HTMLOptionElement).value));
    expect(keys).toEqual(expect.arrayContaining(['usage', 'graphics', 'production', 'workLog', 'tasks', 'roster']));
    for (const key of keys) {
      if ((await select.inputValue()) !== key) await select.selectOption(key);
      await expect(select).toHaveValue(key);
      await expect(outputs).toBeVisible();
      const title = await dash.getByRole('heading', { level: 2 }).first().innerText();
      await outputs.getByRole('button', { name: 'نسخ الملخص كنقاط' }).click();
      await expect.poll(() => p.evaluate(() => document.body.dataset.summary)).toContain(title);
      for (const [name, path] of [
        ['Excel', 'xl/worksheets/sheet1.xml'],
        ['Word', 'word/document.xml'],
      ]) {
        const download = p.waitForEvent('download', { timeout: 14000 });
        await outputs.getByRole('button', { name, exact: true }).click();
        const file = await download;
        const zip = await JSZip.loadAsync(await readFile(await file.path()));
        expect(await zip.file(path)?.async('string')).toContain(title);
      }
      await outputs.getByRole('button', { name: 'طباعة / PDF' }).click();
      const preview = p.locator('iframe[title^="معاينة المستند"]');
      await expect(preview.contentFrame().locator('body')).toContainText(title);
      await p.keyboard.press('Escape');
      await expect(preview).toHaveCount(0);
    }
    await select.selectOption('production');
    await expect(outputs).toBeVisible();
    const summary = dash.locator('summary').filter({ hasText: 'تخصيص التقرير والقوالب' });
    await summary.click();
    await dash.getByLabel('عنوان التقرير').fill('تقرير الاختبار التشغيلي');
    await dash.getByRole('button', { name: 'تقديم الاتجاه اليومي' }).click();
    await dash.getByRole('button', { name: 'حفظ القالب', exact: true }).click();
    await expect(dash.getByText(/حُفظ القالب/)).toBeVisible();
    await p.reload();
    await select.selectOption('production');
    await expect(outputs).toBeVisible();
    await summary.click();
    await dash.getByLabel('قالب التقرير').selectOption({ label: 'تقرير الاختبار التشغيلي · شخصي' });
    await expect(dash.getByRole('heading', { name: 'تقرير الاختبار التشغيلي' })).toBeVisible();
    await summary.click();
    await dash.getByRole('button', { name: /أخبار أُنشئت/ }).click();
    await expect(dash.getByRole('button', { name: /عرض الكل/ })).toBeVisible();
    await dash.getByRole('button', { name: /عرض الكل/ }).click();
    await expect(outputs).toBeVisible();
    expect(session.errors).toEqual([]);
  } finally {
    await session.close();
  }
});

test('search Arabic employee options without changing a selection if dismissed', async ({ browser }) => {
  const session = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const p = session.page;
    await p.goto('/roster');
    const field = p
      .locator('select')
      .filter({ has: p.locator('option', { hasText: 'جميع موظفي القسم' }) })
      .first();
    await expect(field).toBeVisible();
    const next = await field
      .locator('option')
      .nth(1)
      .evaluate((o: HTMLOptionElement) => ({ name: o.label, id: o.value }));
    const search = field.locator('..').getByRole('button', { name: 'بحث بالاسم' });
    const dialog = p.getByRole('dialog', { name: 'بحث بالاسم' });
    const original = await field.inputValue();
    await search.click();
    await dialog.getByRole('searchbox').fill('اسم غير مطابق');
    await expect(dialog.getByText('لا يوجد اسم مطابق.')).toBeVisible();
    await p.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(field).toHaveValue(original);
    await search.click();
    await dialog.getByRole('searchbox').fill(next.name);
    await dialog.getByRole('button', { name: next.name }).first().click();
    await expect(field).toHaveValue(next.id);
    await expect(dialog).toHaveCount(0);
    expect(session.errors).toEqual([]);
  } finally {
    await session.close();
  }
});

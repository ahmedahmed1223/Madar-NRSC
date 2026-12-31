import { expect, test } from '@playwright/test';
import { openSettingsSection, signIn } from './helpers';
import { visitScreen } from './ux-navigation';

for (const theme of ['light', 'dark'] as const) {
  test(`roster filters contain long Arabic department names in ${theme} mode`, async ({ browser }, info) => {
    const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
      viewport: { width: 1280, height: 720 }, serviceWorkers: 'block', locale: 'ar',
      beforeNavigate: async page => {
        await page.addInitScript(value => localStorage.setItem('nrcs-theme', value), theme);
      },
    });
    try {
      await visitScreen(page, '/roster');
      const main = page.locator('main');
      const department = main.getByRole('combobox', { name: 'القسم', exact: true });
      const period = main.getByRole('combobox', { name: 'الفترة', exact: true });
      await expect(department).toBeEnabled();
      expect(await page.locator('html').evaluate(root => root.classList.contains('dark'))).toBe(theme === 'dark');
      // Retain both demo IDs and React handlers. Only the displayed option text is synthetic.
      const name = 'قسم التغطية الميدانية وإعداد التقارير الإخبارية في المحطات الإقليمية '.repeat(4).slice(0, 221);
      const [first, second] = await department.evaluate((select: HTMLSelectElement, label) => {
        select.options[1].text = label;
        return [select.options[0].value, select.options[1].value];
      }, name);
      await page.evaluate(() => document.fonts.ready.then(() => true));
      for (const width of [1280, 1024, 768, 390, 320]) {
        await page.setViewportSize({ width, height: 720 });
        await department.selectOption(second);
        await expect(department).toHaveValue(second);
        await expect(department.locator('option:checked')).toHaveText(name);
        await department.evaluate(element => element.scrollIntoView({ block: 'center' }));
        await page.screenshot({ path: info.outputPath(`roster-${theme}-${width}.png`), animations: 'disabled' });
        const overflow = await department.evaluate(element => {
          const main = element.closest('main')!;
          const grid = element.closest('[data-midone-roster-filter]')!;
          const fields = grid.querySelectorAll('select');
          return [main.scrollWidth - main.clientWidth, ...Array.from(fields, field => {
            // Both nested labels and explicit htmlFor captions must stay inside their grid cell.
            const cell = Array.from(grid.children).find(child => child.contains(field))!;
            if (!field.labels?.length || !cell.contains(field.labels[0])) throw Error('Missing filter label');
            const bounds = cell.getBoundingClientRect();
            return Math.max(...Array.from(cell.querySelectorAll('select,button'), control => {
              const box = control.getBoundingClientRect();
              return Math.max(bounds.left - box.left, box.right - bounds.right);
            }));
          })];
        });
        expect(overflow).toHaveLength(4);
        expect.soft(overflow[0], `${width}px main overflow`).toBe(0);
        expect.soft(Math.max(...overflow.slice(1)), `${width}px [department, employee, period] ${overflow.slice(1)}`).toBeLessThanOrEqual(1);
        await period.selectOption('day');
        await expect(period).toHaveValue('day');
        await department.selectOption(first);
        await expect(department).toHaveValue(first);
        await period.selectOption('week');
      }
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
}

test('production category departments fit even when an unselected option has a long path', async ({ browser }, info) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 786, height: 901 }, serviceWorkers: 'block',
  });
  try {
    await visitScreen(page, '/settings');
    await openSettingsSection(page, 'قوائم الإنتاج');
    const departments = page.getByRole('combobox', { name: /^قسم التصنيف / });
    const first = departments.first();
    await expect(first).toBeVisible();
    await departments.evaluateAll(items => {
      for (const select of items as HTMLSelectElement[]) {
        select.options[1].text = 'إدارة العمليات والإنتاج الميداني في مكاتب القناة بالمحافظات '.repeat(4).slice(0, 221);
      }
    });
    for (const width of [320, 390, 786, 1024, 1280]) {
      await page.setViewportSize({ width, height: 901 });
      expect(await first.evaluate((el: HTMLSelectElement) => el.options[1].text.length)).toBe(221);
      await first.evaluate(el => el.scrollIntoView({ block: 'center' }));
      if (width === 786) await page.screenshot({ path: info.outputPath('categories.png') });
      const limits = await page.getByRole('region', {name:'مصمم مسارات العمل'}).evaluate(el => {
        const box = el.getBoundingClientRect();
        return { width: box.width, overflow: el.scrollWidth - el.clientWidth,
          outside: Array.from(el.children).filter(child => {
            const bounds=child.getBoundingClientRect();
            return bounds.left < box.left - 1 || bounds.right > box.right + 1;
          }).map(child => ({tag:child.tagName,cls:child.className,width:child.getBoundingClientRect().width})) };
      });
      expect.soft(limits.overflow, `${width}px workflow boundary ${JSON.stringify(limits)}`).toBeLessThanOrEqual(1);
      expect.soft(limits.outside, `${width}px workflow children must fit`).toEqual([]);
      expect.soft(await page.locator('#app-main').evaluate(el => el.scrollWidth - el.clientWidth), String(width)).toBeLessThanOrEqual(1);
      expect.soft(await departments.evaluateAll(items => items.every(el => {
        const box = el.getBoundingClientRect();
        const row = el.parentElement!.getBoundingClientRect();
        return box.left >= row.left && box.right <= row.right && box.width > 90;
      })), String(width)).toBe(true);
    }
    expect(errors).toEqual([]);
  } finally { await close(); }
});

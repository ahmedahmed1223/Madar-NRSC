import { visitScreen } from './ux-navigation';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

for (const [width, theme] of [[320, 'dark'], [390, 'light'], [1366, 'light']] as const) {
  test('operational actions and default filters remain legible at ' + width, async ({ browser }, info) => {
    test.setTimeout(90_000);
    const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', {
      viewport: { width, height: 768 }, serviceWorkers: 'block', locale: 'ar', timezoneId: 'Asia/Gaza',
      beforeNavigate: async page => {
        await page.addInitScript(value => localStorage.setItem('nrcs-theme', value), theme);
      },
    });
    try {
      const main = page.locator('main');
      for (const [route, actions] of [
        ['tasks', ['أتمتة المهام', 'معالج التكليف', 'إسناد مهمة جديدة']],
        ['users', ['سياسة الدخول وكلمات المرور', 'تصدير القائمة (CSV)', 'إضافة مستخدم جديد']],
      ] as const) {
        await visitScreen(page, '/' + route);
        for (const name of actions) {
          const button = main.getByRole('button', { name, exact: true });
          await expect(button).toBeVisible();
          const dimensions = await button.evaluate(async element => {
            await document.fonts.ready;
            const range = document.createRange();
            range.selectNodeContents(element.querySelector('span') ?? element);
            const lines = [...range.getClientRects()].filter(r => r.width > 0);
            return {
              icon: element.querySelector('svg')!.getBoundingClientRect().width,
              extent: Math.max(...lines.map(r => r.bottom)) - Math.min(...lines.map(r => r.top)),
              height: element.getBoundingClientRect().height,
            };
          });
          expect.soft(dimensions.icon, name).toBeGreaterThanOrEqual(15);
          expect.soft(dimensions.extent, name).toBeLessThan(32);
          if (width < 640) expect.soft(dimensions.height, name).toBeGreaterThanOrEqual(44);
        }
        await page.screenshot({ path: info.outputPath(route + '.png') });
      }
      for (const [route, name] of [['reports', 'تصفية التقارير'], ['workload', 'تصفية عبء العمل وتصديره']]) {
        await visitScreen(page, '/' + route);
        const group = main.getByRole('group', { name, exact: true });
        const station = group.getByRole('combobox', { name: 'المحطة', exact: true });
        await expect(station).toBeVisible();
        const clipped = await group.locator('select').evaluateAll(async (selects: HTMLSelectElement[]) => {
          await document.fonts.ready;
          const context = document.createElement('canvas').getContext('2d')!;
          return selects.flatMap(select => {
            const style = getComputedStyle(select);
            context.font = [style.fontWeight, style.fontSize, style.fontFamily].join(' ');
            const label = select.selectedOptions[0].text;
            const room = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
            return context.measureText(label).width > room + 1 ? [label] : [];
          });
        });
        expect.soft(clipped, name).toEqual([]);
        await page.screenshot({ path: info.outputPath(route + '.png') });
        await station.selectOption({ index: 1 });
        await expect(station).not.toHaveValue('ALL');
      }
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
}

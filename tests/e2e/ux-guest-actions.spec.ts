import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { visitScreen } from './ux-navigation';

for (const width of [1280, 390, 320]) {
  test(`guest actions stay within reach when adding and editing at ${width}px`, async ({ browser }, info) => {
    const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
      viewport: { width, height: 720 }, serviceWorkers: 'block', locale: 'ar',
    });
    try {
      await visitScreen(page, '/guests');
      for (const mode of ['add', 'edit']) {
        const trigger = page.getByRole('button', {
          name: mode === 'add' ? /^إضافة ضيف جديد$/ : /^تعديل بيانات الضيف:/,
        }).first();
        await trigger.focus();
        await trigger.press('Enter');
        const form = page.locator('form:has(#guest-fullname-input)');
        await expect(form.locator('#guest-fullname-input')).toBeFocused();
        await page.evaluate(() => document.fonts.ready.then(() => true));
        const save = form.getByRole('button', { name: 'حفظ في الأرشيف' });
        const cancel = form.getByRole('button', { name: 'إلغاء', exact: true });
        const capture = (stage: string) => page.screenshot({
          path: info.outputPath(`guest-${mode}-${width}-${stage}.png`), animations: 'disabled',
        });
        await capture('open');
        if (mode === 'add') {
          const gap = await save.evaluate(node => innerHeight - node.getBoundingClientRect().bottom);
          expect.soft(gap, 'no fields peek out under the drawer buttons').toBeLessThanOrEqual(12);
        }
        for (const action of [save, cancel]) {
          const box = (await action.boundingBox())!;
          expect.soft(box.y + box.height, `${mode} action bottom`).toBeLessThanOrEqual(720);
          expect.soft(box.height).toBeGreaterThanOrEqual(44);
          expect.soft(box.x).toBeGreaterThanOrEqual(0);
          expect.soft(box.x + box.width).toBeLessThanOrEqual(width);
          expect.soft(await action.evaluate(button => {
            const rect = button.getBoundingClientRect();
            return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
          }), `${mode} action receives pointer input before scrolling`).toBe(true);
        }
        const last = form.getByLabel('متاح إلى');
        await last.focus();
        await expect(last).toBeFocused();
        await expect(last).toBeInViewport({ ratio: 1 });
        const bar = form.locator('[data-form-save-bar]');
        await expect.poll(async () => {
          const field = (await last.boundingBox())!;
          return field.y + field.height - (await bar.boundingBox())!.y;
        }, { message: 'focused field clears the sticky save bar' }).toBeLessThanOrEqual(0);
        await capture('end');
        await expect(save).toBeInViewport({ ratio: 1 });
        await expect(cancel).toBeInViewport({ ratio: 1 });
        await page.keyboard.press('Escape');
        await expect(form).toBeHidden();
        await expect(trigger).toBeFocused();
      }
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
}

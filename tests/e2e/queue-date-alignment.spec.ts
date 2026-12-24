import { expect, test, type Locator } from '@playwright/test';
import { signIn } from './helpers';

async function edge(control: Locator) {
  await expect(control).toBeVisible();
  return control.evaluate(node => {
    const { top, bottom, left, right, height } = node.getBoundingClientRect();
    return { top, bottom, left, right, height };
  });
}

for (const route of ['/requests', '/cards', '/media', '/trash/news']) {
  test(route + ' keeps date fields aligned with adjacent filters even for an invalid range', async ({ browser }, info) => {
    const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
      viewport: { width: 1440, height: 900 }, serviceWorkers: 'block',
    });
    try {
      await page.goto(route);
      if (route === '/cards') {
        await page.getByRole('tab', { name: /كل التكليفات/ }).click();
        await page.locator('#card-work-period').selectOption('CUSTOM');
      }
      if (route === '/media') await page.getByRole('button', { name: /الفلاتر والترتيب/ }).click();
      const from = page.getByLabel('من تاريخ', { exact: true });
      const to = page.getByLabel('إلى تاريخ', { exact: true });
      await expect(from).toBeVisible();
      const neighbor = route === '/requests' ? page.getByRole('button', { name: 'مسح فلاتر الطلبات' })
        : route === '/cards' ? page.locator('#card-work-period')
        : route === '/media' ? page.getByRole('combobox', { name: 'ترتيب المواد', exact: true })
        : page.getByRole('searchbox', { name: 'بحث في المحذوفات', exact: true });
      await page.evaluate(() => document.fonts.ready);
      for (const width of [1440, 820, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        if (width === 1440) {
          await from.fill('2030-01-01');
          await to.fill('2030-01-03');
        }
        await from.scrollIntoViewIfNeeded();
        const a = await edge(from);
        const b = await edge(to);
        const c = await edge(neighbor);
        if (process.env.QUEUE_LAYOUT_CAPTURE) {
          await page.screenshot({ path: info.outputPath(route.split('/')[1] + '-' + width + '.png'), animations: 'disabled' });
        }
        const context = route + ' ' + width;
        for (const field of [a, b, c]) {
          expect.soft(field.left, context).toBeGreaterThanOrEqual(0);
          expect.soft(field.right, context).toBeLessThanOrEqual(width);
          expect.soft(field.height, context).toBeGreaterThanOrEqual(44);
        }
        expect.soft(a.bottom <= b.top || a.left >= b.right, context).toBe(true);
        expect.soft(Math.min(a.right - a.left, b.right - b.left), context).toBeGreaterThanOrEqual(144);
        if (width >= 390) expect.soft(Math.abs(a.top - b.top), context).toBeLessThanOrEqual(1);
        if (width === 820 && route === '/media') {
          expect.soft(Math.abs(b.left - c.left), context).toBeLessThanOrEqual(1);
        }
        if (route === '/requests') {
          const urgent = await edge(page.getByLabel('العاجلة فقط').locator('..'));
          const late = await edge(page.getByLabel('المتأخرة فقط').locator('..'));
          expect.soft(Math.abs((urgent.right - urgent.left) - (late.right - late.left)), context).toBeLessThanOrEqual(1);
          if (width === 390) {
            expect.soft(Math.abs(c.left - b.left), context).toBeLessThanOrEqual(1);
            expect.soft(Math.abs(urgent.left - a.left), context).toBeLessThanOrEqual(1);
          }
        }
        if (width === 1440) {
          expect.soft(Math.abs(a.bottom - c.bottom), context).toBeLessThanOrEqual(1);
          await from.fill('2030-01-04');
          await expect(from).toHaveAttribute('aria-invalid', 'true');
          const offset = (await edge(from)).bottom - (await edge(neighbor)).bottom;
          expect.soft(Math.abs(offset), context + ' invalid').toBeLessThanOrEqual(1);
          await from.fill('2030-01-01');
        }
      }
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
}

test('/media aligns the date range across the actual three-column filter container breakpoint', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 1440, height: 900 }, serviceWorkers: 'block',
  });
  try {
    await page.goto('/media');
    await page.getByRole('button', { name: /الفلاتر والترتيب/ }).click();
    const panel = page.getByRole('group', { name: 'تصفية مكتبة الوسائط' });
    const from = page.getByLabel('من تاريخ', { exact: true });
    const to = page.getByLabel('إلى تاريخ', { exact: true });
    const order = page.getByRole('combobox', { name: 'ترتيب المواد', exact: true });
    const source = page.getByRole('combobox', { name: 'مصدر التخزين', exact: true });
    await expect(from).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const geometry = () => panel.evaluate(node => {
      const style = getComputedStyle(node);
      return {
        contentWidth: node.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth),
        overflow: node.scrollWidth - node.clientWidth,
        pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    await from.fill('2030-01-01');
    await to.fill('2030-01-03');
    for (const target of [768, 800, 848, 895]) {
      // The workspace changes its padding at viewport breakpoints, so tune
      // against the measured content box until the desired container is reached.
      for (let attempt = 0; attempt < 5; attempt++) {
        const current = await geometry();
        if (current.contentWidth >= target && current.contentWidth < target + 1) break;
        await page.setViewportSize({
          width: Math.ceil(page.viewportSize()!.width + target - current.contentWidth),
          height: 900,
        });
      }
      const measured = await geometry();
      expect(measured.contentWidth).toBeGreaterThanOrEqual(target);
      expect(measured.contentWidth).toBeLessThan(target + 1);
      expect(measured.overflow).toBeLessThanOrEqual(1);
      expect(measured.pageOverflow).toBeLessThanOrEqual(1);
      for (const valid of [true, false]) {
        await from.fill(valid ? '2030-01-01' : '2030-01-04');
        if (!valid) await expect(from).toHaveAttribute('aria-invalid', 'true');
        const [a, b, c, d] = await Promise.all([edge(from), edge(to), edge(order), edge(source)]);
        expect(Math.abs(a.bottom - b.bottom)).toBeLessThanOrEqual(1);
        expect(Math.abs(a.bottom - c.bottom)).toBeLessThanOrEqual(1);
        expect(Math.abs(a.bottom - d.bottom)).toBeLessThanOrEqual(1);
        expect(Math.min(a.right - a.left, b.right - b.left)).toBeGreaterThanOrEqual(144);
        expect(a.left).toBeGreaterThanOrEqual(b.right);
        expect((await geometry()).overflow).toBeLessThanOrEqual(1);
        expect((await geometry()).pageOverflow).toBeLessThanOrEqual(1);
      }
      console.log('media filter actual content width:', measured.contentWidth, 'px; valid and invalid aligned');
      await from.fill('2030-01-01');
    }
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

for (const uiStyle of ['modern', 'midone'] as const) {
  test('/media date validation remains aligned with ' + uiStyle + ' explorer and both tree states', async ({ browser }) => {
    test.setTimeout(90_000);
    const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
      viewport: { width: 1440, height: 900 }, serviceWorkers: 'block',
      beforeNavigate: async page => {
        await page.addInitScript(style => localStorage.setItem('nrcs-ui-style', style), uiStyle);
      },
    });
    try {
      await page.goto('/media');
      await expect(page.locator('html')).toHaveAttribute('data-ui-style', uiStyle);
      await page.getByRole('button', { name: /الفلاتر والترتيب/ }).click();
      const panel = page.getByRole('group', { name: 'تصفية مكتبة الوسائط' });
      const tree = page.getByRole('navigation', { name: 'شجرة مجلدات المكتبة' });
      const from = page.getByLabel('من تاريخ', { exact: true });
      const to = page.getByLabel('إلى تاريخ', { exact: true });
      const order = panel.getByRole('combobox', { name: 'ترتيب المواد', exact: true });
      const source = panel.getByRole('combobox', { name: 'مصدر التخزين', exact: true });
      const alert = panel.getByRole('alert').filter({ hasText: 'اجعل تاريخ النهاية' });
      const reset = panel.getByRole('button', { name: 'إعادة ضبط الفترة والترتيب' });
      await expect(from).toBeVisible();
      await page.evaluate(() => document.fonts.ready);

      const geometry = () => panel.evaluate(node => {
        const style = getComputedStyle(node);
        return {
          contentWidth: node.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth),
          overflow: node.scrollWidth - node.clientWidth,
          pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });

      async function exercise(sameRow: boolean, context: string) {
        await from.fill('2030-01-01');
        await to.fill('2030-01-03');
        await order.selectOption('newest');
        await expect(alert).toBeHidden();
        const normal = await Promise.all([edge(from), edge(to), edge(order), edge(source)]);
        const normalPanelTop = (await edge(panel)).top;
        const validate = async (fields: Awaited<ReturnType<typeof edge>>[]) => {
          const [a, b, c, d] = fields;
          const measured = await geometry();
          expect(measured.overflow, context).toBeLessThanOrEqual(1);
          expect(measured.pageOverflow, context).toBeLessThanOrEqual(1);
          expect(Math.abs(a.top - b.top), context).toBeLessThanOrEqual(1);
          expect(Math.abs(a.bottom - b.bottom), context).toBeLessThanOrEqual(1);
          expect(a.left, context).toBeGreaterThanOrEqual(b.right);
          expect(Math.min(a.right - a.left, b.right - b.left), context).toBeGreaterThanOrEqual(144);
          if (sameRow) {
            expect(Math.abs(a.bottom - c.bottom), context).toBeLessThanOrEqual(1);
            expect(Math.abs(a.bottom - d.bottom), context).toBeLessThanOrEqual(1);
          }
        };
        await validate(normal);

        await from.fill('2030-01-04');
        await expect(from).toHaveAttribute('aria-invalid', 'true');
        await expect(to).toHaveAttribute('aria-invalid', 'true');
        await expect(alert).toBeVisible();
        const invalid = await Promise.all([edge(from), edge(to), edge(order), edge(source)]);
        const invalidPanelTop = (await edge(panel)).top;
        await validate(invalid);
        // The hint may take its own line; no horizontal reflow or column jumps
        // are permitted and the only vertical shift is the actual hint height.
        const hint = await alert.boundingBox();
        for (let index = 0; index < invalid.length; index++) {
          expect(Math.abs(invalid[index].left - normal[index].left), context).toBeLessThanOrEqual(1);
          expect(Math.abs(invalid[index].right - normal[index].right), context).toBeLessThanOrEqual(1);
          expect(Math.abs((invalid[index].top - invalidPanelTop) - (normal[index].top - normalPanelTop)), context).toBeLessThanOrEqual((hint?.height ?? 0) + 1);
        }

        await from.fill('2030-01-01');
        await expect(alert).toBeHidden();
        await expect(from).not.toHaveAttribute('aria-invalid', 'true');
        await expect(to).not.toHaveAttribute('aria-invalid', 'true');
        const corrected = await Promise.all([edge(from), edge(to), edge(order), edge(source)]);
        const correctedPanelTop = (await edge(panel)).top;
        await validate(corrected);
        for (let index = 0; index < corrected.length; index++) {
          expect(Math.abs((corrected[index].top - correctedPanelTop) - (normal[index].top - normalPanelTop)), context).toBeLessThanOrEqual(1);
        }
        await reset.click();
        await expect(from).toHaveValue('');
        await expect(to).toHaveValue('');
        await expect(order).toHaveValue('library');
        console.log(context + ' container=' + (await geometry()).contentWidth + 'px valid/invalid/corrected/reset OK');
      }

      await expect(tree).toBeVisible();
      await exercise(true, uiStyle + ' desktop expanded 1440');
      const expandedWidth = (await geometry()).contentWidth;
      await page.getByRole('button', { name: 'إخفاء شجرة المجلدات' }).click();
      await expect(tree).toBeHidden();
      await exercise(true, uiStyle + ' desktop collapsed 1440');
      expect((await geometry()).contentWidth).toBeGreaterThan(expandedWidth);
      await page.getByRole('button', { name: 'إظهار شجرة المجلدات' }).click();
      await expect(tree).toBeVisible();

      // Exact content widths, including the sidebar, rather than assumed
      // viewport widths. This protects the three-column layout at 768–895px.
      for (const target of [768, 895]) {
        for (let attempt = 0; attempt < 5; attempt++) {
          const current = await geometry();
          if (current.contentWidth >= target && current.contentWidth < target + 1) break;
          await page.setViewportSize({
            width: Math.ceil(page.viewportSize()!.width + target - current.contentWidth),
            height: 900,
          });
        }
        const measured = await geometry();
        expect(measured.contentWidth).toBeGreaterThanOrEqual(target);
        expect(measured.contentWidth).toBeLessThan(target + 1);
        await exercise(true, uiStyle + ' measured desktop ' + target);
      }

      for (const width of [820, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(tree).toBeHidden();
        await exercise(false, uiStyle + ' compact ' + width);
      }
      expect(errors).toEqual([]);
    } finally { await close(); }
  });
}

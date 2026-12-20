import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

async function openCard(page: Page, id: string, title: string) {
  const card = {
    id, title, kind: 'REPORT', priority: 'NORMAL', status: 'OPEN', log: [], steps: [
      { id: 'first', type: 'gather', status: 'TODO', complexity: 1 },
      { id: 'second', type: 'edit', status: 'TODO', complexity: 1 },
    ],
  };
  const created = await page.request.post('/api/v1/data/sync', {
    headers: { 'X-NRCS-Client': 'web' },
    data: { ops: [{ c: 'productionCards', id, op: 'upsert', d: card }] },
  });
  expect((await created.json()).results[0].ok).toBe(true);
  await page.goto('/cards/' + id);
}

test('long Arabic card headings and unbroken tokens fit a full phone row in both themes', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 320, height: 812 } });
  const title = 'متابعة التغطية الميدانية وتنسيق تسليم المادة المصورة ' + 'AIRARCHIVE'.repeat(8);
  try {
    await page.emulateMedia({ colorScheme: 'light' });
    await openCard(page, 'responsive-header-card', title);
    const heading = page.getByRole('heading', { name: title, exact: true });
    await expect(heading).toBeVisible();

    for (const dark of [false, true]) {
      if (dark) {
        await page.locator('#workspace-account-button').click();
        await page.getByRole('button', { name: /المظهر:/ }).first().click();
        await page.getByRole('menuitemradio', { name: /^ليلي/ }).click();
        await expect(page.locator('html')).toHaveClass(/dark/);
      } else {
        await expect(page.locator('html')).not.toHaveClass(/dark/);
      }
      for (const width of [320, 375]) {
        await page.setViewportSize({ width, height: 812 });
        const geometry = await heading.evaluate(element => {
          const header = element.closest('header')!;
          const titleRow = element.parentElement!;
          const headerBox = header.getBoundingClientRect();
          const rowBox = titleRow.getBoundingClientRect();
          const actions = Array.from(header.querySelectorAll('button')).filter(button => button.textContent?.includes('نسخ'));
          const titleContent = document.createRange();
          titleContent.selectNodeContents(element);
          return {
            fillsHeader: rowBox.width >= headerBox.width - 1,
            actionsBelow: actions.length === 2 && actions.every(button => button.getBoundingClientRect().top >= rowBox.bottom - 1),
            titleFits: Array.from(titleContent.getClientRects()).every(rect => rect.left >= rowBox.left - 1 && rect.right <= rowBox.right + 1),
            pageFits: document.documentElement.scrollWidth <= innerWidth + 1,
          };
        });
        expect(geometry, (dark ? 'Night' : 'Day') + ' at ' + width + 'px').toEqual({
          fillsHeader: true, actionsBelow: true, titleFits: true, pageFits: true,
        });
      }
    }
  } finally {
    await close();
  }
});

test('workflow start and end map controls retain 44px hit targets on phone and tablet', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 375, height: 812 } });
  try {
    await openCard(page, 'responsive-stop-card', 'مخطط تكليف لاختبار اللمس');
    for (const width of [375, 768]) {
      await page.setViewportSize({ width, height: 812 });
      await page.reload();
      const graph = page.getByRole('region', { name: 'مخطط تنفيذ التكليف' });
      await graph.getByRole('button', { name: 'الخريطة', exact: true }).click();
      const start = graph.getByTestId('workflow-node-start');
      const end = graph.getByTestId('workflow-node-end');
      for (const target of [end, start]) {
        await expect(target).toBeVisible();
        await expect.poll(async () => {
          const bounds = await target.boundingBox();
          return bounds ? Math.min(bounds.width, bounds.height) : 0;
        }, { message: 'workflow stop hit target at ' + width + 'px' }).toBeGreaterThanOrEqual(44);
        const bounds = (await target.boundingBox())!;
        await target.click({ position: { x: bounds.width / 2, y: 2 } });
        await expect(target).toHaveAttribute('aria-pressed', 'true');
      }
    }
  } finally {
    await close();
  }
});

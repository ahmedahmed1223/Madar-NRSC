import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const widths = [1440, 768, 390, 320];
const installMidone = async (page: Page) => {
  await page.addInitScript(() => localStorage.setItem('nrcs-ui-style', 'midone'));
};

async function fit(page: Page, name: string) {
  const surface = page.locator('[data-midone-daily="' + name + '"]');
  await expect(surface).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'midone');
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => surface.evaluate(node => Math.max(
      document.documentElement.scrollWidth - document.documentElement.clientWidth,
      node.scrollWidth - node.clientWidth,
    )), { message: name + ' at ' + width + 'px' }).toBeLessThanOrEqual(2);
  }
  return surface;
}

async function appearance(page: Page, dark: boolean) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: /^المظهر:/ }).click();
  await page.getByRole('menu', { name: 'المظهر' }).getByRole('menuitemradio', { name: dark ? /ليلي/ : /نهاري/ }).click();
  if (dark) await expect(page.locator('html')).toHaveClass(/dark/);
  else await expect(page.locator('html')).not.toHaveClass(/dark/);
}

for (const dark of [false, true]) {
  test('Midone daily administrative queues and report workspaces: ' + (dark ? 'dark' : 'light'), async ({ browser }) => {
    test.setTimeout(160_000);
    const user = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block', beforeNavigate: installMidone });
    const { page } = user;
    try {
      await appearance(page, dark);
      await page.goto('/tasks');
      const tasks = await fit(page, 'tasks');
      const filters = tasks.locator('.midone-task-filter');
      const filterToggle = filters.getByRole('button', { name: /^الفلاتر/ });
      await filterToggle.click();
      await expect(filterToggle).toHaveAttribute('aria-expanded', 'true');
      await expect(filters.getByRole('combobox', { name: 'الحالة', exact: true })).toBeVisible();
      await filters.getByRole('button', { name: 'عرض النتائج', exact: true }).click();
      await expect(filterToggle).toHaveAttribute('aria-expanded', 'false');
      await expect(filters.locator('#tasks-status-filter')).toBeHidden();

      await page.goto('/cards');
      const cards = await fit(page, 'cards');
      await cards.getByRole('combobox', { name: 'التكليفات', exact: true }).selectOption('ALL');
      await expect(cards.getByRole('group', { name: 'تصفية التكليفات' })).toBeVisible();

      await page.goto('/requests');
      const requests = await fit(page, 'requests');
      await requests.getByRole('button', { name: 'طلب جديد', exact: true }).click();
      const form = page.locator('#form-page-root .form-page');
      await expect(form).toBeVisible();
      await expect.poll(() => form.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(2);
      await form.getByRole('button', { name: 'رجوع', exact: true }).click();
      await expect(form).toBeHidden();

      await page.goto('/work-focus');
      const focus = await fit(page, 'focus');
      await focus.getByRole('button', { name: 'محدد جديد', exact: true }).click();
      await expect(focus.getByRole('region', { name: 'محدد جديد' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(focus.getByRole('region', { name: 'محدد جديد' })).toBeHidden();

      await page.goto('/work-calendar');
      const calendar = await fit(page, 'work-calendar');
      await calendar.getByRole('button', { name: 'إضافة موعد', exact: true }).click();
      await expect(calendar.getByLabel('عنوان المهمة الجديدة')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(calendar.getByLabel('عنوان المهمة الجديدة')).toBeHidden();

      await page.goto('/calendar');
      await fit(page, 'broadcast-schedule');
      await page.goto('/reports');
      await fit(page, 'reports');
      await page.goto('/workload');
      const scope = page.getByRole('button', { name: 'الأعباء والأداء', exact: true });
      await expect(scope.or(page.locator('[data-midone-daily="workload"]')).first()).toBeVisible();
      if (await scope.isVisible()) await scope.click();
      const workload = await fit(page, 'workload');
      const period = workload.getByRole('combobox', { name: 'الفترة', exact: true }).first();
      await period.selectOption('month');
      await expect(workload.locator('[data-analytic-chart="trend"]').filter({ hasText: 'اتجاه المهام المنجزة' })).toBeVisible();
      expect(user.errors).toEqual([]);
    } finally { await user.close(); }
  });
}

test('Midone employee work log and personal task surfaces keep existing search actions', async ({ browser }) => {
  test.setTimeout(70_000);
  const user = await signIn(browser, 'journalist@akhbar.tv', { serviceWorkers: 'block', beforeNavigate: installMidone });
  try {
    for (const dark of [false, true]) {
      await appearance(user.page, dark);
      await user.page.goto('/work-log');
      await fit(user.page, 'work-log');
      await user.page.goto('/personal-tasks');
      const personal = await fit(user.page, 'personal-tasks');
      const search = personal.getByRole('searchbox', { name: 'بحث في المهام الشخصية' });
      if (await search.isVisible()) {
        await search.fill('QA-no-matching-record');
        await search.fill('');
      }
    }
    expect(user.errors).toEqual([]);
  } finally { await user.close(); }
});

import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { departmentsOf } from '../../src/shared/departments';
import { signIn } from './helpers';

const people = [
  ['employee', 'producer@akhbar.tv'],
  ['department-head', 'editor@akhbar.tv'],
  ['station-manager', 'journalist@akhbar.tv'],
  ['administrator', 'admin@akhbar.tv'],
  ['general-manager', 'presenter@akhbar.tv'],
] as const;
const sizes = [[1366, 768], [768, 1024], [390, 844], [320, 720]] as const;
const title = 'تحرير التغطية الميدانية المسائية ومراجعة موادها للنشرة';
const headers = { 'X-NRCS-Client': 'web' };

// The isolated demo preserves real per-role access. Each test actor owns a task.
test.beforeAll(async ({ browser }) => {
  const { page, close } = await signIn(browser, people[3][1], { serviceWorkers: 'block' });
  try {
    const { users, settings: [settings], tasks: existing } = (await (await page.request.get('/api/v1/data')).json()).collections;
    const actors = people.map(([, email]) => users.find((user: { d: {email: string} }) => user.d.email === email));
    const team = { id: 'density-desk', name: 'قسم التغطية المسائية', headUserId: actors[1].id, stationIds: ['gaza'] };
    const combined = await page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: { ...settings.d,
        departments: [...departmentsOf(settings.d).filter(d => d.id !== team.id), team] } },
      ...actors.map((actor, index) => ({
        c: 'users', id: actor.id, baseV: actor.v, op: 'upsert', d: { ...actor.d, departmentId: team.id, stationId: 'gaza',
          ...(index === 2 ? { role: 'STATION_MANAGER', customRoleId: undefined, stationScopeIds: ['gaza'] } : {}),
          ...(index === 4 ? { role: 'GENERAL_MANAGER', customRoleId: undefined } : {}),
        },
      })).filter((_, index) => index !== 3),
    ] } });
    expect((await combined.json()).results.map((r: {ok:boolean}) => r.ok)).toEqual(people.map(() => true));
    const ready = (await (await page.request.get('/api/v1/data')).json()).collections;
    expect(people.map(([, email]) => ready.users.find((row: {d:{email:string}}) => row.d.email === email).d.role))
      .toEqual(['PRODUCER', 'EDITOR', 'STATION_MANAGER', 'SUPER_ADMIN', 'GENERAL_MANAGER']);
    expect(departmentsOf(ready.settings[0].d).find(d => d.id === team.id)?.headUserId).toBe(actors[1].id);
    const tasks = await page.request.post('/api/v1/data/sync', { headers, data: { ops: actors.map((actor, index) => {
      const id = 'density-task-' + index;
      return { c: 'tasks', id, op: 'upsert', baseV: existing.find((item: {id:string}) => item.id === id)?.v, d: {
        id, title: title + ' ' + index, description: 'التحقق من أرشيف الصور واختيار المرفقات المناسبة لكل فقرة من فقرات النشرة',
        assigneeId: actor.id, status: 'TODO', priority: 'NORMAL', dueDate: new Date(Date.now() + 3600000).toISOString(),
        checklist: Array.from({length: 6}, (_, n) => ({ id: 'check-' + n, text: 'مراجعة المادة رقم ' + (n + 1), done: n < 2 })),
      } };
    }) } });
    expect((await tasks.json()).results.map((r: {ok:boolean}) => r.ok)).toEqual(people.map(() => true));
  } finally { await close(); }
});

async function visitSizes(page: Page, info: TestInfo, check: (width: number) => Promise<void>) {
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await page.locator('#app-main').evaluate(async main => {
      await document.fonts.ready;
      main.scrollTop = 0;
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    await check(width);
    expect(await page.locator('#app-main').evaluate(main => main.scrollWidth - main.clientWidth)).toBeLessThanOrEqual(2);
    await page.screenshot({ path: info.outputPath(width + '.png') });
  }
}

for (const [index, [role, email]] of people.entries()) {
  const options = {
    serviceWorkers: 'block' as const,
    beforeNavigate: async (page: Page) => { await page.addInitScript(() => localStorage.setItem('nrcs-ui-style', 'midone')); },
  };
  test('MDR-036 populated task row ' + role, async ({ browser }, info) => {
    const { page, close, errors } = await signIn(browser, email, options);
    try {
      await page.goto('/tasks');
      await page.getByRole('button', { name: 'قائمة', exact: true }).click();
      const row = page.locator('[data-task-id="density-task-' + index + '"]');
      await expect(row).toBeVisible();
      await visitSizes(page, info, async width => {
        await row.scrollIntoViewIfNeeded();
        const disclosure = row.getByRole('button', { name: /^قائمة التحقق،/ });
        await expect(disclosure).toHaveAccessibleName('قائمة التحقق، أُنجز 2 من 6');
        await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
        await expect(row.getByRole('button', { name: title + ' ' + index, exact: true })).toBeVisible();
        await expect(row.locator('[data-task-column="assignee"] bdi')).toBeVisible();
        await expect(row.locator('time bdi').first()).toHaveText(/^\d{2}\/\d{2}\/\d{4}$/);
        const height = (await row.boundingBox())!.height;
        console.log('task', role, width, height);
        expect(height).toBeLessThan(width === 1366 ? 145 : 380);
        await disclosure.click();
        await expect(row.getByRole('checkbox', { name: /^مراجعة المادة رقم/ })).toHaveCount(6);
        await expect(row.getByRole('checkbox', { name: 'مراجعة المادة رقم 1' })).toBeChecked();
        const last = row.getByRole('checkbox', { name: 'مراجعة المادة رقم 6' });
        await last.check();
        await expect(disclosure).toHaveAccessibleName('قائمة التحقق، أُنجز 3 من 6');
        await last.uncheck();
        await expect(disclosure).toHaveAccessibleName('قائمة التحقق، أُنجز 2 من 6');
        await disclosure.press('Enter');
        await expect(row.getByText('مراجعة المادة رقم 6')).toHaveCount(0);
        await row.scrollIntoViewIfNeeded();
        expect((await row.boundingBox())!.height).toBeLessThanOrEqual(height + 1);
      });
      expect(errors).toEqual([]);
    } finally { await close(); }
  });
  test('MDR-034 work indicators and offline readiness ' + role, async ({ browser }, info) => {
    const { page, close, errors } = await signIn(browser, email, options);
    try {
      const indicators = page.locator('.midone-dashboard-metric-grid').first();
      await expect(indicators).toBeVisible();
      await expect(page.locator('.midone-offline-bar [role=status]')).toContainText('جاهزة');
      await visitSizes(page, info, async width => {
        const top = (await indicators.boundingBox())!.y;
        console.log('home', role, width, top);
        expect(top).toBeLessThan(width >= 768 ? 405 : 445);
        const offline = page.getByRole('button', { name: 'مساحة العمل دون اتصال', exact: true });
        await offline.click({ trial: true });
        const welcome = page.locator('.midone-dashboard-heading');
        const actions = welcome.getByRole('button');
        expect(await actions.count()).toBeGreaterThan(0);
        for (const action of await actions.all()) await action.click({ trial: true });
        if (width < 768) {
          expect((await offline.boundingBox())!.height).toBeGreaterThanOrEqual(44);
          const field = page.getByRole('button', { name: /^الميدان السريع/ });
          if (await field.count()) {
            await field.click();
            await expect(indicators).toBeHidden();
            await field.click();
            await expect(indicators).toBeVisible();
          }
        }
      });
      expect(errors).toEqual([]);
    } finally { await close(); }
  });
  test('reports filters and first results ' + role, async ({ browser }, info) => {
    const { page, close, errors } = await signIn(browser, email, options);
    try {
      await page.goto('/reports');
      const metrics = page.locator('[data-midone-kpis]').first();
      await expect(metrics).toBeVisible();
      await visitSizes(page, info, async width => {
        const nav = page.getByRole('navigation', { name: 'أقسام التقارير' });
        for (const name of ['تصدير تقرير CSV', 'طباعة التقرير']) {
          const action = page.getByRole('button', { name, exact: true });
          await action.click({ trial: true });
          if (width < 768) expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        }
        expect((await nav.boundingBox())!.height).toBeLessThan(84);
        const expand = nav.getByRole('button', {name: 'عرض كل أقسام التقارير'});
        if (await expand.isVisible()) {
          await expand.click();
          await expect(nav.getByRole('button', { name: 'نظرة عامة' })).toHaveAttribute('aria-current', 'page');
          await nav.getByRole('button', {name: 'طي أقسام التقارير'}).click();
        }
        const filters = page.getByRole('group', { name: 'تصفية التقارير' });
        const toggle = filters.getByRole('button', { name: 'الفلاتر' });
        const week = filters.getByRole('button', { name: 'آخر 7 أيام' });
        await week.click();
        await expect(metrics).toBeVisible();
        const top = (await metrics.boundingBox())!.y;
        await toggle.click();
        await expect(week).toBeHidden();
        await expect(filters.locator('[aria-label="نطاق التقرير"]')).toContainText('آخر 7 أيام');
        const folded = (await metrics.boundingBox())!.y;
        console.log('reports', role, width, {top, folded});
        expect(top).toBeLessThan(width >= 1024 ? 530 : 605);
        expect(folded).toBeLessThan(top - 48);
        await toggle.click();
        await expect(week).toHaveAttribute('aria-pressed', 'true');
      });
      expect(errors).toEqual([]);
    } finally { await close(); }
  });
  test('secondary episode archive ' + role, async ({ browser }, info) => {
    const { page, close, errors } = await signIn(browser, email, options);
    try {
      await page.route('**/api/v1/media-archive/**', async route => {
        const path = new URL(route.request().url()).pathname;
        if (path.endsWith('/capabilities')) return route.fulfill({ json: { enabled: true, play: false, binding: 'b'.repeat(64) } });
        if (path.endsWith('/attachments/episodes/ep-101')) return route.fulfill({ json: { items: [], editable: index !== 0 } });
        await route.fulfill({ status: 404 });
      });
      await page.goto('/episodes/ep-101?stage=script');
      const archive = page.getByRole('region', { name: 'مرفقات الأرشيف' });
      await expect(archive).toBeVisible();
      await visitSizes(page, info, async width => {
        const title = page.locator('#app-main h1').first();
        await expect(title).toBeVisible();
        const toggle = archive.getByRole('button', { name: /^مرفقات الأرشيف/ });
        const y = (await archive.boundingBox())!.y;
        console.log('archive', role, width, y);
        expect(y).toBeGreaterThan((await title.boundingBox())!.y);
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await toggle.click();
        await expect(archive.getByText('لا توجد مرفقات.')).toBeVisible();
        await expect(archive.getByRole('button', {name: 'إرفاق من الأرشيف'})).toHaveCount(index === 0 ? 0 : 1);
        await toggle.press('Enter');
        await expect(archive.getByText('لا توجد مرفقات.')).toBeHidden();
      });
      expect(errors).toEqual([]);
    } finally { await close(); }
  });
}

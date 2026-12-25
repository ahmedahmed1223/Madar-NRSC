import { expect, test, type Page } from '@playwright/test';
import { DEMO_PASSWORD, enterWorkspace, signIn } from './helpers';

async function dashboardPrefs(page: Page) {
  return (await (await page.request.get('/api/v1/data')).json()).collections.workspacePrefs[0]?.d?.dashboardSections;
}

test('homepage customization saves per account, reorders authorized tabs and cards, and keeps critical alerts visible', async ({ browser }, info) => {
  test.setTimeout(120_000);
  const auth = { viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' as const,
    beforeNavigate: async (page: Page) => { await page.addInitScript(() => localStorage.setItem('nrcs-ui-style', 'midone')); } };
  const user = await signIn(browser, 'admin@akhbar.tv', auth);
  const { page, close } = user;
  let second: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const { user: actor } = await (await page.request.get('/api/v1/auth/me')).json();
    const id = 'qa-dashboard-critical';
    const taskId = 'qa-dashboard-urgent-task';
    const setup = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: [
      { c: 'news', id, op: 'upsert', d: { id, title: 'خبر الاختبار الحرج', slug: id, status: 'DRAFT', priority: 'CRITICAL', authorId: actor.id,
        categoryId: 'cat-1', keywords: [], content: '<p>مادة اصطناعية لاختبار ظهور التنبيه الحرج عند إعادة ترتيب الصفحة الرئيسية.</p>' } },
      { c: 'tasks', id: taskId, op: 'upsert', d: { id: taskId, title: 'مهمة عاجلة لاختبار الرئيسية', creatorId: actor.id, assigneeId: actor.id, status: 'TODO', priority: 'URGENT' } },
    ] } });
    expect((await setup.json()).results.map((row: {ok: boolean}) => row.ok)).toEqual([true, true]);
    await page.goto('/');
    const tabs = page.getByRole('tablist', { name: 'أقسام الرئيسية' });
    const custom = page.getByRole('button', { name: 'تخصيص الرئيسية', exact: true });
    await expect(page.getByRole('region', { name: /مواد بأولوية حرجة/ })).toBeVisible();
    await expect(tabs.getByRole('tab', { name: 'عملي الآن' })).toHaveAttribute('aria-selected','true');
    await custom.click();
    const drawer = page.getByRole('dialog', { name: 'تخصيص الرئيسية' });
    await expect(drawer).toBeVisible();
    await drawer.getByRole('button', { name: 'تقديم مؤشرات الإدارة', exact: true }).click();
    await expect.poll(async () => (await dashboardPrefs(page))?.order).toEqual(['work','management','air']);
    await drawer.getByRole('button', { name: 'تقديم مؤشرات الإدارة', exact: true }).click();
    await expect.poll(async () => (await dashboardPrefs(page))?.order).toEqual(['management','work','air']);
    await expect(tabs.getByRole('tab').first()).toHaveText('مؤشرات الإدارة');
    await drawer.getByRole('checkbox', { name: 'عرض التدفق التحريري · آخر 7 أيام' }).uncheck();
    await expect.poll(async () => (await dashboardPrefs(page))?.hiddenPanels).toContain('work-trend');
    await expect(page.locator('[data-analytic-chart="trend"]')).toHaveCount(0);
    // Reorder the distribution chart among the context cards.
    await drawer.getByRole('button', { name: 'تقديم حالات الأخبار المتاحة' }).click();
    await expect.poll(async () => {
      const order = (await dashboardPrefs(page))?.panelOrder;
      return order && order.indexOf('work-distribution') < order.indexOf('work-trend');
    }).toBe(true);
    await drawer.getByRole('checkbox', { name: 'عرض عملي الآن', exact: true }).uncheck();
    await expect.poll(async () => (await dashboardPrefs(page))?.hidden).toContain('work');
    await expect(page.getByRole('region', { name: /مواد بأولوية حرجة/ })).toBeVisible();
    await expect(page.getByRole('region', { name: 'تنبيهات عملي الحرجة' })).toContainText('مهمة عاجلة لاختبار الرئيسية');
    await drawer.getByRole('checkbox', { name: 'عرض البث والنشرات اليوم', exact: true }).uncheck();
    await expect.poll(async () => (await dashboardPrefs(page))?.hidden).toContain('air');
    await expect(drawer.getByRole('checkbox', { name: 'عرض مؤشرات الإدارة', exact: true })).toBeDisabled();
    await expect(page.getByTestId('today-status')).toBeVisible();
    await expect(page.locator('#admin-exception-summary')).toHaveCount(1);
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await drawer.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(2);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
      await page.screenshot({ path: info.outputPath(`dashboard-customization-${width}.png`) });
    }
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await page.reload();
    await expect(page.getByTestId('today-status')).toBeVisible();
    await expect(page.getByRole('region', { name: /مواد بأولوية حرجة/ })).toBeVisible();

    // Fresh browser context, same account: server-scoped preferences survive device changes.
    second = await signIn(browser, 'admin@akhbar.tv', auth);
    await second.page.goto('/');
    await expect(second.page.getByTestId('today-status')).toBeVisible();
    await second.page.getByRole('button', {name:'تخصيص الرئيسية',exact:true}).click();
    await second.page.getByRole('button', { name: 'استعادة الرئيسية الافتراضية' }).click();
    await expect.poll(async () => (await dashboardPrefs(second!.page))?.hidden).toEqual([]);
    await expect.poll(async () => (await dashboardPrefs(second!.page))?.order).toEqual(['work','air','management']);
    await second.page.keyboard.press('Escape');
    await page.reload();
    await expect(tabs.getByRole('tab')).toHaveCount(3);
    await tabs.getByRole('tab', {name:'عملي الآن'}).click();
    await expect(page.locator('[data-analytic-chart="trend"]')).toBeVisible();
    await expect(page.getByTestId('my-work')).toBeVisible();
    expect(user.errors).toEqual([]);
  } finally { await second?.close(); await close(); }
});

test('forged manager preferences and all-hidden selections cannot grant access to a reporter', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const setup = await page.request.post('/api/v1/data/sync', { headers: {'X-NRCS-Client':'web'}, data:{ops:[{
      c:'workspacePrefs', id:user.id, op:'upsert',
      d:{workSections:{order:[],hidden:[]},dashboardSections:{order:['management','air','work'],hidden:['work','air','management'],hiddenPanels:[]}},
    }]} });
    expect((await setup.json()).results[0].ok).toBe(true);
    await page.goto('/');
    await expect(page.getByTestId('my-work')).toBeVisible();
    await expect(page.getByTestId('today-status')).toHaveCount(0);
    await expect(page.locator('#admin-exception-summary')).toHaveCount(0);
    await page.getByRole('button',{name:'تخصيص الرئيسية',exact:true}).click();
    const drawer=page.getByRole('dialog',{name:'تخصيص الرئيسية'});
    await expect(drawer.getByRole('checkbox',{name:'عرض مؤشرات الإدارة',exact:true})).toHaveCount(0);
    await expect(drawer.getByRole('checkbox',{name:'عرض عملي الآن',exact:true})).toBeVisible();
    await expect(drawer.getByRole('checkbox',{name:'عرض استثناءات النظام',exact:true})).toHaveCount(0);
    await page.keyboard.press('Escape');
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(2);
  } finally { await close(); }
});

test('active air fixture remains visible exactly once and same-browser account switch does not inherit hidden tabs', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  try {
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    // This spec shares its isolated server across tests. Use the current revision
    // rather than accidentally issuing a stale create after the previous journey.
    const existing = (await (await page.request.get('/api/v1/data')).json()).collections.workspacePrefs.find((row: { id: string }) => row.id === user.id);
    const prefs = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: [{
      c: 'workspacePrefs', id: user.id, op:'upsert', baseV: existing?.v,
      d: { ...(existing?.d ?? { workSections: { order: [], hidden: [] } }), dashboardSections: { order: ['management'], hidden: ['air','work'] } },
    }] } });
    const saved = (await prefs.json()).results[0];
    expect(saved.ok, JSON.stringify(saved)).toBe(true);
    // Read-only client fixture: no real push/publish or broadcast command.
    const fakeTitle = 'اختبار تنبيه البث النشط';
    let mutationCount = 0;
    const countCommands = (request: import('@playwright/test').Request) => {
      if (request.method() === 'POST' && /data\/sync|on-air|breaking/.test(request.url())) mutationCount++;
    };
    page.on('request', countCommands);
    const bootstrapRoute = (url: URL) => url.pathname === '/api/v1/data';
    await page.route(bootstrapRoute, async route => {
      const response = await route.fetch();
      const data = await response.json();
      const sample = data.collections.news?.[0];
      if (sample) {
        const id = 'qa-active-air-readonly';
        data.collections.news.push({ ...sample, id, v: 1, d: { ...sample.d, id, slug: id,
          title: fakeTitle, status: 'PUBLISHED', priority: 'CRITICAL', isBreaking: true,
          breakingUntil: new Date(Date.now() + 3600_000).toISOString(), deletedAt: undefined } });
      }
      await route.fulfill({ response, json: data });
    });
    await page.reload();
    const safety = page.locator('[aria-label="تنبيهات البث النشطة"]');
    await expect(safety).toContainText(fakeTitle);
    // The global ticker is separate from homepage panels and must remain intact.
    await expect(page.locator('#app-main').getByText(fakeTitle, { exact: true })).toHaveCount(1);
    expect(mutationCount).toBe(0);
    await page.unroute(bootstrapRoute);
    page.off('request', countCommands);
    await page.getByRole('button', { name: /^الحساب / }).click();
    await page.getByRole('button', { name: 'تسجيل الخروج', exact: true }).click();
    await expect(page.locator('#login-email')).toBeVisible();
    await page.locator('#login-email').fill('reporter@akhbar.tv');
    await page.locator('#login-password').fill(DEMO_PASSWORD);
    await page.getByRole('button', { name:'تسجيل الدخول', exact:true }).click();
    await enterWorkspace(page);
    await page.goto('/');
    await expect(page.getByTestId('my-work')).toBeVisible();
    await expect(page.getByTestId('today-status')).toHaveCount(0);
    await expect(page.getByText(fakeTitle,{exact:true})).toHaveCount(0);
    await expect(page.getByRole('dialog',{name:'تخصيص الرئيسية'})).toHaveCount(0);
  } finally { await close(); }
});

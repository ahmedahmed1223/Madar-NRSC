import { expect, test, type Page } from '@playwright/test';
import { departmentsOf } from '../../src/shared/departments';
import type { User } from '../../src/types';
import { signIn } from './helpers';
import { visitScreen } from './ux-navigation';

const devices = [{ width: 1366, height: 768 }, { width: 768, height: 1024 }, { width: 390, height: 844 }, { width: 320, height: 720 }];
const roles = [
  { email: 'journalist@akhbar.tv', role: 'JOURNALIST', assign: false, manageBulletins: false },
  { email: 'editor@akhbar.tv', role: 'EDITOR', assign: true, manageBulletins: true },
  { email: 'producer@akhbar.tv', role: 'STATION_MANAGER', assign: true, manageBulletins: false },
  { email: 'reporter@akhbar.tv', role: 'GENERAL_MANAGER', assign: true, manageBulletins: true },
];
const headers = { 'X-NRCS-Client': 'web' };
const noOverflow = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
const script = 'واحد اثنان ثلاثة أربعة خمسة ستة سبعة ثمانية تسعة عشرة أحد عشر اثنا عشر ثلاثة عشر أربعة عشر';

test('newsroom roles see accurate timing, compact filters, distraction-free writing and intentional assignments', async ({ browser }, info) => {
  test.setTimeout(300_000);
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const snapshot = async () => (await (await admin.page.request.get('/api/v1/data')).json()).collections;
  const initial = await snapshot();
  const [settings] = initial.settings;
  const users = roles.map(({ email }) => initial.users.find((record: { d: User }) => record.d.email === email));
  const id = 'news-writing-team';
  const seed = await admin.page.request.post('/api/v1/data/sync', { headers, data: { ops: [
    { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: {
      ...settings.d, departments: [...departmentsOf(settings.d), { id, name: 'فريق التحرير', stationIds: ['gaza'], headUserId: users[1].id }],
    } },
    ...roles.map(({ role }, i) => ({ c: 'users', op: 'upsert', id: users[i].id, baseV: users[i].v, d: {
      ...users[i].d, role, customRoleId: undefined, stationId: 'gaza', departmentId: id,
    } })),
  ] } });
  try {
    expect((await seed.json()).results).toEqual(Array(5).fill(expect.objectContaining({ ok: true })));
    for (const { email, role, assign, manageBulletins } of roles) await test.step(role, async () => {
      const { page, errors } = await signIn(browser, email, {
        serviceWorkers: 'block', beforeNavigate: async page => { await page.addInitScript(() => localStorage.setItem('nrcs-ui-style', 'midone')); },
      });
      try {
        const { user } = await (await page.request.get('/api/v1/auth/me')).json();
        expect(user.role).toBe(role);
        await visitScreen(page, '/news');
        for (const viewport of devices) await test.step('desk ' + viewport.width, async () => {
          await page.setViewportSize(viewport);
          const toggle = page.getByRole('button', { name: /طوابير سير العمل/ });
          await expect(page.locator('.midone-news-desk')).toBeVisible();
          if (await toggle.isVisible()) {
            await expect(toggle).toContainText('فلاتر فارغة');
            await toggle.click();
          }
          const empty = page.getByRole('button', { name: /عرض الفلاتر الفارغة/ });
          await expect(empty).toHaveAttribute('aria-expanded', 'false');
          await empty.click();
          const group = page.getByRole('group', { name: 'فرز المسؤوليات' });
          const zero = group.getByRole('button', { name: /وارد الميدان/ });
          await zero.click();
          await group.getByRole('button', { name: /إخفاء الفلاتر الفارغة/ }).click();
          await expect(zero).toHaveAttribute('aria-pressed', 'true');
          await zero.click();
          if (await toggle.isVisible()) await toggle.click();
          await noOverflow(page);
        });

        await visitScreen(page, '/tasks');
        await expect(page.locator('.workspace-loading')).toHaveCount(0);
        const task = page.getByRole('button', { name: 'إسناد مهمة جديدة', exact: true });
        if (!assign) await expect(task).toHaveCount(0);
        else {
          await task.click();
          for (const viewport of devices) await test.step('task ' + viewport.width, async () => {
            await page.setViewportSize(viewport);
            await expect(page.locator('#task-assignee-input')).toHaveValue(user.id);
            await expect(page.getByText('أنت المسؤول حاليًا', { exact: false })).toBeVisible();
            await noOverflow(page);
          });
          await page.keyboard.press('Escape');
        }
        await visitScreen(page, '/work-calendar');
        await page.getByRole('button', { name: 'إضافة موعد', exact: true }).click();
        const taskType = page.getByLabel('نوع المهمة الجديدة');
        if (!assign) await expect(taskType.locator('option[value="task"]')).toHaveCount(0);
        else {
          await taskType.selectOption('task');
          for (const viewport of devices) await test.step('calendar ' + viewport.width, async () => {
            await page.setViewportSize(viewport);
            const recipient = page.getByLabel('المكلّف بالمهمة الجديدة');
            await expect(recipient).toHaveValue(user.id);
            await expect(recipient.locator('option:checked')).toContainText('(أنت)');
          });
        }
        await visitScreen(page, '/bulletins');
        await expect(page.locator('.workspace-loading')).toHaveCount(0);
        const launch = page.getByRole('button', { name: 'نشرة جديدة', exact: true });
        if (!manageBulletins) await expect(launch).toHaveCount(0);
        else {
          await launch.click();
          for (const viewport of devices) await test.step('bulletin ' + viewport.width, async () => {
            await page.setViewportSize(viewport);
            await expect(page.locator('#bulletin-editor')).toHaveValue(user.id);
            await expect(page.getByLabel('المذيعون (افصل بفاصلة)', { exact: true })).toHaveValue('');
            await expect(page.getByText('لم يُحدّد مذيع بعد', { exact: false })).toBeVisible();
            await page.getByRole('radio', { name: /من قالب/ }).click();
            const format = page.getByRole('combobox', { name: 'القالب', exact: true });
            await format.selectOption('fmt-main');
            await expect(page.getByLabel('المذيعون (افصل بفاصلة)', { exact: true })).toHaveValue('فيصل العتيبي');
            await expect(page.getByText('أسماء من القالب.', { exact: false })).toBeVisible();
            await page.getByRole('radio', { name: /نشرة فارغة/ }).click();
            await expect(page.getByLabel('المذيعون (افصل بفاصلة)', { exact: true })).toHaveValue('');
            await expect(page.locator('#bulletin-editor')).toHaveValue(user.id);
            await noOverflow(page);
          });
          await page.keyboard.press('Escape');
        }
        const newsId = 'polish-attribution-' + role;
        const saved = await page.request.post('/api/v1/data/sync', { headers, data: { ops: [{
          c: 'news', id: newsId, op: 'upsert', d: { id: newsId, title: 'اختبار مصدر الخبر', status: 'UNDER_REVIEW', content: script },
        }] } });
        expect((await saved.json()).results).toMatchObject([{ ok: true }]);
        await visitScreen(page, '/news/' + newsId);
        await expect(page.locator('#news-headline-input')).toHaveValue('اختبار مصدر الخبر');
        const approve = page.getByRole('button', { name: 'اعتماد الخبر للنشر', exact: true });
        if (role === 'JOURNALIST' || role === 'STATION_MANAGER') await expect(approve).toHaveCount(0);
        else {
          await approve.click();
          for (const viewport of devices) await test.step('approval ' + viewport.width, async () => {
            await page.setViewportSize(viewport);
            const credits = page.getByRole('region', { name: 'بيانات الخبر قبل القرار' });
            await expect(credits).toContainText('المصدر · غير محدّد');
            await expect(credits).toContainText('التصنيف · غير محدّد');
            await expect(credits).toContainText('بيانات الخبر غير مكتملة');
          });
          await page.keyboard.press('Escape');
          const data = await (await page.request.get('/api/v1/data')).json();
          expect(data.collections.news.find((row: { id: string }) => row.id === newsId).d.status).toBe('UNDER_REVIEW');
        }
        await visitScreen(page, '/news/new');
        const title = page.locator('#news-headline-input');
        const body = page.locator('#news-body-editor [contenteditable=true]');
        const summary = page.locator('#news-summary-textarea');
        const focus = page.getByRole('button', { name: 'وضع التركيز', exact: true });
        await title.fill('خبر للمراجعة المحلية');
        await body.fill(script);
        for (const viewport of devices) await test.step('news ' + viewport.width, async () => {
          await page.setViewportSize(viewport);
          await expect(page.locator('#news-source-select')).toHaveValue('');
          await expect(page.locator('#news-category-select')).toHaveValue('');
          await expect(page.getByText(/قراءة المذيع 8 ث/)).toBeVisible();
          await expect(page.locator('#news-body-editor')).toContainText('8 ثوانٍ');
          await summary.fill('مقدمة من كلمتين');
          await expect(page.getByText(/قراءة المذيع 10 ث/)).toBeVisible();
          await expect(page.locator('#news-body-editor')).toContainText('10 ثوانٍ');
          await focus.click();
          await expect(focus).toHaveAttribute('aria-pressed', 'true');
          await expect(page.locator('#news-short-title-input')).toBeHidden();
          await expect(page.locator('#news-graphics-fields')).toBeHidden();
          await expect(page.locator('#news-editor-metadata')).toBeHidden();
          await expect(page.getByRole('toolbar', { name: 'تنسيق النص' })).toBeHidden();
          if (role === 'EDITOR') await page.screenshot({ path: info.outputPath('writing-' + viewport.width + '.png') });
          await expect(title).toBeInViewport();
          await expect(summary).toBeInViewport();
          await expect(body).toBeInViewport();
          if (viewport.width < 640) {
            const footer = await page.getByRole('toolbar', { name: 'إجراءات تحرير الخبر' }).boundingBox();
            const start = (await body.boundingBox())!.y;
            expect(footer!.y - start, 'first line of the text should clear the sticky save controls').toBeGreaterThan(50);
          }
          await noOverflow(page);
          await focus.click();
          await expect(title).toHaveValue('خبر للمراجعة المحلية');
          await expect(body).toHaveText(script);
          await expect(summary).toHaveValue('مقدمة من كلمتين');
          await summary.fill('');
        });
        expect(errors).toEqual([]);
      } catch (error) {
        await page.screenshot({ path: info.outputPath('failure-' + role + '.png') });
        throw error;
      } finally { await page.context().close(); }
    });
  } finally {
    const current = await snapshot();
    const reset = await admin.page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      ...users.map(record => ({ c: 'users', id: record.id, op: 'upsert', d: record.d,
        baseV: current.users.find((row: { id: string }) => row.id === record.id).v })),
      { c: 'settings', id: settings.id, op: 'upsert', baseV: current.settings[0].v, d: settings.d },
    ] } });
    expect.soft((await reset.json()).results.map((result: { ok: boolean; message?: string }) => result.ok || result.message))
      .toEqual(Array(5).fill(true));
    await admin.close();
  }
});

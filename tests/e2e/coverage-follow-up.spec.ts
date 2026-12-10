import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const web = { 'X-NRCS-Client': 'web' };
const local = { id: 'ais07-gaza', title: 'متابعة اجتماع المجلس', stationId: 'gaza' };
const remote = { id: 'ais07-beirut', title: 'متابعة محطة بيروت', stationId: 'beirut' };
const wireId = 'wire-manual-ais07-evidence';
const newsId = 'ais07-approved-news';
const sourceTitle = 'تسجيل ميداني لاجتماع المجلس';
const newsTitle = 'اعتماد تفاصيل اجتماع المجلس';
const followPath = '/api/v1/stories/' + local.id + '/follow-up';

async function followPanel(page: Page, title: string) {
  await page.goto('/stories');
  await page.getByRole('button', { name: 'فتح ملف التغطية: ' + title, exact: true }).click();
  const mobile = page.getByRole('combobox', { name: 'عرض التغطية', exact: true });
  if (await mobile.isVisible()) await mobile.selectOption('room');
  else await page.getByRole('tab', { name: 'غرفة العمليات', exact: true }).click();
  return page.getByRole('region', { name: 'متابعة التغطية', exact: true });
}

test('Arabic coverage follow-up offers a bounded station subscription and reveals one authorized source', async ({ browser }, info) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const accounts = [admin];
  try {
    const snapshot = async () => (await (await admin.page.request.get('/api/v1/data')).json()).collections;
    const start = await snapshot();
    const sync = async (ops: object[]) => {
      const response = await admin.page.request.post('/api/v1/data/sync', { headers: web, data: { ops } });
      expect(response.ok(), await response.text()).toBe(true);
      for (const result of (await response.json()).results) expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    };
    const settings = start.settings[0];
    const now = new Date().toISOString();
    await sync([{ c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: { ...settings.d, stations: [
      { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
    ] } }]);
    await sync([['usr-2', 'gaza'], ['usr-3', 'beirut']].map(([id, stationId]) => {
      const row = start.users.find((entry: { id: string }) => entry.id === id);
      return { c: 'users', id, op: 'upsert', baseV: row.v, d: { ...row.d, stationId } };
    }));
    await sync([local, remote].map(story => ({
      c: 'stories', id: story.id, op: 'upsert', d: { ...story, slug: story.id, keywords: [],
        startedAt: now, updatedAt: now, createdAt: now, createdBy: 'usr-1', categoryId: 'cat-2', status: 'ACTIVE', priority: 'NORMAL' },
    })));
    const { user } = await (await admin.page.request.get('/api/v1/auth/me')).json();
    await sync([{ c: 'wires', id: wireId, op: 'upsert', d: { id: wireId, sourceId: 'manual', sourceName: 'مرصد المجلس',
      manual: true, title: sourceTitle, summary: 'تسجيل مصطنع للاختبار.', categories: [], publishedAt: now, fetchedAt: now,
      createdById: user.id, createdByName: user.fullName } }]);
    await sync([{ c: 'news', id: newsId, op: 'upsert', d: {
      id: newsId, title: newsTitle, stationId: 'gaza', slug: newsId, storyId: local.id, wireId, summary: '',
      content: 'تتضمن هذه المادة النص الكامل للمراجعة التحريرية في غرفة الأخبار ضمن بيانات الاختبار المحلية.',
      status: 'UNDER_REVIEW', sourceId: 'manual', categoryId: 'cat-2', authorId: 'usr-1',
      createdAt: now, updatedAt: now, isBreaking: false, priority: 'NORMAL', workflowLogs: [],
    } }]);
    const editor = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
    accounts.push(editor);
    const journalist = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    accounts.push(journalist);

    const outside = await followPanel(journalist.page, remote.title);
    await expect(outside.getByText(/محطة بيروت/)).toBeVisible();
    expect((await journalist.page.request.get(followPath)).status()).toBe(404);
    const panel = await followPanel(editor.page, local.title);
    await expect(panel.getByText(/محطة غزة/)).toBeVisible();
    await panel.getByLabel('مدة المتابعة').selectOption('1');
    await panel.getByRole('button', { name: 'اشترك في المتابعة' }).press('Enter');
    await expect(panel.getByText('المتابعة نشطة')).toBeVisible();
    await panel.getByRole('button', { name: 'إلغاء الاشتراك' }).click();
    await expect(panel.getByText('أُلغي الاشتراك.')).toBeVisible();
    await panel.getByRole('button', { name: 'اشترك في المتابعة' }).press('Enter');
    await expect(panel.getByText('المتابعة نشطة')).toBeVisible();

    const before = (await snapshot()).news.find((row: { id: string }) => row.id === newsId);
    await sync([{ c: 'news', id: newsId, op: 'upsert', baseV: before.v, d: { ...before.d, status: 'APPROVED' } }]);
    await expect(panel.getByText('أُرسل تنبيه المتابعة.')).toBeVisible();
    const link = panel.getByRole('link', { name: sourceTitle });
    await expect(link).toHaveAttribute('href', '/wires/' + wireId);
    await expect(panel.getByRole('link', { name: newsTitle })).toHaveAttribute('href', '/news/' + newsId);
    const delivered = (await (await editor.page.request.get('/api/v1/data')).json()).collections.notifications;
    expect(delivered.filter((row: { d: { title: string } }) => row.d.title === 'تحديث على تغطية تتابعها')).toHaveLength(1);
    await expect(outside.getByText(sourceTitle)).toHaveCount(0);

    for (const [width, scheme] of [[1440, 'light'], [390, 'dark']] as const) {
      await editor.page.setViewportSize({ width, height: 900 });
      await editor.page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await expect.poll(() => editor.page.locator('html').evaluate(node => node.classList.contains('dark'))).toBe(scheme === 'dark');
      await expect(link).toBeVisible();
      expect(await editor.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (process.env.MADAR_WORKSPACE_SCREENSHOTS === 'true') {
        await panel.screenshot({ path: info.outputPath('coverage-follow-up-' + width + '-' + scheme + '.png'), animations: 'disabled' });
      }
    }
    await link.click();
    await expect(editor.page).toHaveURL(new RegExp('/wires/' + wireId + '$'));
    await editor.page.getByRole('button', { name: /^الإشعارات/ }).click();
    const inbox = editor.page.locator('#notification-inbox');
    try {
      await expect(inbox.getByText('تحديث على تغطية تتابعها', { exact: true })).toHaveCount(1);
      await expect(inbox.getByText(sourceTitle, { exact: true })).toHaveCount(0);
    } finally {
      const closeInbox = inbox.getByRole('button', { name: 'إغلاق الإشعارات' });
      if (await closeInbox.isVisible()) await closeInbox.click();
    }
    expect(editor.errors).toEqual([]);
    expect(journalist.errors).toEqual([]);
  } finally {
    for (const account of accounts.reverse()) await account.close();
  }
});

import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const web = { 'X-NRCS-Client': 'web' };
const story = 'ais08-council';
const title = 'تغطية اجتماع المجلس';
const articleId = 'ais08-claim';
const claim = 'عُقد اجتماع المجلس يوم الثلاثاء.';
const counter = 'أكد المجلس أن الاجتماع عُقد الأربعاء ولم ينعقد الثلاثاء.';
const supporting = { id: 'wire-manual-ais08-supporting', title: 'بيان لجنة المجلس', quote: claim,
  date: '2026-11-20T13:00:00.000Z', reason: 'يذكر البيان الثلاثاء بوضوح.' };
const contrary = { id: 'wire-manual-ais08-contrary', title: 'بيان المجلس التصحيحي', quote: counter,
  date: '2026-11-21T10:00:00.000Z', reason: 'يحدد البيان يوم الأربعاء وينفي الثلاثاء.' };

test('Arabic claim review cites both records and gives the permitted editor the final reading', async ({ browser }, info) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const accounts = [admin];
  try {
    const snapshot = async () => (await (await admin.page.request.get('/api/v1/data')).json()).collections;
    const start = await snapshot();
    const now = new Date().toISOString();
    const sync = async (ops: object[]) => {
      const response = await admin.page.request.post('/api/v1/data/sync', { headers: web, data: { ops } });
      expect(response.ok(), await response.text()).toBe(true);
      for (const result of (await response.json()).results) expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    };
    const settings = start.settings[0];
    await sync([{ c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: { ...settings.d, stations: [
      { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
    ] } }]);
    await sync([['usr-2', 'gaza'], ['usr-3', 'beirut']].map(([id, stationId]) => {
      const row = start.users.find((entry: { id: string }) => entry.id === id);
      return { c: 'users', id, op: 'upsert', baseV: row.v, d: { ...row.d, stationId } };
    }));
    await sync([{ c: 'stories', id: story, op: 'upsert', d: { id: story, title, stationId: 'gaza', slug: story, keywords: [],
      startedAt: now, updatedAt: now, createdAt: now, createdBy: 'usr-1', categoryId: 'cat-2', status: 'ACTIVE', priority: 'NORMAL' } }]);
    const { user } = await (await admin.page.request.get('/api/v1/auth/me')).json();
    await sync([supporting, contrary].map(wire => ({ c: 'wires', id: wire.id, op: 'upsert', d: {
      id: wire.id, sourceId: 'manual', sourceName: 'مرصد المجلس', manual: true, title: wire.title,
      summary: wire.quote, categories: [], publishedAt: wire.date, fetchedAt: now, createdById: user.id, createdByName: user.fullName,
    } })));
    const related = [supporting, contrary].map((wire, index) => ({ id: 'ais08-link-' + index, title: 'خبر مرتبط ببيان ' + wire.title, wireId: wire.id }));
    await sync([{ id: articleId, title: 'خبر موعد اجتماع المجلس' }, ...related].map(article => ({
      c: 'news', id: article.id, op: 'upsert', d: { stationId: 'gaza', slug: article.id, storyId: story,
        content: article.id === articleId ? '<p>' + claim + '</p>' : '', sourceId: 'manual', eventDate: '2026-11-20',
        status: 'DRAFT', categoryId: 'cat-2', authorId: 'usr-1', createdAt: now, updatedAt: now, isBreaking: false,
        priority: 'NORMAL', workflowLogs: [], ...article },
    })));
    const stored = await snapshot();

    const editor = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 1440, height: 950 }, serviceWorkers: 'block' });
    accounts.push(editor);
    const foreign = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    accounts.push(foreign);
    const unauthorised = await foreign.page.request.post('/api/v1/stories/' + story + '/claim-comparison', {
      headers: web, data: { action: 'prepare', articleId, evidenceArticleIds: related.map(item => item.id) },
    });
    expect(unauthorised.status()).toBe(404);
    await foreign.page.goto('/stories/' + story);
    await expect(foreign.page.getByRole('heading', { name: 'ملف التغطية: ' + title, exact: true })).toHaveCount(0);

    const { page } = editor;
    await page.goto('/news-preparation');
    const sources = page.getByRole('region', { name: 'البحث في الأدلة' });
    await sources.getByRole('textbox', { name: 'ابحث في الأدلة' }).fill(title);
    await sources.getByRole('button', { name: 'بحث', exact: true }).click();
    const matchingCoverage = sources.getByRole('link', { name: title, exact: true });
    await expect(matchingCoverage).toHaveAttribute('href', '/stories/' + story);
    await matchingCoverage.click();
    await expect(page.getByRole('heading', { name: 'ملف التغطية: ' + title, exact: true })).toBeVisible();
    await page.getByRole('tab', { name: 'غرفة العمليات', exact: true }).click();
    const research = page.getByRole('region', { name: 'المراجعة التحريرية', exact: true });
    await research.getByRole('button', { name: 'مراجعة الأدلة', exact: true }).click();
    await research.getByText('مقارنة ادعاء بالمصادر', { exact: true }).click();
    await research.getByLabel('الخبر محل المراجعة').selectOption(articleId);
    await research.getByRole('button', { name: 'استرجع الاقتباسات' }).press('Enter');
    await research.getByLabel('اقتباس الادعاء').selectOption(claim);
    const result = research.getByRole('region', { name: 'نتيجة مقارنة الادعاء' });
    await research.getByRole('button', { name: 'اعرض حالة الأدلة' }).click();
    await expect(result.getByText('غير كافٍ', { exact: true })).toBeVisible();

    await research.getByLabel('المصدر الأول', { exact: true }).selectOption(supporting.id);
    await research.getByLabel('اقتباس المصدر الأول').selectOption(claim);
    await research.getByRole('button', { name: 'اعرض حالة الأدلة' }).click();
    await expect(result.getByText('يحتاج تحققًا', { exact: true })).toBeVisible();

    await research.getByLabel('دلالة المصدر الأول').selectOption('supports');
    await research.getByLabel('سبب تقييم المصدر الأول').fill(supporting.reason);
    const confirm = research.getByRole('button', { name: 'أكّد التقييم واعرض المقارنة' });
    const reviewed = research.getByRole('checkbox', { name: /راجعت الاقتباسات/ });
    await expect(confirm).toBeDisabled();
    await reviewed.check();
    await confirm.click();
    await expect(result.getByText('مدعوم بالاقتباس', { exact: true })).toBeVisible();

    await research.getByLabel('المصدر الثاني', { exact: true }).selectOption(contrary.id);
    await research.getByLabel('اقتباس المصدر الثاني').selectOption(counter);
    await research.getByLabel('دلالة المصدر الثاني').selectOption('contradicts');
    await research.getByLabel('سبب تقييم المصدر الثاني').fill(contrary.reason);
    await expect(confirm).toBeDisabled();
    await reviewed.check();
    await confirm.press('Enter');
    await expect(result.getByText('متعارض', { exact: true })).toBeVisible();
    const sourceLink = result.getByRole('link', { name: contrary.title, exact: true });
    await expect(sourceLink).toHaveAttribute('href', '/wires/' + contrary.id);
    await expect(result.locator('time[datetime="' + supporting.date + '"]')).toBeVisible();
    await expect(result.locator('time[datetime="2026-11-20"]')).toBeVisible();
    await expect(result.getByText('«' + counter + '»', { exact: true })).toBeVisible();
    for (const [width, scheme] of [[1440, 'light'], [390, 'dark']] as const) {
      await page.setViewportSize({ width, height: 950 });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await expect.poll(() => page.locator('html').evaluate(node => node.classList.contains('dark'))).toBe(scheme === 'dark');
      await expect(sourceLink).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (process.env.MADAR_WORKSPACE_SCREENSHOTS === 'true') {
        await result.screenshot({ path: info.outputPath('ais08-result-' + width + '-' + scheme + '.png'), animations: 'disabled' });
      }
    }
    const after = await snapshot();
    expect(after.news).toEqual(stored.news);
    expect(after.stories).toEqual(stored.stories);
    expect(after.wires).toEqual(stored.wires);
    await sourceLink.click();
    await expect(page).toHaveURL(new RegExp('/wires/' + contrary.id + '$'));
    expect(editor.errors).toEqual([]);
    expect(foreign.errors).toEqual([]);
  } finally {
    for (const account of accounts.reverse()) await account.close();
  }
});

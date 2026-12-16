import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const web = { 'X-NRCS-Client': 'web' };
const sourceId = 'wire-manual-ais04-source';
const sourceTitle = 'رصد ميداني موثّق للاجتماع';
const localStory = { id: 'ais04-gaza', title: 'تغطية اجتماع المجلس', stationId: 'gaza', locationName: '' };
const otherStory = { id: 'ais04-beirut', title: 'متابعة محطة بيروت', stationId: 'beirut', locationName: 'بيروت' };
const headline = 'اجتماع المجلس المحلي';
const privateTitle = 'عنوان محرّر خارج المحطة';

async function openReview(page: Page, title: string) {
  await page.goto('/stories');
  await page.getByRole('button', { name: 'فتح ملف التغطية: ' + title, exact: true }).click();
  const mobile = page.getByRole('combobox', { name: 'عرض التغطية', exact: true });
  if (await mobile.isVisible()) await mobile.selectOption('room');
  else await page.getByRole('tab', { name: 'غرفة العمليات', exact: true }).click();
  const review = page.getByRole('region', { name: 'المراجعة التحريرية', exact: true });
  await review.getByRole('button', { name: 'مراجعة الأدلة', exact: true }).click();
  return review;
}

test('Arabic coverage research displays scoped source records and treats missing or different dates as questions', async ({ browser }, testInfo) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const accounts: Awaited<ReturnType<typeof signIn>>[] = [admin];
  try {
    const snapshot = async () => (await (await admin.page.request.get('/api/v1/data')).json()).collections;
    const original = await snapshot();
    const sync = async (ops: object[]) => {
      const response = await admin.page.request.post('/api/v1/data/sync', { headers: web, data: { ops } });
      expect(response.ok(), await response.text()).toBe(true);
      for (const result of (await response.json()).results) expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    };
    const config = original.settings[0];
    await sync([{ c: 'settings', id: config.id, op: 'upsert', baseV: config.v, d: { ...config.d, stations: [
      { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
      { id: 'istanbul', name: 'إسطنبول', linkedIds: [] },
    ] } }]);
    await sync([['usr-2', 'gaza'], ['usr-3', 'beirut']].map(([id, stationId]) => {
      const user = original.users.find((entry: { id: string }) => entry.id === id);
      return { c: 'users', op: 'upsert', id, baseV: user.v, d: { ...user.d, stationId } };
    }));

    const now = new Date().toISOString();
    const { user: writer } = await (await admin.page.request.get('/api/v1/auth/me')).json();
    await sync([localStory, otherStory].map(story => ({
      c: 'stories', id: story.id, op: 'upsert', d: { ...story, description: '', slug: story.id, keywords: [],
        startedAt: now, updatedAt: now, createdAt: now, createdBy: 'usr-1', categoryId: 'cat-2', status: 'ACTIVE', priority: 'NORMAL' },
    })));
    await sync([{ c: 'wires', id: sourceId, op: 'upsert', d: { id: sourceId, sourceId: 'manual', sourceName: 'مرصد المجلس',
      manual: true, title: sourceTitle, summary: 'مادة رصد مسجّلة للاستخدام في الاختبار.', categories: [], publishedAt: now, fetchedAt: now,
      createdById: writer.id, createdByName: writer.fullName } }]);
    const entries: Array<{ id: string; title: string; stationId: string; eventDate: string; wireId?: string }> = [
      { id: 'ais04-news-first', title: headline, stationId: 'gaza', eventDate: '2026-11-20', wireId: sourceId },
      { id: 'ais04-news-second', title: headline, stationId: 'gaza', eventDate: '2026-11-22T09:00:00Z' },
      { id: 'ais04-news-incomplete', title: 'خبر يحتاج تاريخًا', stationId: 'gaza', eventDate: '' },
      { id: 'ais04-news-private', title: privateTitle, stationId: 'beirut', eventDate: '2026-11-20' },
      ...Array.from({ length: 22 }, (_, i) => ({ id: 'ais04-batch-' + i, title: 'مادة تحقق ' + i,
        stationId: 'gaza', eventDate: '2026-11-21', wireId: undefined })),
    ];
    await sync(entries.map(article => ({ c: 'news', id: article.id, op: 'upsert', d: {
      ...article, slug: article.id, storyId: localStory.id, summary: '', content: '', status: 'DRAFT',
      sourceId: article.wireId ? 'manual' : '', categoryId: 'cat-2', authorId: 'usr-1', authorName: writer.fullName,
      createdAt: now, updatedAt: now, isBreaking: false, priority: 'NORMAL', workflowLogs: [],
    } })));
    const stored = await snapshot();

    const editor = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
    accounts.push(editor);
    const foreign = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    accounts.push(foreign);

    const unavailable = await foreign.page.request.post('/api/v1/stories/' + localStory.id + '/editorial-review', {
      headers: web, data: { articleIds: [entries[0].id] },
    });
    expect(unavailable.status()).toBe(404);
    const other = await openReview(foreign.page, otherStory.title);
    await expect(other.getByText(/لا توجد أخبار مرتبطة متاحة/)).toBeVisible();
    await expect(other.getByText('زاوية ميدانية', { exact: true })).toBeVisible();
    await expect(other.getByText(sourceTitle, { exact: true })).toHaveCount(0);

    const { page } = editor;
    const batches: string[][] = [];
    page.on('request', request => {
      if (request.url().endsWith('/' + localStory.id + '/editorial-review')) batches.push(request.postDataJSON().articleIds);
    });
    const panel = await openReview(page, localStory.title);
    const questions = panel.getByRole('region', { name: 'أسئلة التحقق', exact: true });
    await expect(questions.getByText(/ما الهدف التحريري للتغطية/)).toBeVisible();
    // The client may also submit the foreign article as a hint. Only the 25 authorized records may be returned.
    expect(batches).toHaveLength(3);
    expect(new Set(batches.flat()).size).toBe(batches.flat().length);
    expect(batches.flat().filter(id => id !== 'ais04-news-private')).toHaveLength(25);
    const missingSource = questions.getByText(/أين المادة الأصلية/).locator('..');
    const link = missingSource.locator('a[href="/news/ais04-batch-21"]');
    await expect(link).toHaveText('مادة تحقق 21');
    await expect(link.locator('..')).toContainText('مسؤول المتابعة · ' + writer.fullName);
    await expect(questions.getByText(/متى وقع الحدث/)).toBeVisible();
    const dateQuestion = questions.getByText(/هل تشير التواريخ المختلفة/);
    await expect(dateQuestion).toBeVisible();
    const dateEvidence = dateQuestion.locator('..').locator('time');
    await expect(dateEvidence).toHaveCount(2);
    await expect(dateEvidence.first()).toHaveAttribute('datetime', '2026-11-20');
    await expect(dateEvidence.last()).toHaveAttribute('datetime', '2026-11-22T09:00:00.000Z');
    await expect(panel.getByRole('region', { name: 'زوايا للبحث', exact: true }).getByText('خلفية تفسيرية', { exact: true })).toBeVisible();
    const sources = panel.getByRole('region', { name: 'المصادر المسجّلة', exact: true });
    await expect(sources.locator('a[href^="/news/"]')).toHaveCount(25);
    const sourceLink = sources.getByRole('link', { name: sourceTitle, exact: true });
    await expect(sourceLink).toHaveAttribute('href', '/wires/' + sourceId);
    await expect(sources.getByText(/مرصد المجلس/)).toBeVisible();
    await expect(sources.locator('time[datetime="2026-11-20"]')).toBeVisible();
    await expect(panel.getByText(privateTitle, { exact: true })).toHaveCount(0);
    for (const [width, scheme] of [[1440, 'light'], [390, 'dark']] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await expect.poll(() => page.locator('html').evaluate(node => node.classList.contains('dark'))).toBe(scheme === 'dark');
      await expect(sourceLink).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (process.env.MADAR_WORKSPACE_SCREENSHOTS === 'true') {
        await panel.screenshot({ path: testInfo.outputPath('coverage-research-' + width + '-' + scheme + '.png'), animations: 'disabled' });
      }
    }
    const after = await snapshot();
    expect(after.stories).toEqual(stored.stories);
    expect(after.news).toEqual(stored.news);
    expect(after.wires).toEqual(stored.wires);
    await sourceLink.click();
    await expect(page).toHaveURL(new RegExp('/wires/' + sourceId + '$'));
    expect(editor.errors).toEqual([]);
    expect(foreign.errors).toEqual([]);
  } finally {
    for (const account of accounts.reverse()) await account.close();
  }
});

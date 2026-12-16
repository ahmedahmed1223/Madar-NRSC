import { expect, test } from '@playwright/test';
import { enterWorkspace, leaveEditors, openNav, signIn } from './helpers';

test('workspace tabs reuse records, guard unsaved closing, and restore account-scoped references only', async ({ browser }) => {
  const owner = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const page = owner.page;
  const bar = page.getByRole('navigation', { name: 'تبويبات مساحة العمل' });
  const title = page.locator('#news-headline-input');
  const originalTitles: string[] = [];
  const newsRoutes: string[] = [];
  try {
    await expect(bar).toBeVisible();
    await openNav(page, 'الأخبار');
    for (const index of [0, 1]) {
      await page.locator('button[title="تحرير الخبر"]').nth(index).click();
      await expect(title).not.toHaveValue('');
      originalTitles.push(await title.inputValue());
      newsRoutes.push(new URL(page.url()).pathname);
      await openNav(page, 'الأخبار');
    }
    await page.keyboard.press('Control+k');
    const search = page.getByRole('dialog', { name: 'البحث الموحد' });
    await search.getByRole('combobox', { name: /^بحث في/ }).fill(originalTitles[0]);
    await search.getByRole('option').filter({ hasText: originalTitles[0] }).first().click();
    await expect(page).toHaveURL(new RegExp(newsRoutes[0] + '$'));
    const first = bar.getByRole('button', { name: originalTitles[0], exact: true });
    await expect(first).toHaveCount(1);
    await expect(first).toHaveAttribute('aria-current', 'page');

    const actor = (await (await page.request.get('/api/v1/auth/me')).json()).user.id;
    const taskId = 'unified-workspace-task';
    const taskTitle = 'مهمة اختبار تبويبات العمل';
    const write = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'tasks', id: taskId, op: 'upsert',
        d: { id: taskId, title: taskTitle, assigneeId: actor, status: 'TODO', priority: 'NORMAL' } }] },
    });
    expect((await write.json()).results[0]).toMatchObject({ ok: true });
    await page.keyboard.press('Control+k');
    await search.getByRole('combobox', { name: /^بحث في/ }).fill(taskTitle);
    await search.getByRole('option').filter({ hasText: taskTitle }).click();
    const task = bar.getByRole('button', { name: taskTitle, exact: true });
    await expect(task).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('button', { name: 'التفاصيل والتسليم', exact: true })).toBeVisible();
    await first.click();
    await expect(title).toHaveValue(originalTitles[0]);
    const changedTitle = 'تعديل محلي لا ينشر أو يبث';
    await expect(title).toBeEditable();
    await title.fill(changedTitle);
    const closeFirst = bar.getByRole('button', { name: 'إغلاق تبويب ' + originalTitles[0], exact: true });
    await closeFirst.click();
    const close = page.getByRole('dialog', { name: 'إغلاق تبويب الخبر' });
    await close.getByRole('button', { name: 'البقاء', exact: true }).click();
    await expect(title).toHaveValue(changedTitle);
    await closeFirst.click();
    await close.getByRole('button', { name: 'تجاهل التعديلات وإغلاق', exact: true }).click();
    await expect(first).toHaveCount(0);

    await page.keyboard.press('Control+k');
    await search.getByRole('combobox', { name: /^بحث في/ }).fill(originalTitles[0]);
    await search.getByRole('option').filter({ hasText: originalTitles[0] }).first().click();
    await expect(title).toHaveValue(originalTitles[0]);
    await expect(title).toBeEditable();
    const savedTitle = 'عنوان حُفظ من نافذة إغلاق التبويب';
    await title.fill(savedTitle);
    await closeFirst.click();
    await close.getByRole('button', { name: 'حفظ وإغلاق التبويب', exact: true }).click();
    await expect(title).toHaveCount(0);
    await expect(first).toHaveCount(0);
    await expect(bar.getByRole('button', { name: savedTitle, exact: true })).toHaveCount(0);
    const firstId = decodeURIComponent(newsRoutes[0].split('/').at(-1)!);
    const news = (await (await page.request.get('/api/v1/data')).json()).collections.news;
    expect(news.find((row: { id: string }) => row.id === firstId).d).toMatchObject({ title: savedTitle, status: 'DRAFT' });

    const second = bar.getByRole('button', { name: originalTitles[1], exact: true });
    await expect(second).toBeVisible();
    await expect(task).toBeVisible();

    await second.click();
    const localTitle = 'مسودة محلية تحتاج إلى مقارنة';
    await expect(title).toBeEditable();
    await title.fill(localTitle);
    await task.click();
    await expect(page).toHaveURL(new RegExp('/tasks/' + taskId + '$'));
    await openNav(page, 'الرئيسية');

    const secondId = decodeURIComponent(newsRoutes[1].split('/').at(-1)!);
    const snapshot = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
    await expect.poll(async () => (await snapshot()).editLocks.filter((row: { d: { userId: string; expiresAt: string } }) =>
      row.d.userId === actor && Date.parse(row.d.expiresAt) > Date.now()).length).toBe(0);
    const saved = (await snapshot()).news.find((row: { id: string }) => row.id === secondId);
    const latestTitle = 'عنوان أحدث من الخادم';
    const edit = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'news', id: secondId, op: 'upsert', baseV: saved.v,
        d: { ...saved.d, title: latestTitle, updatedAt: new Date().toISOString() } }] },
    });
    expect((await edit.json()).results[0]).toMatchObject({ ok: true });

    const stored = await page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('madar-workspace-records:')));
    expect(stored).toHaveLength(1);
    const persisted = JSON.stringify(stored);
    expect(persisted).not.toContain(originalTitles[1]);
    expect(persisted).not.toContain(taskTitle);
    expect(persisted).not.toContain(changedTitle);

    const state = await page.context().storageState();
    await page.close();
    const reopened = await browser.newContext({ storageState: state, serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
    try {
      const restored = await reopened.newPage();
      const writes: string[] = [];
      restored.on('request', req => {
        if (req.method() !== 'GET' && /\/data\/sync$|\/broadcast|\/publish/.test(req.url())) writes.push(req.url());
      });
      await restored.goto('/');
      await enterWorkspace(restored);
      const restoredBar = restored.getByRole('navigation', { name: 'تبويبات مساحة العمل' });
      await expect(restoredBar).toBeHidden();
      await restored.getByRole('button', { name: /^الحساب / }).click();
      await restored.getByRole('button', { name: 'تبويبات مساحة العمل', exact: true }).click();
      await expect(restoredBar).toBeFocused();
      const restoredNews = restoredBar.getByRole('button', { name: latestTitle, exact: true });
      await expect(restoredNews).toBeVisible();
      await expect(restoredBar.getByRole('button', { name: taskTitle, exact: true })).toBeVisible();
      expect(await restored.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await expect(restored.locator('#news-headline-input')).toHaveCount(0);
      expect(writes).toEqual([]);
      await restoredNews.click();
      await expect(restored.locator('#news-headline-input')).toHaveValue(latestTitle);
      await expect(restored.getByText('تم تحديث الخبر على الخادم.', { exact: false })).toBeVisible();
      await restored.getByRole('button', { name: 'قارن النصين', exact: true }).click();
      await expect(restored.locator('ins').filter({ hasText: localTitle })).toBeVisible();
      await leaveEditors(restored);
    } finally { await reopened.close(); }

    const other = await signIn(browser, 'reporter@akhbar.tv', { serviceWorkers: 'block' });
    try {
      await other.page.evaluate(entries => entries.forEach(([key, value]) => localStorage.setItem(key, value)), stored);
      await other.page.reload();
      const otherBar = other.page.getByRole('navigation', { name: 'تبويبات مساحة العمل' });
      await expect(otherBar.getByRole('button', { name: latestTitle, exact: true })).toHaveCount(0);
      await expect(otherBar.getByRole('button', { name: taskTitle, exact: true })).toHaveCount(0);
    } finally { await other.close(); }
  } finally {
    if (page.isClosed()) await page.context().close();
    else await owner.close();
  }
});

test('workspace tabs reopen scoped programmes, episodes and bulletins', async ({ browser }) => {
  const owner = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { page } = owner;
    const bar = page.getByRole('navigation', { name: 'تبويبات مساحة العمل' });
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const references = [
      { list: 'programs', data: collections.programs.find((row: { d: { name?: string } }) => row.d?.name), title: 'name' },
      { list: 'episodes', data: collections.episodes.find((row: { d: { title?: string } }) => row.d?.title), title: 'title' },
      { list: 'bulletins', data: collections.bulletins.find((row: { d: { title?: string } }) => row.d?.title), title: 'title' },
    ];
    for (const ref of references) {
      expect(ref.data).toBeDefined();
      await page.goto('/' + ref.list + '/' + encodeURIComponent(ref.data.id));
      await expect(bar.getByRole('button', { name: ref.data.d[ref.title], exact: true })).toHaveAttribute('aria-current', 'page');
    }
    const episode = references[1];
    const button = bar.getByRole('button', { name: episode.data.d.title, exact: true });
    await button.click();
    await expect(page).toHaveURL(new RegExp('/episodes/' + episode.data.id + '$'));
    await bar.getByRole('button', { name: 'إغلاق تبويب ' + episode.data.d.title, exact: true }).click();
    await expect(page).toHaveURL(/\/episodes$/);
    await expect(button).toHaveCount(0);
    await bar.getByRole('button', { name: 'تخصيص مساحة العمل' }).click();
    const layout = page.getByRole('dialog', { name: 'تخصيص مساحة العمل' });
    await layout.getByRole('button', { name: 'تجميع تبويبات الأخبار والنشرات والبرامج' }).click();
    const pinned = references[2].data.d.title;
    await layout.getByRole('button', { name: 'تثبيت ' + pinned, exact: true }).click();
    await layout.getByRole('button', { name: /إغلاق التبويبات المحفوظة/ }).click();
    await expect(bar.getByRole('button', { name: pinned, exact: true })).toBeVisible();
    await expect(bar.getByRole('button', { name: references[0].data.d.name, exact: true })).toHaveCount(0);
  } finally { await owner.close(); }
});

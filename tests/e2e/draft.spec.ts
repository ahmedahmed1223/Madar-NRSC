import { expect, test } from '@playwright/test';
import { leaveEditors, openNav, signIn } from './helpers';

test('news fields survive an immediate reload, including embargo fields', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv');
  await openNav(page, 'الأخبار');
  await page.locator('button[title="تحرير الخبر"]').first().click();
  const title = page.getByPlaceholder('اكتب عنواناً جذاباً ودقيقاً يصف جوهر الحدث...');
  await title.fill('مسودة لا تضيع عند التحديث');
  await page.fill('#news-embargo', '2027-01-01T09:00');
  page.removeAllListeners('dialog');
  page.on('dialog', dialog => void dialog.accept());
  await page.reload();
  await page.getByRole('button', { name: 'استعادة المسودة الآن' }).click();
  await expect(title).toHaveValue('مسودة لا تضيع عند التحديث');
  await expect(page.locator('#news-embargo')).toHaveValue('2027-01-01T09:00');
  await close();
});

test('an immediate in-app route change flushes the pending news draft', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv');
  const installPause = () => {
    const nativeSetTimeout = window.setTimeout.bind(window);
    window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
      nativeSetTimeout(handler, timeout === 400 ? 60_000 : timeout, ...args)) as typeof window.setTimeout;
  };
  await page.evaluate(installPause);
  await openNav(page, 'الأخبار');
  await page.locator('button[title="تحرير الخبر"]').first().click();
  const title = page.getByPlaceholder('اكتب عنواناً جذاباً ودقيقاً يصف جوهر الحدث...');
  await title.fill('مسودة تبقى بعد مغادرة المحرر فوراً');
  // A browser-history change is within the app: beforeunload does not fire.
  await page.evaluate(() => window.history.back());
  await expect(title).toHaveCount(0);
  await page.evaluate(() => window.history.forward());
  await expect(title).toBeVisible();
  const restore = page.getByRole('button', { name: 'استعادة المسودة الآن' });
  await expect(restore).toBeVisible();
  await restore.click();
  await expect(title).toHaveValue('مسودة تبقى بعد مغادرة المحرر فوراً');
  await close();
});

test.describe('saved story with a conflicting device draft', () => {
  for (const width of [1440, 390, 1280]) {
    const selective = width === 1280;
    test(`compares the versions and restores only after confirmation at ${width}px`, async ({ browser }) => {
      const { page, errors, close } = await signIn(browser, 'editor@akhbar.tv', {
        viewport: { width, height: 900 }, serviceWorkers: 'block',
      });
      const localTitle = 'تقرير الميناء';
      const canonicalTitle = 'نشرة المطار';
      const id = `news-draft-conflict-${width}`;
      const storyUrl = `/news/${id}`;
      const snapshot = async () => {
        const response = await page.request.get('/api/v1/data');
        expect(response.ok()).toBe(true);
        return (await response.json()).collections.news as { id: string; v: number; d: Record<string, unknown> }[];
      };
      const saveServerVersion = async (d: Record<string, unknown>, baseV?: number) => {
        const response = await page.request.post('/api/v1/data/sync', {
          headers: { 'X-NRCS-Client': 'web' },
          data: { ops: [{ c: 'news', op: 'upsert', id, d, baseV }] },
        });
        expect(response.ok()).toBe(true);
        expect((await response.json()).results[0]).toMatchObject({ ok: true });
      };

      try {
        const me = (await (await page.request.get('/api/v1/auth/me')).json()).user;
        const [source] = await snapshot();
        await saveServerVersion({
          ...source.d, id, authorId: me.id, status: 'DRAFT', title: 'الخبر الأصلي',
          content: '<p>نص الخبر الأصلي</p>', embargoUntil: undefined, isBreaking: false,
          deletedAt: undefined, workflowLogs: [], updatedAt: '2026-01-01T00:00:00.000Z',
        });
        await page.goto(storyUrl);
        const title = page.locator('#news-headline-input');
        await expect(title).toBeEditable();
        await expect(title).toHaveValue('الخبر الأصلي');
        await title.fill(localTitle);
        const shortTitle = page.locator('#news-short-title-input');
        if (selective) await shortTitle.fill('تصحيح عنوان الشريط');
        await page.locator('#news-embargo').fill('2027-01-01T09:00');
        // Leave through the app so the editor flushes the local draft and releases its lease.
        await leaveEditors(page);
        await expect(title).toHaveCount(0);

        const story = (await snapshot()).find(row => row.id === id)!;
        await saveServerVersion({
          ...story.d, title: canonicalTitle, updatedAt: '2026-02-01T00:00:00.000Z',
          embargoUntil: selective ? '2028-01-02T10:15:00.000Z' : undefined,
        }, story.v);
        await page.goto(storyUrl);
        await expect(title).toBeEditable();
        await expect(title).toHaveValue(canonicalTitle);
        await expect(page.getByText(/تم تحديث الخبر على الخادم/)).toBeVisible();
        const compare = page.getByRole('button', { name: 'قارن النصين', exact: true });
        const restore = page.getByRole('button', { name: 'استعادة الحقول المحددة', exact: true });
        await compare.focus();
        await compare.press('Enter');
        await expect(compare).toBeFocused();
        const comparison = page.locator('[aria-live="polite"]').filter({ hasText: 'النص المشطوب' });
        await expect(comparison.locator('del').filter({ hasText: canonicalTitle })).toBeVisible();
        await expect(comparison.locator('ins').filter({ hasText: localTitle })).toBeVisible();
        await expect(restore).toBeDisabled();
        const embargo = comparison.getByRole('checkbox', { name: 'موعد حظر النشر' });
        await expect(embargo).not.toBeChecked();
        if (selective) await comparison.getByRole('checkbox', { name: 'عنوان الشريط' }).check();
        else {
          await comparison.getByRole('checkbox', { name: 'العنوان', exact: true }).check();
          await embargo.check();
        }
        await expect(title).toHaveValue(canonicalTitle);

        await restore.click();
        const confirm = page.getByRole('alertdialog', { name: 'استعادة مسودة من إصدار سابق' });
        await expect(confirm).toBeVisible();
        await confirm.getByRole('button', { name: 'إلغاء', exact: true }).click();
        await expect(restore).toBeFocused();
        await expect(title).toHaveValue(canonicalTitle);
        await expect(comparison).toBeVisible();

        await restore.click();
        await confirm.getByRole('button', { name: 'استعادة للمراجعة', exact: true }).click();
        if (selective) {
          await expect(shortTitle).toHaveValue('تصحيح عنوان الشريط');
          await expect(title).toHaveValue(canonicalTitle);
          const localDraft = () => page.evaluate(id => {
            const key = Object.keys(localStorage).find(k => k.includes(id) && k.includes('draft'));
            return key ? JSON.parse(localStorage.getItem(key)!) : null;
          }, id);
          await expect.poll(async () => (await localDraft())?.originalDraft?.title).toBe(localTitle);
          await page.getByRole('button', { name: 'حفظ التغييرات', exact: true }).click();
          await expect.poll(localDraft).toBeNull();
          await page.reload();
          await expect(shortTitle).toHaveValue('تصحيح عنوان الشريط');
          await expect(title).toHaveValue(canonicalTitle);
          const saved = (await snapshot()).find(row => row.id === id)!;
          expect(saved.d.embargoUntil).toBe('2028-01-02T10:15:00.000Z');
          expect(errors).toEqual([]);
          await close();
          return;
        }
        await expect(title).toHaveValue(localTitle);
        await expect(page.locator('#news-embargo')).toHaveValue('2027-01-01T09:00');
        await expect(comparison).toHaveCount(0);
        await expect(restore).toHaveCount(0);

        const saved = (await snapshot()).find(row => row.id === id)!;
        expect(saved.d.title).toBe(canonicalTitle);
        expect(saved.d.embargoUntil).toBeUndefined();
        expect(errors).toEqual([]);
        await close();
      } finally {
        await page.context().close();
      }
    });
  }
});

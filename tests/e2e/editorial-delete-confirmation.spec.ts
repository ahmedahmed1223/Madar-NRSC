import { test, expect } from '@playwright/test';
import type { SyncOp } from '../../src/shared/collections';
import { openNav, openSettingsSection, signIn } from './helpers';

for (const collection of ['stories', 'categories'] as const) {
  test(`${collection} deletion waits for the exact acknowledgement and does not announce a rejected write`, async ({ browser }) => {
    const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
    const story = collection === 'stories';
    const id = story ? 'story-delete-ack' : 'cat-delete-ack';
    const title = story ? 'تغطية لاختبار تأكيد الحذف' : 'تصنيف لاختبار تأكيد الحذف';
    const now = new Date().toISOString();
    const d = story ? {
      id, title, slug: id, keywords: [], categoryId: 'cat-2', createdBy: 'usr-1',
      createdAt: now, startedAt: now, updatedAt: now, priority: 'NORMAL', status: 'ACTIVE',
    } : { id, nameAr: title, slug: id, nameEn: 'Delete receipt', color: '#007388', colorCode: '#007388', orderIndex: 1 };
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
      const seed = await page.request.post('/api/v1/data/sync', {
        headers: { 'X-NRCS-Client': 'web' }, data: { ops: [{ c: collection, id, op: 'upsert', d }] },
      });
      const { results, rev, dbId } = await seed.json();
      expect(results[0]).toMatchObject({ ok: true, row: { id } });
      if (story) await page.goto('/stories');
      else {
        await page.reload();
        await openNav(page, 'الإعدادات');
        await openSettingsSection(page, 'تصنيفات الأخبار');
      }
      const remove = page.getByRole('button', { name: story ? 'حذف التغطية: ' + title : 'حذف تصنيف ' + title, exact: true });
      const confirm = page.getByRole(story ? 'alertdialog' : 'dialog').getByRole('button', { name: story ? 'حذف التغطية' : 'نعم، حذف التصنيف', exact: true });
      const success = story ? /حُذفت التغطية|تم حذف التغطية/ : /حُذف التصنيف|تم حذف التصنيف/;
      // A negative locator assertion could wait for a premature toast to expire.
      // Keep the actual notification history through the rejection instead.
      const stack = page.locator('.app-toast-stack');
      const notices = await stack.evaluateHandle(element => {
        const history: string[] = [];
        const observer = new MutationObserver(() => history.push(element.textContent || ''));
        observer.observe(element, { childList: true, subtree: true, characterData: true });
        return { history, observer };
      });
      const refused = 'لم يتم الحذف في اختبار التأكيد';
      let intercepted = false;
      await page.route('**/api/v1/data/sync', async route => {
        const { ops } = route.request().postDataJSON() as { ops: SyncOp[] };
        if (intercepted || !ops.some(op => op.c === collection && op.id === id)) return route.continue();
        intercepted = true;
        await gate;
        return route.fulfill({ json: { rev, dbId, results: ops.map(op => ({
          ok: false, code: 'FORBIDDEN', message: refused, current: op.id === id ? results[0].row : null,
        })) } });
      });
      await remove.click();
      await confirm.click();
      await expect.poll(() => intercepted).toBe(true);
      expect(await notices.evaluate(item => item.history.join(' '))).not.toMatch(success);
      release();
      await expect(page.getByText(refused).first()).toBeVisible();
      expect(await notices.evaluate(item => { item.observer.disconnect(); return item.history.join(' '); })).not.toMatch(success);
      await remove.click();
      await confirm.click();
      await expect(stack.getByRole('status').filter({ hasText: success })).toBeVisible();
    } finally {
      release();
      await close();
    }
  });
}

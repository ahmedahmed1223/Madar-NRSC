import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('reopening a story cannot overwrite an unacknowledged lock release', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'producer@akhbar.tv', { serviceWorkers: 'block' });
  let held = false;
  const unlock = async () => {
    if (!held) return;
    await page.evaluate(() => (window as Window & { releaseOutboxProbe?: () => void }).releaseOutboxProbe?.());
    held = false;
  };
  try {
    const data = await (await page.request.get('/api/v1/data')).json();
    const userId = (await (await page.request.get('/api/v1/auth/me')).json()).user.id;
    const story = data.collections.bulletinStories.find((row: any) => row.d.bulletinId === 'bul-demo-main' && !row.d.killed);
    const lockId = 'bulletinStories:' + story.id;
    const current = async () => (await (await page.request.get('/api/v1/data')).json()).collections.editLocks
      .find((row: any) => row.id === lockId && Date.parse(row.d.expiresAt) > Date.now());
    await page.goto('/bulletins/bul-demo-main');
    const opener = page.getByRole('button', { name: `فتح ${story.d.slug}`, exact: true });
    const form = page.getByTestId('story-editor');
    await opener.press('Enter');
    await expect(form).toBeVisible();
    await expect.poll(async () => (await current())?.d.userId).toBe(userId);

    // Block the existing outbox transport rather than editing its queue or the database.
    // The lock is granted only after the initial acquire's sync operation has completed.
    await page.evaluate(({ userId, dbId }) => new Promise<void>((ready) => {
      void navigator.locks.request('madar-sync:' + JSON.stringify([userId, dbId]), () =>
        new Promise<void>((release) => {
          (window as Window & { releaseOutboxProbe?: () => void }).releaseOutboxProbe = release;
          ready();
        }));
    }), { userId, dbId: data.dbId });
    held = true;
    const operations: string[] = [];
    page.on('request', request => {
      if (!request.url().endsWith('/api/v1/data/sync')) return;
      for (const op of request.postDataJSON()?.ops ?? []) {
        if (op.c === 'editLocks' && op.id === lockId) operations.push(op.op);
      }
    });
    await page.keyboard.press('Escape');
    await expect(form).not.toBeVisible();
    await opener.press('Enter');
    await expect(form).toBeVisible();
    // Reopened while release is still dirty, before its network request can begin.
    expect(operations).toEqual([]);
    expect((await current())?.d.userId).toBe(userId);
    await unlock();
    await expect.poll(() => operations[0]).toBe('delete');
    await expect.poll(() => operations[1]).toBe('upsert');
    await expect.poll(async () => (await current())?.d.userId).toBe(userId);
    await page.keyboard.press('Escape');
    await expect(form).not.toBeVisible();
    await expect.poll(current).toBeUndefined();
    await close();
  } finally {
    await unlock();
    await page.context().close();
  }
});

import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('two control screens exchange authority only after acknowledgment, without moving the live segment', async ({ browser }) => {
  const director = await signIn(browser, 'director@akhbar.tv', { serviceWorkers: 'block' });
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { collections } = await (await director.page.request.get('/api/v1/data')).json();
    const episode = collections.episodes.find((row: { d: { rundown: unknown[] } }) => row.d.rundown?.length >= 3);
    const { id } = episode;
    const start = await director.page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'onAir', op: 'upsert', id,
        d: { id, episodeId: id, status: 'LIVE', currentSegmentId: episode.d.rundown[0].id },
      }] },
    });
    const initial = (await start.json()).results[0].row;
    const panel = (account: typeof director) => account.page.getByRole('region', { name: 'تسليم التحكم في البث' });
    const next = (account: typeof director) => account.page.getByRole('button', { name: 'الفقرة التالية', exact: true });
    for (const account of [director, admin]) {
      await account.page.goto('/on-air');
      await account.page.getByLabel('الحلقة أو النشرة', { exact: true }).selectOption(id);
      await expect(panel(account)).toContainText(initial.d.operatorName);
    }
    await expect(next(admin)).toHaveCount(0);
    await panel(admin).getByRole('button', { name: 'طلب تسلّم التحكم' }).click();
    await expect(panel(admin)).toContainText('تتاح المراجعة الإدارية');
    await expect(panel(admin).getByRole('button', { name: 'استرداد التحكم' })).toHaveCount(0);
    await expect(panel(admin).getByRole('button', { name: 'سحب الطلب' })).toBeEnabled();
    await panel(director).getByRole('button', { name: 'تسليم التحكم' }).click();
    await expect(next(admin)).toHaveCount(0);
    await director.page.getByRole('alertdialog').getByRole('button', { name: 'تأكيد التسليم' }).click();
    await expect(next(admin)).toBeEnabled();
    await expect(next(director)).toHaveCount(0);
    for (const account of [director, admin]) {
      await expect(panel(account)).toContainText('آخر تسليم');
      await expect(panel(account).locator('time').first()).toHaveAttribute('datetime', initial.d.segmentStartedAt);
    }
    await next(admin).click();
    await expect(panel(director).locator('time').first()).not.toHaveAttribute('datetime', initial.d.segmentStartedAt);
    await director.page.reload();
    await expect(panel(director).locator('time').first()).toHaveAttribute('datetime', (await panel(admin).locator('time').first().getAttribute('datetime'))!);
    const current = async (account: typeof director) => (await (await account.page.request.get('/api/v1/data')).json())
      .collections.onAir.find((row: { id: string }) => row.id === id);
    const baseline = await current(admin);
    const advance = async (account: typeof director) => (await (await account.page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'onAir', op: 'upsert', id, baseV: baseline.v,
        d: { id, episodeId: id, status: 'LIVE', currentSegmentId: episode.d.rundown[2].id } }] },
    })).json()).results[0];
    const [winner, blocked] = await Promise.all([advance(admin), advance(director)]);
    expect(winner.ok).toBe(true);
    expect(blocked.ok).toBe(false);
    for (const account of [admin, director]) {
      await account.page.reload();
      await expect(panel(account).locator('time').first()).toHaveAttribute('datetime', winner.row.d.segmentStartedAt);
      const latest = await current(account);
      expect(latest.d.currentSegmentId).toBe(episode.d.rundown[2].id);
      expect(latest.d.log).toHaveLength(baseline.d.log.length + 1);
    }
    expect([...director.errors, ...admin.errors]).toEqual([]);
  } finally { await director.close(); await admin.close(); }
});

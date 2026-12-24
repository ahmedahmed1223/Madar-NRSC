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
    await expect(panel(admin)).toContainText('بانتظار قرار المتحكم الحالي');
    await expect(panel(admin).getByRole('button', { name: 'استلام التحكم مباشرة' })).toBeEnabled();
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

for (const pending of [false, true]) test(`SUPER_ADMIN can cancel then take control directly ${pending ? 'with an unanswered request' : 'without requesting it'} and preserve timing`, async ({ browser }) => {
  const director = await signIn(browser, 'director@akhbar.tv', { serviceWorkers: 'block' });
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    // The normal handover leaves the demo episode live under a different operator.
    const id = pending ? 'air-pending-takeover' : 'air-direct-takeover';
    const { collections } = await (await admin.page.request.get('/api/v1/data')).json();
    const { user } = await (await admin.page.request.get('/api/v1/auth/me')).json();
    expect(user.role).toBe('SUPER_ADMIN');
    const sample = collections.episodes.find((row: { d: { rundown: unknown[] } }) => row.d.rundown?.length >= 2).d;
    const rundown = sample.rundown.slice(0, 2).map((segment: object, index: number) =>
      ({ ...segment, id: `${id}-${index}`, episodeId: id }));
    const sync = async (account: typeof director, op: object) => (await (await account.page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' }, data: { ops: [op] },
    })).json()).results[0];
    const created = await sync(admin, { c: 'episodes', op: 'upsert', id,
      d: { ...sample, id, title: 'اختبار الاستلام الفوري', status: 'PLANNING', guests: [], questions: [], rundown },
    });
    expect(created.ok).toBe(true);
    const live = { id, episodeId: id, status: 'LIVE', currentSegmentId: rundown[0].id };
    const start = await sync(director, { c: 'onAir', op: 'upsert', id, d: live });
    expect(start.ok).toBe(true);
    const initial = start.row;
    const current = async () => (await (await director.page.request.get('/api/v1/data')).json())
      .collections.onAir.find((row: { id: string }) => row.id === id);
    const panel = (account: typeof director) => account.page.getByRole('region', { name: 'تسليم التحكم في البث' });
    const next = (account: typeof director) => account.page.getByRole('button', { name: 'الفقرة التالية', exact: true });
    const takeover = (account: typeof director) => panel(account).getByRole('button', { name: 'استلام التحكم مباشرة' });
    for (const account of [director, admin]) {
      await account.page.goto('/on-air');
      const show = account.page.getByLabel('الحلقة أو النشرة', { exact: true });
      const switchingLive = await show.inputValue() !== id && await panel(account).isVisible();
      await show.selectOption(id);
      if (switchingLive) await account.page.getByRole('alertdialog').getByRole('button', { name: 'تبديل العرض' }).click();
      await expect(show).toHaveValue(id);
      await expect(panel(account)).toContainText(initial.d.operatorName);
    }
    if (pending) {
      await panel(admin).getByRole('button', { name: 'طلب تسلّم التحكم' }).click();
      await expect(panel(admin).getByRole('button', { name: 'سحب الطلب' })).toBeEnabled();
    }
    const reviewed = await current();
    expect(reviewed.d.controlRequest?.userId).toBe(pending ? user.id : undefined);
    const dialog = admin.page.getByRole('dialog');
    const reason = 'تعذر الاتصال بالمخرج في الاختبار المحلي';
    await takeover(admin).click();
    await dialog.getByRole('textbox').fill(reason);
    await dialog.getByRole('button', { name: 'إلغاء' }).click();
    await expect(dialog).toBeHidden();
    await expect(next(admin)).toHaveCount(0);
    await expect(next(director)).toBeEnabled();
    expect(await current()).toMatchObject({ v: reviewed.v, d: { operatorId: initial.d.operatorId } });

    await takeover(admin).click();
    await dialog.getByRole('textbox').fill(reason);
    await dialog.getByRole('button', { name: 'تأكيد الاستلام الفوري' }).click();
    await expect(next(admin)).toBeEnabled();
    await expect(admin.page.getByRole('button', { name: 'الاختصارات مقفلة' })).toBeVisible();
    await expect(next(director)).toHaveCount(0);
    await expect(panel(director).getByRole('button', { name: 'طلب تسلّم التحكم' })).toBeEnabled();
    await expect(takeover(director)).toHaveCount(0);
    for (const account of [director, admin]) {
      await expect(panel(account)).toContainText(user.fullName);
      await expect(panel(account).locator('time').first()).toHaveAttribute('datetime', initial.d.segmentStartedAt);
    }
    const transferred = await current();
    expect(transferred.d).toMatchObject({ ...live, operatorId: user.id, segmentStartedAt: initial.d.segmentStartedAt, log: initial.d.log });
    expect(transferred.d.controlRequest).toBeUndefined();
    const blocked = await sync(director, { c: 'onAir', op: 'upsert', id, baseV: transferred.v,
      d: { ...live, currentSegmentId: rundown[1].id },
    });
    expect(blocked.ok).toBe(false);
    expect([...director.errors, ...admin.errors]).toEqual([]);
  } finally { await director.close(); await admin.close(); }
});

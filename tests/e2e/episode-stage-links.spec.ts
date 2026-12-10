import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const episodePath = '/episodes/ep-101';
const webHeaders = { 'X-NRCS-Client': 'web' };

test('episode stage links preserve history, segment focus, and existing read-only permissions', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const accounts = [admin];
  try {
    const snapshot = async () => (await (await admin.page.request.get('/api/v1/data')).json()).collections;
    const initial = await snapshot();
    const episode = initial.episodes.find((entry: { id: string }) => entry.id === 'ep-101');
    const segmentId = episode.d.rundown[0].id;
    const roles = [
      { email: 'producer@akhbar.tv',
        customPermissions: ['episodes.view', '!episodes.edit', '!rundown.edit', '!rundown.reorder', '!rundown.presenter_teleprompter'] },
      { email: 'journalist@akhbar.tv',
        customPermissions: ['!episodes.view', '!episodes.create', '!episodes.edit', '!rundown.view', '!rundown.edit', '!rundown.reorder', '!rundown.presenter_teleprompter'] },
    ];
    const access = await admin.page.request.post('/api/v1/data/sync', {
      headers: webHeaders, data: { ops: roles.map(({ email, customPermissions }) => {
        const row = initial.users.find((item: { d: { email: string } }) => item.d.email === email);
        return { c: 'users', id: row.id, op: 'upsert', baseV: row.v, d: { ...row.d, customPermissions } };
      }) },
    });
    expect(access.ok()).toBe(true);
    expect((await access.json()).results).toMatchObject([{ ok: true }, { ok: true }]);

    const reader = await signIn(browser, 'producer@akhbar.tv', { serviceWorkers: 'block' });
    accounts.push(reader);
    const { page } = reader;
    const ops: string[] = [];
    page.on('request', request => {
      if (request.method() !== 'POST' || !request.url().endsWith('/api/v1/data/sync')) return;
      for (const op of request.postDataJSON().ops ?? []) {
        if (['episodes', 'programs', 'onAir', 'editLocks'].includes(op.c)) ops.push(op.c);
      }
    });
    const tab = (key: string) => page.locator('#episode-tab-' + key.toUpperCase());
    const active = async (key: string) => expect(tab(key)).toHaveAttribute('aria-pressed', 'true');
    const address = async (path: string) => expect.poll(() => new URL(page.url()).pathname + new URL(page.url()).search).toBe(path);

    await page.goto(episodePath + '?stage=script');
    await active('script');
    await expect(page.locator('#intro-script-textarea')).toHaveAttribute('readonly', '');
    await expect(page.locator('#intro-script-textarea')).toHaveValue(episode.d.introScript);
    await page.reload();
    await active('script');

    const historyBefore = await page.evaluate(() => history.length);
    await tab('questions').press('Enter');
    await address(episodePath + '?stage=questions');
    await active('questions');
    await page.goBack();
    await address(episodePath + '?stage=script');
    await active('script');
    await page.goForward();
    await active('questions');
    await tab('questions').click();
    expect(await page.evaluate(() => history.length)).toBe(historyBefore + 1);

    await tab('notes').click();
    await active('notes');
    await address(episodePath + '?stage=questions');
    await page.goBack();
    await active('script');
    await page.goForward();
    await active('questions');

    for (const stage of ['guests', 'plan', 'rundown']) {
      await tab(stage).click();
      await address(episodePath + '?stage=' + stage);
      await active(stage);
    }
    const segmentPath = episodePath + '/segments/' + encodeURIComponent(segmentId) + '?stage=script';
    await page.goto(segmentPath);
    await active('rundown');
    const segment = page.locator('[data-sortable-item="' + segmentId + '"]');
    await expect(segment).toBeFocused();
    await tab('guests').click();
    await address(episodePath + '?stage=guests');
    await page.goBack();
    await active('rundown');
    await expect(segment).toBeFocused();

    await page.goto(episodePath + '?stage=notes');
    await active('plan');
    await page.goto('/episodes/missing-fixture-episode?stage=script');
    await expect(page.getByText(/هذه الحلقة لم تعد متاحة/)).toBeVisible();
    await expect(tab('script')).toHaveCount(0);
    expect(ops).toEqual([]);
    expect((await snapshot()).episodes).toEqual(initial.episodes);

    const denied = await signIn(browser, 'journalist@akhbar.tv', { serviceWorkers: 'block' });
    accounts.push(denied);
    await denied.page.goto(episodePath + '?stage=script');
    await expect(denied.page.getByRole('heading', { name: episode.d.title, exact: true })).toHaveCount(0);
    await expect(denied.page.getByRole('heading', { name: /هذه الصفحة ليست ضمن صفحات دورك|هذه الوحدة غير متاحة/ })).toBeVisible();
    await expect(denied.page.locator('#intro-script-textarea')).toHaveCount(0);
  } finally {
    for (const account of accounts.reverse()) await account.page.context().close();
  }
});

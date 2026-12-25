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

test('episode review flags text repetitions without changing readiness or saving', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  let reader: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const snapshot = async () => (await (await admin.page.request.get('/api/v1/data')).json()).collections;
    const initial = await snapshot();
    const sample = initial.episodes.find((entry: { id: string }) => entry.id === 'ep-101');
    const producer = initial.users.find((entry: { d: { email: string } }) => entry.d.email === 'producer@akhbar.tv');
    const id = 'episode-editorial-review-fixture';
    const question = (index: number, questionText: string) =>
      ({ id: 'review-question-' + index, episodeId: id, questionText, orderIndex: index, isAsked: false });
    const save = await admin.page.request.post('/api/v1/data/sync', { headers: webHeaders, data: { ops: [
      { c: 'users', id: producer.id, op: 'upsert', baseV: producer.v, d: {
        ...producer.d, customPermissions: ['episodes.view', '!episodes.edit', '!rundown.edit', '!rundown.reorder', '!rundown.presenter_teleprompter'],
      } },
      { c: 'episodes', id, op: 'upsert', d: {
        ...sample.d, id, title: 'حلقة مراجعة التكرار', status: 'PLANNING', producerId: producer.id,
        topics: [
          { id: 'review-topic-1', title: 'أثرُ أسعار النقل' },
          { id: 'review-topic-2', title: 'اثر أسعار النقل!' },
          { id: 'review-topic-3', title: 'أثر أسعار الوقود' },
        ],
        questions: [question(1, 'كيف تأثر النشاط؟'), question(2, 'كيف تَأثّر النشاط?'), question(3, 'متى تأثر النشاط؟')],
        guests: [], rundown: [{ ...sample.d.rundown[0], id: 'review-segment', episodeId: id,
          title: 'مرجع اكتمال الفقرة', segmentType: 'READER', scriptText: 'مقدمة جاهزة للتقديم.', guests: [], guestId: undefined }],
      } },
    ] } });
    expect(save.ok()).toBe(true);
    expect((await save.json()).results).toMatchObject([{ ok: true }, { ok: true }]);
    const beforeReview = await snapshot();

    reader = await signIn(browser, 'producer@akhbar.tv', { serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
    const { page } = reader;
    await page.goto('/episodes/' + id + '?stage=rundown');
    const preparation = page.getByRole('region', { name: 'قائمة تحضير الحلقة' });
    await expect(preparation.getByText('كل الأقسام سلّمت المواد المطلوبة.')).toBeVisible();
    const review = preparation.getByRole('group', { name: 'مراجعة تكرار المحاور والأسئلة' });
    await expect(review).toBeVisible({ timeout: 5000 });
    await review.locator('summary').press('Enter');
    await expect(review.getByText('أثرُ أسعار النقل', { exact: true })).toBeVisible();
    await expect(review.getByText('كيف تأثر النشاط؟', { exact: true })).toBeVisible();
    await expect(review.getByText('أثر أسعار الوقود', { exact: true })).toHaveCount(0);
    await expect(review.getByText('متى تأثر النشاط؟', { exact: true })).toHaveCount(0);
    await review.getByRole('button', { name: 'مراجعة المحاور' }).click();
    await expect(page.locator('#episode-tab-PLAN')).toBeFocused();
    await expect(page.locator('#episode-tab-PLAN')).toHaveAttribute('aria-pressed', 'true');
    const planReview = page.getByRole('region', { name: 'قائمة تحضير الحلقة' }).getByRole('group', { name: 'مراجعة تكرار المحاور والأسئلة' });
    if (!await planReview.getByRole('button', { name: 'مراجعة الأسئلة' }).isVisible()) {
      await planReview.locator('summary').press('Enter');
    }
    await planReview.getByRole('button', { name: 'مراجعة الأسئلة' }).click();
    await expect(page.locator('#episode-tab-QUESTIONS')).toBeFocused();
    await expect(page.locator('#episode-tab-QUESTIONS')).toHaveAttribute('aria-pressed', 'true');
    const afterReview = await snapshot();
    expect(afterReview.episodes).toEqual(beforeReview.episodes);
    expect(afterReview.onAir).toEqual(beforeReview.onAir);
  } finally {
    await reader?.page.context().close();
    await admin.page.context().close();
  }
});

test('Midone shows the episode time budget from known durations without pretending missing time is complete', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
    beforeNavigate: async page => { await page.addInitScript(() => localStorage.setItem('nrcs-ui-style', 'midone')); },
  });
  try {
    const readEpisode = async () => (await (await page.request.get('/api/v1/data')).json()).collections.episodes.find((row: { id: string }) => row.id === 'ep-101');
    const original = await readEpisode();
    const setDurations = async (seconds: number[]) => {
      const latest = await readEpisode();
      const result = await page.request.post('/api/v1/data/sync', { headers: webHeaders, data: { ops: [{
        c: 'episodes', id: latest.id, op: 'upsert', baseV: latest.v,
        d: { ...latest.d, status: 'PLANNING', durationMinutes: 45,
          rundown: seconds.map((durationSeconds, index) => ({ ...original.d.rundown[0], id: `mdr-budget-${index}`, title: `فقرة اختبار ${index + 1}`, orderIndex: index + 1, durationSeconds })) },
      }] } });
      expect((await result.json()).results[0]).toMatchObject({ ok: true });
    };
    await setDurations([1800, 0, 900]);
    await page.goto(episodePath);
    const budget = page.getByRole('meter', { name: 'المدد المدخلة من مدة الحلقة' });
    await expect(budget).toBeVisible();
    await expect(budget).toHaveAttribute('aria-valuemax', '2700');
    await expect(budget).toHaveAttribute('aria-valuenow', '2700');
    await expect(budget).toHaveAttribute('aria-valuetext', /الفقرات بلا مدة: 1/);
    await expect(budget).not.toHaveAttribute('aria-valuetext', /مطابق للمدة/);
    await setDurations([1800, 300, 900]);
    await page.reload();
    await expect(budget).toHaveAttribute('aria-valuetext', /يزيد 5 د/);
    await expect(budget).toHaveAttribute('aria-valuenow', '2700');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
  } finally { await close(); }
});

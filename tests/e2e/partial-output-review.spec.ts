import { expect, test, type Page } from '@playwright/test';
import { productionSummary } from '../../src/shared/workload';
import { signIn } from './helpers';

test('mobile partial return retries safely and preserves both versions through final approval', async ({ browser }, testInfo) => {
  test.setTimeout(100_000);
  const id = 'browser-partial-output-review';
  const url = `/cards/${id}`;
  const title = 'تقرير قيد المراجعة الجزئية';
  const firstText = 'الإفادة الأولى غير مكتملة';
  const secondText = 'الإفادة الثانية وفيها مقابلة الضيف';
  const finalText = 'التقرير النهائي بالصوت والصورة';
  const returnText = 'أعد تسجيل مقابلة الضيف';
  const as = async (email: string, width: number, body: (page: Page) => Promise<void>) => {
    const { page, errors } = await signIn(browser, email, { viewport: { width, height: width === 390 ? 844 : width === 360 ? 800 : 900 }, serviceWorkers: 'block' });
    try {
      await body(page);
      expect(errors).toEqual([]);
    } finally {
      // No editors/locks on this card journey; close before the other role starts.
      await page.context().close();
    }
  };
  const manager = 'editor@akhbar.tv';
  const worker = 'journalist@akhbar.tv';

  await as(manager, 1440, async page => {
    const card = {
      id, title, kind: 'PROGRAM', priority: 'URGENT', status: 'OPEN', ownerId: 'usr-2',
      dueAt: new Date(Date.now() + 3_600_000).toISOString(),
      steps: [{ id: 'coverage', title: 'إفادة المراسل', type: 'edit', status: 'IN_PROGRESS', complexity: 1, assigneeId: 'usr-3', reviewerId: 'usr-2' }],
    };
    const stored = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: {
      ops: [{ c: 'productionCards', id, op: 'upsert', d: card }],
    } });
    expect((await stored.json()).results[0]).toMatchObject({ ok: true });
  });

  await as(worker, 360, async page => {
    await page.goto(url);
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    const step = page.getByTestId('card-step-coverage');
    await step.getByRole('button', { name: 'تسليم إفادة أولية', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'تسليم إفادة أولية' });
    await expect(dialog).toHaveJSProperty('dir', 'rtl');
    await expect(dialog.getByLabel('الإفادة والمخرجات المتاحة')).toBeFocused();
    const fits = await dialog.evaluate(element => {
      const box = element.getBoundingClientRect();
      return innerWidth === 360 && box.x >= 0 && box.right <= innerWidth;
    });
    expect(fits).toBe(true);
    const attempts: { entryId: string; token: string; ok: boolean; code?: string; version?: number }[] = [];
    await page.route('**/api/v1/data/sync', async route => {
      const { ops } = route.request().postDataJSON();
      const index = ops.findIndex((op: { c: string; id: string }) => op.c === 'productionCards' && op.id === id);
      if (index < 0) return route.continue();
      const entry = ops[index].d?.log?.find((item: { text: string }) => item.text === firstText);
      if (!entry) return route.continue();
      const reply = await route.fetch();
      const result = (await reply.json()).results[index];
      attempts.push({ entryId: entry.id, token: ops[index].requestId, ok: result.ok, code: result.code, version: (result.row ?? result.current)?.v });
      if (attempts.length === 1) return route.abort('connectionreset');
      return route.fulfill({ response: reply });
    });
    await dialog.getByLabel('الإفادة والمخرجات المتاحة').fill(firstText);
    await dialog.getByRole('button', { name: 'تسجيل التسليم الجزئي' }).click();
    await expect.poll(() => attempts.length, { timeout: 20_000 }).toBe(2);
    expect(attempts[0]).toMatchObject({ entryId: expect.any(String), token: expect.any(String), ok: true });
    expect(attempts[1]).toMatchObject({ entryId: attempts[0].entryId, token: attempts[0].token });
    await testInfo.attach('mobile-partial-sync-responses', { body: JSON.stringify(attempts), contentType: 'application/json' });
    expect(attempts[0].version).toEqual(expect.any(Number));
    expect(attempts[1]).toMatchObject({ ok: true, version: attempts[0].version });
    await expect(page.getByRole('status', { name: 'متصل بالخادم' })).toBeAttached();
    await expect(page.getByText('تسليم جزئي · إصدار 1', { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByText(firstText, { exact: true })).toHaveCount(1);
    const data = await (await page.request.get('/api/v1/data')).json();
    const saved = data.collections.productionCards.find((record: { id: string }) => record.id === id).d;
    expect(saved.steps[0].status).toBe('IN_PROGRESS');
    expect(saved.log.filter((entry: { delivery?: string }) => entry.delivery === 'PARTIAL')).toEqual([
      expect.objectContaining({ id: attempts[0].entryId, text: firstText }),
    ]);
  });

  await as(manager, 390, async page => {
    await page.goto(url);
    await expect(page.getByText(firstText, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'تسليم إفادة أولية', exact: true })).toHaveCount(0);
    const openReturn = page.getByRole('button', { name: 'إرجاع التسليم الجزئي', exact: true });
    await openReturn.click();
    const returned = page.getByRole('dialog', { name: 'إرجاع التسليم الجزئي' });
    const reason = returned.getByRole('textbox');
    await expect(reason).toHaveAccessibleName('سبب الإرجاع');
    const confirm = returned.getByRole('button', { name: 'تأكيد إرجاع التسليم' });
    await expect(returned).toHaveJSProperty('dir', 'rtl');
    await expect(reason).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(returned).toHaveCount(0);
    await expect(openReturn).toBeFocused();
    await openReturn.click();
    await expect(reason).toBeFocused();
    await expect(confirm).toBeDisabled();
    const fits = await returned.evaluate(element => {
      const box = element.getBoundingClientRect();
      return window.innerWidth === 390 && box.x >= 0 && box.right <= window.innerWidth;
    });
    expect(fits).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('partial-return-390.png') });
    const dataBefore = await (await page.request.get('/api/v1/data')).json();
    const current = dataBefore.collections.productionCards.find((row: { id: string }) => row.id === id);
    expect(current).toBeDefined();
    const decisions: { id: string; token: string; ok: boolean; version?: number }[] = [];
    let releaseRefusal!: () => void;
    const responseHeld = new Promise<void>(resolve => { releaseRefusal = resolve; });
    let rejectedRequestSeen = false;
    await page.route('**/api/v1/data/sync', async route => {
      const { ops } = route.request().postDataJSON();
      const index = ops.findIndex((op: { c: string; id: string }) => op.c === 'productionCards' && op.id === id);
      const entry = ops[index]?.d?.log?.find((item: { text: string }) => item.text === returnText);
      if (!entry) return route.continue();
      if (!rejectedRequestSeen) {
        rejectedRequestSeen = true;
        await responseHeld;
        return route.fulfill({ json: { rev: dataBefore.rev, dbId: dataBefore.dbId, results: [{ ok: false, code: 'CONFLICT', message: 'لم تُقبل هذه المحاولة', current }] } });
      }
      const response = await route.fetch();
      const result = (await response.json()).results[index];
      decisions.push({ id: entry.id, token: ops[index].requestId, ok: result.ok, version: result.row?.v });
      if (decisions.length === 1) return route.abort('connectionreset');
      return route.fulfill({ response });
    });
    await reason.fill(returnText);
    await confirm.click();
    try {
      await expect.poll(() => rejectedRequestSeen).toBe(true);
      // The optimistic append is not a canonical decision and must not dismiss the review.
      await expect(returned).toBeVisible({ timeout: 2000 });
      await expect(reason).toHaveValue(returnText);
      await expect(reason).toBeDisabled();
    } finally {
      releaseRefusal();
    }
    await expect(returned.getByRole('alert')).toBeVisible();
    await expect(reason).toHaveValue(returnText);
    await expect(confirm).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath('partial-return-retry-390.png') });
    await confirm.click();
    await expect.poll(() => decisions.length, { timeout: 20_000 }).toBe(2);
    expect(decisions[0]).toMatchObject({ id: expect.any(String), token: expect.any(String), ok: true, version: expect.any(Number) });
    expect(decisions[1]).toEqual(decisions[0]);
    const afterReturn = await (await page.request.get('/api/v1/data')).json();
    const record = afterReturn.collections.productionCards.find((row: { id: string }) => row.id === id);
    expect(record.v).toBe(current.v + 1);
    expect(record.d.steps[0].status).toBe('IN_PROGRESS');
    expect(record.d.log.filter((entry: { partialReview?: unknown }) => entry.partialReview)).toEqual([
      expect.objectContaining({ id: decisions[0].id, text: returnText, partialReview: { outputId: current.d.log.find((entry: { text: string }) => entry.text === firstText).id, outcome: 'RETURNED' } }),
    ]);
    await expect(returned).toHaveCount(0);
    await expect(page.getByText('أُعيد هذا الإصدار', { exact: true })).toBeVisible();
  });

  await as(worker, 390, async page => {
    await page.goto(url);
    await expect(page.getByText(returnText, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'إرجاع التسليم الجزئي', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'إرسال إصدار جديد' }).click();
    const revision = page.getByRole('dialog', { name: 'إرسال إصدار جديد' });
    await expect(revision).toHaveJSProperty('dir', 'rtl');
    await revision.getByLabel('الإفادة والمخرجات المتاحة').fill(secondText);
    await page.screenshot({ path: testInfo.outputPath('partial-revision-390.png') });
    await revision.getByRole('button', { name: 'تسجيل التسليم الجزئي' }).click();
    await expect(page.getByTestId('card-step-coverage').getByRole('status').filter({ hasText: 'سُجّل الإصدار الجديد' })).toBeVisible();
  });

  await as(manager, 1440, async page => {
    await page.goto(url);
    await expect(page.getByText('تسليم جزئي · إصدار 2', { exact: true })).toBeVisible();
    await expect(page.getByText(firstText, { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'عرض الإصدار السابق' })).toBeVisible();
    await page.getByRole('button', { name: 'تسجيل المراجعة', exact: true }).click();
    await expect(page.getByText('تمت مراجعة هذا الإصدار', { exact: true })).toBeVisible();
    const data = await (await page.request.get('/api/v1/data')).json();
    const saved = data.collections.productionCards.find((record: { id: string }) => record.id === id).d;
    expect(saved.steps[0].status).toBe('IN_PROGRESS');
    const partials = saved.log.filter((entry: { delivery?: string }) => entry.delivery === 'PARTIAL');
    expect(partials.map((entry: { text: string }) => entry.text)).toEqual([firstText, secondText]);
    expect(partials[1].partial).toMatchObject({ rootOutputId: partials[0].id, reviseOutputId: partials[0].id, revision: 2 });
    expect(saved.log.filter((entry: { partialReview?: unknown }) => entry.partialReview)).toHaveLength(2);
    expect(productionSummary([saved], [], { from: 0, to: Date.now() + 1000 })).toMatchObject({
      total: 0, byStation: [],
    });
  });
  const readCard = async (page: Page) => {
    const response = await page.request.get('/api/v1/data');
    expect(response.ok()).toBe(true);
    return (await response.json()).collections.productionCards.find((record: { id: string }) => record.id === id).d;
  };
  const personalAchievements = async (page: Page) => {
    const response = await page.request.get('/api/v1/work-log/mine');
    expect(response.ok()).toBe(true);
    return (await response.json()).items.filter((item: { title: string }) => item.title === 'إفادة المراسل');
  };
  let partialHistory: unknown[];
  const partialEntries = (card: Awaited<ReturnType<typeof readCard>>) =>
    card.log.filter((entry: { delivery?: string; partialReview?: unknown }) => entry.delivery === 'PARTIAL' || entry.partialReview);
  await as(worker, 390, async page => {
    await page.goto(url);
    const step = page.getByTestId('card-step-coverage');
    await expect(page.getByText('تمت مراجعة هذا الإصدار', { exact: true })).toBeVisible();
    expect(await personalAchievements(page)).toHaveLength(0);
    partialHistory = partialEntries(await readCard(page));
    expect(partialHistory).toHaveLength(4);
    await step.getByRole('button', { name: 'إرسال للمراجعة', exact: true }).click();
    await step.getByLabel('ملاحظة التسليم: ما اكتمل وما ينقص؟', { exact: true }).fill(finalText);
    await step.getByRole('button', { name: 'إرسال المخرجات للمراجعة', exact: true }).click();
    await expect(step.getByText('أُرسلت المخرجات للمراجعة', { exact: true })).toBeVisible();
    await expect(step.getByRole('button', { name: 'قبول المخرجات', exact: true })).toHaveCount(0);
    const saved = await readCard(page);
    expect(saved.steps[0].status).toBe('IN_REVIEW');
    expect(partialEntries(saved)).toEqual(partialHistory);
    expect(await personalAchievements(page)).toHaveLength(0);
  });

  await as(manager, 390, async page => {
    await page.goto(url);
    const step = page.getByTestId('card-step-coverage');
    await expect(page.getByText('تسليم نهائي', { exact: true })).toBeVisible();
    await step.getByRole('button', { name: 'قبول المخرجات', exact: true }).click();
    await expect(step.getByText('قُبلت مخرجات الخطوة', { exact: true })).toBeVisible();
    const saved = await readCard(page);
    expect(saved.steps[0]).toMatchObject({ status: 'DONE', doneById: 'usr-2' });
    expect(partialEntries(saved)).toEqual(partialHistory);
    expect(await personalAchievements(page)).toHaveLength(0);
  });

  await as(worker, 390, async page => {
    await page.goto(url);
    await expect(page.getByText(firstText, { exact: true })).toBeVisible();
    await expect(page.getByText(secondText, { exact: true })).toBeVisible();
    await expect(page.getByText('تسليم نهائي', { exact: true })).toBeVisible();
    expect(await personalAchievements(page)).toEqual([
      expect.objectContaining({ kind: 'productionCard', status: 'approved' }),
    ]);
  });
});

import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

test('a manager returns an immutable partial and its uploader files a linked revision', async ({ browser }, testInfo) => {
  test.setTimeout(100_000);
  const id = 'browser-partial-output-review';
  const url = `/cards/${id}`;
  const title = 'تقرير قيد المراجعة الجزئية';
  const firstText = 'الإفادة الأولى غير مكتملة';
  const secondText = 'الإفادة الثانية وفيها مقابلة الضيف';
  const returnText = 'أعد تسجيل مقابلة الضيف';
  const as = async (email: string, width: number, body: (page: Page) => Promise<void>) => {
    const { page, errors } = await signIn(browser, email, { viewport: { width, height: width === 390 ? 844 : 900 } });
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
      steps: [{ id: 'coverage', title: 'إفادة المراسل', type: 'edit', status: 'IN_PROGRESS', complexity: 1, assigneeId: 'usr-3' }],
    };
    const stored = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: {
      ops: [{ c: 'productionCards', id, op: 'upsert', d: card }],
    } });
    expect((await stored.json()).results[0]).toMatchObject({ ok: true });
  });

  await as(worker, 1440, async page => {
    await page.goto(url);
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    const step = page.getByTestId('card-step-coverage');
    await step.getByRole('button', { name: 'تسليم إفادة أولية', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'تسليم إفادة أولية' });
    await dialog.getByLabel('الإفادة والمخرجات المتاحة').fill(firstText);
    await dialog.getByRole('button', { name: 'تسجيل التسليم الجزئي' }).click();
    await expect(step.getByRole('status').filter({ hasText: 'سُجّل التسليم الجزئي' })).toBeVisible();
  });

  await as(manager, 390, async page => {
    await page.goto(url);
    await expect(page.getByText(firstText, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'تسليم إفادة أولية', exact: true })).toHaveCount(0);
    const openReturn = page.getByRole('button', { name: 'إرجاع التسليم الجزئي', exact: true });
    await openReturn.click();
    const returned = page.getByRole('dialog', { name: 'إرجاع التسليم الجزئي' });
    const reason = returned.getByLabel('سبب الإرجاع', { exact: true });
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
    await reason.fill(returnText);
    await confirm.click();
    await expect(page.getByText('أُعيد هذا الإصدار', { exact: true })).toBeVisible();
  });

  await as(worker, 1440, async page => {
    await page.goto(url);
    await expect(page.getByText(returnText, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'إرجاع التسليم الجزئي', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'إرسال إصدار جديد' }).click();
    const revision = page.getByRole('dialog', { name: 'إرسال إصدار جديد' });
    await expect(revision).toHaveJSProperty('dir', 'rtl');
    await revision.getByLabel('الإفادة والمخرجات المتاحة').fill(secondText);
    await page.screenshot({ path: testInfo.outputPath('partial-revision-1440.png') });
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
  });
});

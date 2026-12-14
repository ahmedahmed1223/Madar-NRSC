import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('lost server receipt retries the same field report and sends one alert per eligible desk account', async ({ browser }) => {
  test.setTimeout(75_000);
  const reporter = await signIn(browser, 'reporter@akhbar.tv', { serviceWorkers: 'block' });
  const { page } = reporter;
  const title = 'عاجل تجريبي عند فقد إقرار الخادم ' + Date.now();
  const line = 'نسخة واحدة تذهب إلى الديسك رغم انقطاع الرد.';
  const attempts: string[] = [];
  let release!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  let saved = false;
  try {
    await page.goto('/news/new?breaking=1');
    const quick = page.getByRole('form', { name: 'خبر عاجل', exact: true });
    await quick.getByLabel('العنوان', { exact: true }).fill(title);
    await quick.getByLabel('سطر واحد', { exact: true }).fill(line);
    await page.route('**/api/v1/data/sync', async route => {
      const { ops } = route.request().postDataJSON();
      const index = ops.findIndex((op: any) => op.c === 'news' && op.d?.title === title);
      if (index < 0) return route.continue();
      attempts.push(ops[index].id);
      if (attempts.length === 1) {
        // Commit on the isolated server, then drop just the response to the reporter.
        const committed = await route.fetch();
        const result = (await committed.json()).results[index];
        saved = committed.ok() && result.ok && result.row?.id === ops[index].id;
        return route.abort('connectionreset');
      }
      await paused;
      await route.continue();
    });
    const submit = quick.locator('button[type=submit]');
    await submit.click();
    await expect.poll(() => saved).toBe(true);
    await expect(quick.getByRole('status').filter({ hasText: /انتظار الاتصال|بانتظار تأكيد|بانتظار الاتصال/ })).toBeVisible();
    await expect(quick.getByLabel('سطر واحد', { exact: true })).toHaveValue(line);
    await expect(page.getByText('حُفظ الخبر', { exact: true })).toHaveCount(0);
    await expect(submit).toBeDisabled();
    // Simulate another manual submit (including an implicit form submit) before the retry's response.
    await quick.evaluate((form: HTMLFormElement) => form.requestSubmit());
    await expect.poll(() => attempts.length, { timeout: 20000 }).toBeGreaterThan(1);
    release();
    const retry = quick.getByRole('button', { name: 'إرسال العاجل للمراجعة', exact: true });
    await expect.poll(async () => !(await quick.isVisible()) || await retry.isVisible(), { timeout: 15000 }).toBe(true);
    // On the old client an ambiguous retry conflict re-enabled this button. Exercise that
    // actual manual retry rather than relying on a disabled control during the first request.
    if (await retry.isVisible() && await retry.isEnabled()) {
      await retry.click();
    }
    await expect(quick).toHaveCount(0, { timeout: 15000 });
    await expect(page.getByText('أُرسل تنبيه للديسك. بانتظار تأكيد الاستلام.', { exact: true })).toBeVisible();
    expect.soft([...new Set(attempts)]).toEqual([attempts[0]]);
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const rows = collections.news.filter((row: any) => row.d.title === title);
    expect.soft(rows).toHaveLength(1);
    expect(rows.find((row: any) => row.id === attempts[0])).toMatchObject({
      d: { summary: line, status: 'UNDER_REVIEW', deskAlertCount: 3 },
    });
    // Notification reads are account-scoped. Check the actual inboxes rather than the sender's count alone.
    for (const email of ['admin@akhbar.tv', 'editor@akhbar.tv', 'director@akhbar.tv']) {
      const recipient = await signIn(browser, email, { serviceWorkers: 'block' });
      try {
        const data = await (await recipient.page.request.get('/api/v1/data')).json();
        const alerts = data.collections.notifications.filter((row: any) =>
          row.d.category === 'news' && row.d.message === title && row.d.title.startsWith('عاجل من الميدان'));
        expect.soft(alerts.map((row: any) => row.d.linkUrl), email).toEqual(['/news/' + attempts[0]]);
      } finally { await recipient.close(); }
    }
    expect(reporter.errors).toEqual([]);
  } finally {
    release();
    await reporter.close();
  }
});

import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('offline breaking report survives a lost receipt with one desk alert each and a newer local draft', async ({ browser }, info) => {
  test.setTimeout(90_000);
  const reporter = await signIn(browser, 'reporter@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  const { page } = reporter;
  const title = 'تدريب على استعادة العاجل ' + Date.now();
  const original = 'هذا السطر أُرسل للمراجعة.';
  const edited = original + ' وهذا تصحيح محلي لم يُرسل.';
  const attempts: string[] = [];
  const readers: (typeof reporter)[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let committed = false;
  const snapshot = async () => {
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const news = collections.news.filter((row: any) => row.d.title === title);
    expect(news).toHaveLength(1);
    expect(news[0]).toMatchObject({
      id: attempts[0], d: { summary: original, status: 'UNDER_REVIEW', deskAlertCount: 3 },
    });
    return Promise.all(readers.map(async reader => {
      const data = await (await reader.page.request.get('/api/v1/data')).json();
      const alerts = data.collections.notifications.filter((row: any) =>
        row.d.category === 'news' && row.d.message === title && row.d.title.startsWith('عاجل من الميدان'));
      expect(alerts).toHaveLength(1);
      expect(alerts[0].d.linkUrl).toBe('/news/' + attempts[0]);
      expect(alerts[0].id).toBeTruthy();
      return alerts[0].id;
    }));
  };
  try {
    await page.getByRole('button', { name: 'إنشاء جديد', exact: true }).click();
    await page.getByRole('group', { name: 'خيارات الإنشاء' }).getByRole('button', { name: 'خبر عاجل', exact: true }).click();
    const form = page.getByRole('form', { name: 'خبر عاجل', exact: true });
    const line = form.getByLabel('سطر واحد', { exact: true });
    const submit = form.locator('button[type=submit]');
    await form.getByLabel('العنوان', { exact: true }).fill(title);
    await line.fill(original);
    await page.context().setOffline(true);
    await submit.click();
    await expect(form.getByRole('button', { name: 'بانتظار التأكيد' })).toBeDisabled();
    await line.fill(edited);
    await form.screenshot({ path: info.outputPath('offline-draft.png'), animations: 'disabled' });
    await page.route('**/api/v1/data/sync', async route => {
      const { ops } = route.request().postDataJSON();
      const index = ops.findIndex((op: any) => op.c === 'news' && op.d?.title === title);
      if (index < 0) return route.continue();
      attempts.push(ops[index].id);
      if (attempts.length === 1) {
        const response = await route.fetch();
        const result = (await response.json()).results[index];
        committed = response.ok() && result.ok && result.row.id === attempts[0];
        return route.abort('connectionreset');
      }
      await gate;
      return route.continue();
    });
    await page.context().setOffline(false);
    await expect.poll(() => committed, { timeout: 20_000 }).toBe(true);
    await expect(submit).toBeDisabled();
    await expect(line).toHaveValue(edited);
    await expect(page.getByText('حُفظ الخبر', { exact: true })).toHaveCount(0);
    for (const role of ['admin', 'editor', 'director']) {
      readers.push(await signIn(browser, role + '@akhbar.tv', { serviceWorkers: 'block' }));
    }
    // Compare persisted notification IDs before permitting any replay to reach the server.
    const before = await snapshot();
    await expect.poll(() => attempts.length, { timeout: 20_000 }).toBeGreaterThan(1);
    await expect(form.getByRole('status').filter({ hasText: /انتظار الاتصال|بانتظار تأكيد|بانتظار الاتصال/ })).toBeVisible();
    await form.screenshot({ path: info.outputPath('awaiting-receipt.png'), animations: 'disabled' });
    release();
    const retained = form.getByRole('status').filter({ hasText: 'بقيت تعديلاتك الأحدث' });
    await expect(retained).toBeVisible({ timeout: 20_000 });
    await expect(line).toHaveValue(edited);
    expect(await snapshot()).toEqual(before);
    // A reload may trigger the expected unsaved-changes guard. Keep every other dialog as a failure.
    page.removeAllListeners('dialog');
    page.on('dialog', dialog => {
      if (dialog.type() !== 'beforeunload') reporter.errors.push('Unexpected dialog ' + dialog.type());
      void dialog.accept();
    });
    await page.reload();
    await expect(line).toHaveValue(edited);
    await expect(retained).toBeVisible();
    await form.screenshot({ path: info.outputPath('retained-after-reload.png'), animations: 'disabled' });
    const launcher = page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ });
    await expect(launcher).toBeVisible();
    const assistant = (await launcher.boundingBox())!;
    await expect(page.locator('.workspace-topbar #workspace-ai-entry .aiw-launcher')).toBeVisible();
    for (const action of await form.locator('.field-breaking-actions button').all()) {
      const rect = (await action.boundingBox())!;
      expect(rect.y).toBeGreaterThanOrEqual(assistant.y + assistant.height);
      await action.click({ trial: true });
    }
    expect(await snapshot()).toEqual(before);
    expect([...new Set(attempts)]).toEqual([attempts[0]]);
    expect([reporter, ...readers].flatMap(reader => reader.errors)).toEqual([]);
  } finally {
    release();
    await page.context().setOffline(false);
    await Promise.all([reporter, ...readers].map(reader => reader.page.context().close()));
  }
});

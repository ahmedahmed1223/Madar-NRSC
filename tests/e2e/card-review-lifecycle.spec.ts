import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('a programme writer resubmits work returned by the reviewer with a new deadline', async ({ browser }) => {
  const editor = await signIn(browser, 'editor@akhbar.tv', { timezoneId: 'America/New_York' });
  const writer = await signIn(browser, 'journalist@akhbar.tv', { timezoneId: 'Asia/Tokyo' });
  const id = 'browser-programme-review';
  const url = '/cards/' + id;
  const card = {
    id, kind: 'PROGRAM', title: 'مراجعة محاور الحلقة', ownerId: 'usr-2', status: 'OPEN', priority: 'NORMAL',
    steps: [
      { id: 'copy', type: 'edit', status: 'IN_PROGRESS', complexity: 1, assigneeId: 'usr-3', reviewerId: 'usr-2' },
      { id: 'translation', type: 'translate', status: 'TODO', complexity: 1, optional: true },
    ],
  };
  try {
    const saved = await editor.page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'productionCards', op: 'upsert', d: card, id }] },
    });
    expect((await saved.json()).results[0]).toMatchObject({ ok: true });
    const submit = async (note: string) => {
      await writer.page.goto(url);
      await writer.page.getByRole('button', { name: 'إرسال للمراجعة', exact: true }).click();
      await writer.page.getByLabel('ملاحظة التسليم: ما اكتمل وما ينقص؟', { exact: true }).fill(note);
      await writer.page.getByRole('button', { name: 'إرسال المخرجات للمراجعة' }).click();
      await expect(writer.page.getByLabel('ملاحظة التسليم: ما اكتمل وما ينقص؟', { exact: true })).toHaveCount(0);
      await expect(writer.page.getByText(note, { exact: true })).toBeVisible();
    };
    await submit('محاور المقابلة الأولى');
    await editor.page.goto(url);
    await expect(editor.page.getByRole('button', { name: 'إغلاق بعد البث' })).toBeDisabled();
    await editor.page.getByRole('button', { name: 'إعادة الخطوة للتعديل' }).click();
    await editor.page.getByLabel('سبب الإعادة', { exact: true }).fill('أضف سؤال المتابعة');
    const due = editor.page.getByLabel('الموعد الجديد', { exact: true });
    await expect(due).toHaveAccessibleDescription(/بتوقيت المحطة.*Asia\/Riyadh/);
    await due.fill('2031-01-01T01:42');
    await editor.page.getByRole('button', { name: 'تأكيد الإعادة' }).click();
    await expect(editor.page.getByText('أُعيدت الخطوة للتعديل بالموعد الجديد', { exact: true })).toBeVisible();
    const stamp = '2030-12-31T22:42:00.000Z';
    const stored = (await (await editor.page.request.get('/api/v1/data')).json()).collections.productionCards.find(row => row.id === id).d;
    expect(stored.steps[0].dueAt).toBe(stamp);
    expect(stored.log.some(entry => entry.text.endsWith(' · الموعد الجديد ' + stamp))).toBe(true);
    const editorEntry = editor.page.locator('li[id^="card-output-"]').filter({ hasText: 'الموعد الجديد' });
    await expect(editorEntry.locator('time')).toHaveAttribute('datetime', stamp);
    await expect(editorEntry).toContainText('01:42 بتوقيت المحطة');
    await expect(editorEntry).not.toContainText(stamp);
    await submit('أضفت سؤال المتابعة إلى المحاور');
    await expect(writer.page.getByTestId('card-step-copy').locator('time').first()).toContainText('01:42 بتوقيت المحطة');
    await expect(writer.page.locator('li[id^="card-output-"] time')).toContainText('01:42 بتوقيت المحطة');
    await editor.page.goto(url);
    await expect(editor.page.getByText('محاور المقابلة الأولى', { exact: true })).toBeVisible();
    await expect(editor.page.getByText('أضفت سؤال المتابعة إلى المحاور', { exact: true })).toBeVisible();
    await editor.page.getByRole('button', { name: 'قبول المخرجات' }).click();
    await expect(editor.page.getByRole('button', { name: 'إغلاق بعد البث' })).toBeEnabled();
    expect([...editor.errors, ...writer.errors]).toEqual([]);
  } finally {
    await Promise.all([editor.close(), writer.close()]);
  }
});

test('completed assignment steps and script approval remain distinct', async ({ browser }) => {
  const editor = await signIn(browser, 'editor@akhbar.tv');
  const id = 'browser-card-script-approval';
  const card = {
    id, kind: 'REPORT', title: 'مراجعة نص التقرير', ownerId: 'usr-2', status: 'OPEN', priority: 'NORMAL', script: 'نص للمراجعة',
    steps: [{ id: 'copy', type: 'edit', status: 'DONE', complexity: 1, assigneeId: 'usr-3' }],
  };
  try {
    const { page } = editor;
    const saved = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'productionCards', op: 'upsert', d: card, id }] },
    });
    expect((await saved.json()).results[0]).toMatchObject({ ok: true });
    await page.goto('/cards/' + id);
    await expect(page.getByText('المهام مكتملة', { exact: true })).toBeVisible();
    await expect(page.getByText('النص غير معتمد', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'اعتماد النص', exact: true }).click();
    await expect(page.getByText('النص معتمد', { exact: true })).toBeVisible();
    await expect(page.getByText('النص غير معتمد', { exact: true })).toHaveCount(0);
    await expect(page.getByText('المهام مكتملة', { exact: true })).toBeVisible();
    expect(editor.errors).toEqual([]);
  } finally {
    await editor.close();
  }
});

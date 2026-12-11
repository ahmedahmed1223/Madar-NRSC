import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const episodeId = 'ep-101';
const scriptPath = '/episodes/' + episodeId + '?stage=script';
const fieldName = 'نص مقدمة الحلقة للمذيع';
const saveName = 'حفظ السكريبت';

for (const width of [390, 1440]) {
  test(`W08 episode intro retains the selection and saves inside focused writing at ${width}px`, async ({ browser }) => {
    const { page, errors, close } = await signIn(browser, 'producer@akhbar.tv', {
      viewport: { width, height: 844 }, serviceWorkers: 'block',
    });
    try {
      await page.goto(scriptPath);
      const field = page.getByRole('textbox', { name: fieldName });
      const expand = page.getByRole('button', { name: 'ملء الشاشة للكتابة (مقدمة الحلقة)', exact: true });
      const writer = page.getByRole('dialog', { name: 'مقدمة الحلقة', exact: true });
      const text = Array.from({ length: 38 }, (_, i) => `سطر ${i + 1} من نص المقدمة التجريبي على عرض ${width}`).join('\n');
      const start = text.indexOf('سطر 24');
      const end = start + 'سطر 24'.length;
      const selection = () => field.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]);

      await expect(field).toBeEditable();
      await field.fill(text);
      await field.evaluate((node: HTMLTextAreaElement, [start, end]) => node.setSelectionRange(start, end), [start, end]);
      await expand.press('Enter');
      await expect(writer.getByRole('textbox', { name: fieldName })).toBeFocused();
      await expect.poll(selection).toEqual([start, end]);
      await expect(writer.getByRole('button', { name: saveName, exact: true })).toBeInViewport();

      await writer.getByText('مساعدة الكتابة', { exact: true }).press('Enter');
      await expect(writer.getByText(/Ctrl\+S/)).toBeVisible();
      await field.focus();
      await field.press('Control+s');
      await expect(writer.getByRole('status', { name: 'حالة حفظ السكريبت' })).toHaveText('تم الحفظ على الخادم');
      await page.keyboard.press('Escape');
      await expect(writer).toHaveCount(0);
      await expect(expand).toBeFocused();
      await expect.poll(selection).toEqual([start, end]);
      await page.reload();
      await expect(field).toHaveValue(text);
      expect(errors).toEqual([]);
    } finally { await close(); }
  });
}

test('W08 focused writing shows a transferred edit lock and disables saving', async ({ browser }) => {
  const producer = await signIn(browser, 'producer@akhbar.tv', { serviceWorkers: 'block' });
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { page } = producer;
    await page.goto(scriptPath);
    const field = page.getByRole('textbox', { name: fieldName });
    const draft = 'مسودة بقيت بعد انتقال قفل الحلقة';
    await expect(field).toBeEditable();
    await field.fill(draft);
    await page.getByRole('button', { name: 'ملء الشاشة للكتابة (مقدمة الحلقة)', exact: true }).click();
    const writer = page.getByRole('dialog', { name: 'مقدمة الحلقة', exact: true });
    await expect(writer).toBeVisible();

    const lockId = 'episodes:' + episodeId;
    const read = async () => (await (await admin.page.request.get('/api/v1/data')).json()).collections;
    const currentLock = async () => (await read()).editLocks.find((row: { id: string }) => row.id === lockId);
    await expect.poll(async () => (await currentLock())?.d.userId).toBeTruthy();
    const lease = await currentLock();
    const handoff = await admin.page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'editLocks', op: 'upsert', id: lockId, baseV: lease.v,
        d: { id: lockId, collection: 'episodes', entityId: episodeId, explicit: true } }] },
    });
    expect((await handoff.json()).results).toMatchObject([{ ok: true }]);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(writer.getByRole('alert')).toContainText('يحرّر هذا السجل الآن');
    await expect(field).not.toBeEditable();
    await expect(writer.getByRole('button', { name: saveName, exact: true })).toHaveCount(0);
    await field.press('Control+s');
    await expect(field).toHaveValue(draft);
    const episode = (await read()).episodes.find((row: { id: string }) => row.id === episodeId);
    expect(episode.d.introScript).not.toBe(draft);
    expect(producer.errors).toEqual([]);
  } finally {
    await producer.page.context().close();
    await admin.page.context().close();
  }
});

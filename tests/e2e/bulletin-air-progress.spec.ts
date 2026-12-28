import { expect, test, type Page } from '@playwright/test';
import type { EntityRow } from '../../src/shared/collections';
import { signIn, stationDay } from './helpers';

test('editor follows a separate director, edits ahead for review and retains a draft taken during editing', async ({ browser }, testInfo) => {
  const director = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const writer = await signIn(browser, 'journalist@akhbar.tv', { serviceWorkers: 'block' });
  const page = writer.page;
  const control = director.page;
  const id = 'follow-' + Date.now();
  const titles = ['الافتتاحية', 'حصاد الرياضة', 'توقعات الطقس'];
  const read = async () => (await (await control.request.get('/api/v1/data')).json()).collections;
  const sync = async (ops: object[]): Promise<EntityRow[]> => {
    const response = await control.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops } });
    expect(response.ok()).toBe(true);
    const { results } = await response.json();
    for (const result of results) expect(result).toMatchObject({ ok: true });
    return results.map((result: { row: EntityRow }) => result.row);
  };
  const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true });
  const rows = async (): Promise<EntityRow[]> => (await read()).bulletinStories.filter((row: EntityRow) => row.d.bulletinId === id);
  const state = async (): Promise<EntityRow | undefined> => (await read()).onAir.find((row: EntityRow) => row.id === id);
  try {
    const sample = (await read()).bulletins[0].d;
    const [, ...drafts] = await sync([
      { c: 'bulletins', id, op: 'upsert', d: { ...sample, id, title: 'نشرة متابعة التحرير', date: await stationDay(control),
        status: 'PLANNING', approvalSteps: [], anchors: ['سلمى'] } },
      ...titles.map((slug, rank) => ({ c: 'bulletinStories', id: id + '-' + rank, op: 'upsert', d: {
        id: id + '-' + rank, bulletinId: id, slug, rank, type: 'READER', script: 'نص القراءة المعتمد في النشرة المسائية.', status: 'READY',
      } })),
    ]);
    await sync(drafts.map(row => ({ c: row.c, id: row.id, baseV: row.v, op: 'upsert', d: { ...row.d, status: 'APPROVED' } })));
    await page.goto('/bulletins/' + id);
    await expect(button(page, 'فتح ' + titles[0])).toBeVisible();
    await control.goto('/on-air');
    await control.getByLabel('الحلقة أو النشرة', { exact: true }).selectOption(id);
    await button(control, 'بدء البث').click();
    await button(control, 'تأكيد بدء البث').click();
    const strip = page.getByRole('status', { name: 'متابعة بث النشرة' });
    await expect(strip).toContainText(titles[0]);
    await expect(strip).toContainText(titles[1]);
    const session = (await state())!.d.startedAt;
    const writes: { id: string; upcomingAirStartedAt?: string }[] = [];
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().endsWith('/api/v1/data/sync')) {
        writes.push(...request.postDataJSON().ops.filter((op: { c: string }) => op.c === 'bulletinStories' || op.c === 'onAir'));
      }
    });
    const table = page.getByRole('table', { name: 'رانداون النشرة', exact: true });
    const edit = (title: string) => table.getByRole('button', { name: 'تعديل قبل البث · ' + title });
    await expect(edit(titles[0])).toHaveCount(0);
    await strip.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('rundown-live.png') });
    await edit(titles[2]).click();
    const editor = page.getByTestId('story-editor');
    const script = editor.locator('#story-script');
    const save = editor.getByRole('button', { name: 'حفظ', exact: true });
    const updated = 'تعديل المحرّر قبل تقديم الفقرة ويحتاج إلى اعتماد.';
    await script.fill(updated);
    await save.click();
    await expect(editor).toBeHidden();
    expect(writes).toMatchObject([{ id: id + '-2', upcomingAirStartedAt: session }]);
    expect((await rows()).find(row => row.id === id + '-2')?.d).toMatchObject({ status: 'READY', script: updated });
    await button(page, 'تعديل التالية · ' + titles[1]).click();
    const draft = 'مسودة لا يجوز إرسالها بعد وصول دور القصة.';
    await script.fill(draft);
    await expect(save).toBeEnabled();
    try {
      await page.context().setOffline(true);
      await expect(save).toBeDisabled();
      await expect(editor.getByRole('alert')).toContainText('الاتصال منقطع');
      await expect(script).toHaveValue(draft);
    } finally {
      await page.context().setOffline(false);
    }
    await expect(save).toBeEnabled();
    await button(control, 'الفقرة التالية').click();
    await expect(save).toBeDisabled();
    await expect(editor.getByRole('alert')).toContainText('لم تعد القصة');
    await expect(script).toHaveValue(draft);
    await script.press('Control+s');
    await page.screenshot({ path: testInfo.outputPath('editor-after-take.png') });
    await editor.getByRole('button', { name: 'إغلاق', exact: true }).click();
    await expect(strip).toContainText(titles[1]);
    await expect(strip).toContainText(titles[2]);
    await expect(strip).toContainText('بانتظار الاعتماد');
    await expect(edit(titles[1])).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(strip).toBeVisible();
    await strip.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('mobile-after-take.png') });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await button(control, 'إنهاء البث').click();
    await control.getByRole('alertdialog').getByRole('button', { name: 'تأكيد', exact: true }).click();
    await expect(page.getByText(/انتهى البث · عدد الفقرات/)).toBeVisible();
    await expect(edit(titles[2])).toHaveCount(0);
    expect((await rows()).find(row => row.id === id + '-1')?.d.script).toBe(drafts[1].d.script);
    expect(writes).toHaveLength(1);
    expect([...director.errors, ...writer.errors]).toEqual([]);
  } finally {
    const air = await state();
    if (air?.d.status === 'LIVE') await sync([{ c: 'onAir', id, baseV: air.v, op: 'upsert', d: { ...air.d, status: 'ENDED' } }]);
    await Promise.all([writer.close(), director.close()]);
  }
});

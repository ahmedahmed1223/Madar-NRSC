import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('inserts a new episode segment before the selected segment and keeps air state unchanged', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const id = 'ep-101';
    const read = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
    const before = await read();
    const seed = before.episodes.find((row: { id: string }) => row.id === id);
    const rundown = ['افتتاح الحلقة', 'ختام الحلقة'].map((title, index) => ({
      ...seed.d.rundown[0], id: 'episode-insertion-' + index, title, orderIndex: index + 1,
    }));
    const response = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'episodes', op: 'upsert', id, baseV: seed.v, d: { ...seed.d, status: 'PLANNING', rundown } }] },
    });
    expect((await response.json()).results).toMatchObject([{ ok: true }]);
    await page.goto('/episodes/' + id + '?stage=rundown');
    await page.getByRole('button', { name: 'إدراج فقرة قبل: ختام الحلقة', exact: true }).click();
    await page.locator('#segment-title-input').fill('فقرة بين الصفّين');
    await page.getByRole('button', { name: 'إضافة إلى الرانداون', exact: true }).click();
    await expect(page.getByRole('button', { name: 'إدراج فقرة قبل: فقرة بين الصفّين', exact: true })).toBeVisible();
    await expect.poll(async () => (await read()).episodes.find((row: { id: string }) => row.id === id).d.rundown
      .map((row: { title: string }) => row.title)).toEqual(['افتتاح الحلقة', 'فقرة بين الصفّين', 'ختام الحلقة']);
    expect((await read()).onAir).toEqual(before.onAir);
  } finally { await close(); }
});


test('story status can be changed straight from the bulletin rundown', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'producer@akhbar.tv');
  await openNav(page, 'النشرات');
  const data = await (await page.request.get('/api/v1/data')).json();
  const bulletin = data.collections.bulletins.find((row: any) => row.d.title.startsWith('نشرة الثامنة'));
  expect(bulletin).toBeTruthy();
  await page.getByLabel('التاريخ', { exact: true }).fill(bulletin.d.date);
  await page.locator('button[aria-label^="فتح نشرة الثامنة"]').first().click();
  const status = page.locator('select[aria-label^="حالة «"]').first();
  await expect(status).toBeVisible();
  const before = await status.inputValue();
  const options = await status.locator('option').evaluateAll((els) => els.map((o) => (o as HTMLOptionElement).value));
  const target = options.find((v) => v !== before)!;
  expect(target).toBeTruthy();
  await status.selectOption(target);
  const confirmation = page.getByRole('status').filter({ hasText: /اعتُمدت|اعتمادك|جاهزة للاعتماد|أُعيدت .* مسودة/ }).first();
  if (target === 'DRAFT') {
    const reason = page.getByLabel('سبب الإعادة للكاتب');
    await expect(reason.or(confirmation).first()).toBeVisible();
    if (await reason.isVisible()) {
      await reason.fill('يرجى التحقق من تاريخ الحدث');
      await page.getByRole('button', { name: 'تأكيد الإعادة' }).click();
    }
  }
  await expect(confirmation).toBeVisible();
  expect(errors).toEqual([]);
  await close();
});


test('rundown keeps stories and keyboard row actions reachable on phone, tablet and desktop', async ({ browser }, testInfo) => {
  const { page, errors, close } = await signIn(browser, 'producer@akhbar.tv');
  try {
    const data = await (await page.request.get('/api/v1/data')).json();
    const bulletin = data.collections.bulletins.find((row: { d: { title: string } }) => row.d.title.startsWith('نشرة الثامنة'));
    await openNav(page, 'النشرات');
    await page.getByLabel('التاريخ', { exact: true }).fill(bulletin.d.date);
    await page.locator('button[aria-label^="فتح نشرة الثامنة"]').first().click();
    await expect(page).toHaveURL(new RegExp('/bulletins/' + bulletin.id + '$'));
    const table = page.getByRole('table', { name: 'رانداون النشرة' });
    const actions = table.getByRole('button', { name: /^إجراءات القصة:/ }).first();
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 1000]]) {
      await page.setViewportSize({ width, height });
      await expect(actions).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const row = table.locator('tbody tr').nth(width === 1440 ? 2 : 0);
      await page.screenshot({ path: testInfo.outputPath('rundown-' + width + '.png') });
      await expect(row, String(width)).toBeInViewport({ ratio: 1 });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const tools = page.getByRole('button', { name: /أدوات النشرة والبحث/ });
    await tools.click();
    await expect(page.getByRole('searchbox', { name: 'بحث في قصص النشرة' })).toBeVisible();
    const timing = page.getByRole('checkbox', { name: /إظهار أعمدة القراءة/ });
    await timing.check();
    await expect(table.getByRole('columnheader', { name: 'قراءة', exact: true })).toBeVisible();
    const storyKind = page.getByRole('combobox', { name: 'نوع القصة', exact: true });
    await storyKind.selectOption('HEADLINES');
    await expect(table.locator('tbody tr')).toHaveCount(1);
    await storyKind.selectOption('ALL');
    await expect(table.locator('tbody tr').nth(1)).toBeVisible();
    await timing.uncheck();
    await tools.click();
    await actions.focus();
    await page.keyboard.press('Enter');
    const panel = page.getByRole('dialog', { name: /^إجراءات القصة:/ });
    await expect(panel.getByRole('button', { name: 'تأخير القصة' })).toBeEnabled();
    await expect(panel.getByRole('button', { name: /تعويم خارج التوقيت|إرجاع إلى التوقيت/ })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'استبعاد من النشرة' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(actions).toBeFocused();
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('inserts a draft before the selected editorial story and keeps its neighbors in order', async ({ browser }, info) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const read = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
    const seed = (await read()).bulletins[0].d;
    const id = 'bul-insert-before';
    const titles = ['افتتاح النشرة', 'ختام النشرة'];
    const ops = [
      { c: 'bulletins', op: 'upsert', id, d: { ...seed, id, title: 'نشرة ترتيب الاختبار', status: 'PLANNING' } },
      ...titles.map((slug, index) => ({ c: 'bulletinStories', op: 'upsert', id: 'bst-placement-' + index,
        d: { bulletinId: id, rank: (index + 1) * 1000, slug, script: 'نص جاهز للتحرير', status: 'DRAFT', type: 'READER' } })),
    ];
    const response = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops } });
    expect((await response.json()).results.map((row: { ok: boolean }) => row.ok)).toEqual([true, true, true]);
    await page.goto('/bulletins/' + id);
    await page.getByRole('button', { name: 'إجراءات القصة: ختام النشرة', exact: true }).click();
    await page.getByRole('dialog', { name: 'إجراءات القصة: ختام النشرة' }).getByRole('button', { name: 'إدراج قصة قبلها' }).click();
    const form = page.getByTestId('story-editor');
    await form.locator('#story-slug').fill('قصة بين صفّين');
    await form.locator('#story-script').fill('هذا النص يختبر حفظ قصة في موضع محدد داخل النشرة.');
    await form.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(form).toHaveCount(0);
    const list = (await read()).bulletinStories.filter((row: { d: { bulletinId: string } }) => row.d.bulletinId === id)
      .map((row: { d: { rank: number; slug: string; status: string } }) => row.d)
      .sort((a: { rank: number }, b: { rank: number }) => a.rank - b.rank);
    expect(list.map((row: { slug: string }) => row.slug)).toEqual(['افتتاح النشرة', 'قصة بين صفّين', 'ختام النشرة']);
    expect(list[1].status).toBe('DRAFT');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: 'إدراج قصة قبل: قصة بين صفّين', exact: true }).focus();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: info.outputPath('madar-bulletin-desktop.png') });
  } finally { await close(); }
});

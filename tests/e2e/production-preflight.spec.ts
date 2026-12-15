import { expect, test } from '@playwright/test';
import type { EntityRow } from '../../src/shared/collections';
import { openNav, signIn, stationDay } from './helpers';

test('air preflight reports the rundown timing gap without blocking an approved bulletin', async ({ browser }, info) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    const read = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
    const before = await read();
    const date = await stationDay(page);
    const cases = [
      { seconds: 77, duration: '01:17', delta: 'ناقص 43 ث' },
      { seconds: 131, duration: '02:11', delta: 'زائد 11 ث' },
      { seconds: 110, duration: '01:50', delta: 'في الوقت' },
      { seconds: 120, duration: '02:00', delta: 'في الوقت' },
    ].map(row => ({ ...row, id: 'preflight-time-' + row.seconds }));
    const ops = cases.flatMap(({ seconds, id }) => [
      { c: 'bulletins', op: 'upsert', id, d: { ...before.bulletins[0].d, id, title: 'نشرة التوقيت ' + seconds,
        date, plannedSeconds: 120, status: 'PLANNING', approvalSteps: [] } },
      ...[false, true].map(floated => {
        const storyId = id + (floated ? '-floated' : '-active');
        return { c: 'bulletinStories', op: 'upsert', id: storyId,
          d: { id: storyId, bulletinId: id, rank: floated ? 2 : 1, type: 'BREAK', slug: 'فاصل تجريبي', script: '', manualSeconds: seconds, floated, status: 'READY' } };
      }),
    ]);
    const response = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops } });
    expect((await response.json()).results).toEqual(ops.map(() => expect.objectContaining({ ok: true })));
    const active = (await read()).bulletinStories.filter((row: EntityRow) => cases.some(item => row.id === item.id + '-active'));
    const approved = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: {
      ops: active.map(({ id, d, v }: EntityRow) => ({ c: 'bulletinStories', op: 'upsert', id, baseV: v, d: { ...d, status: 'APPROVED' } })),
    } });
    expect((await approved.json()).results).toMatchObject(cases.map(() => ({ ok: true, row: { d: { status: 'APPROVED' } } })));
    for (const style of ['modern', 'classic']) {
      await page.evaluate(value => localStorage.setItem('nrcs-ui-style', value), style);
      await page.goto('/');
      await openNav(page, 'وضع الهواء');
      const panel = page.getByRole('region', { name: 'جاهزية النشرة' });
      for (const { id, seconds, duration, delta } of cases) {
        await page.getByLabel('الحلقة أو النشرة', { exact: true }).selectOption(id);
        await expect(panel).toContainText('مدة القصص ' + duration + ' من 02:00');
        await expect(panel).toContainText(delta);
        await expect(panel.getByText(/تنبيه التوقيت/)).toHaveCount(delta === 'في الوقت' ? 0 : 1);
        await expect(page.getByRole('button', { name: 'بدء البث', exact: true })).toBeEnabled();
        if (seconds === 77) await page.screenshot({ path: info.outputPath('preflight-' + style + '.png') });
      }
    }
    expect((await read()).onAir).toEqual(before.onAir);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('a director reaches the first bulletin blocker on mobile and from air preflight', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 375, height: 812 } });
  try {
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const baseBulletin = collections.bulletins[0].d;
    const baseStory = collections.bulletinStories[0].d;
    const bulletinId = `bulletin-mobile-preflight-${Date.now()}`;
    const storyId = `${bulletinId}-story`;
    const response = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' }, data: { ops: [
        { c: 'bulletins', op: 'upsert', id: bulletinId, d: { ...baseBulletin, id: bulletinId, title: 'نشرة اختبار جاهزية الهاتف', status: 'PLANNING' } },
        { c: 'bulletinStories', op: 'upsert', id: storyId, d: { ...baseStory, id: storyId, bulletinId, slug: 'القصة المتعطلة للاختبار', type: 'READER', storyKindId: undefined, status: 'DRAFT', script: '', killed: false, floated: false } },
      ] },
    });
    expect((await response.json()).results.map((result: { ok: boolean }) => result.ok)).toEqual([true, true]);

    await page.goto(`/bulletins/${bulletinId}`);
    const preflight = page.getByRole('region', { name: 'جاهزية النشرة' });
    const openBlocker = preflight.getByRole('button', { name: 'فتح قصة النشرة: القصة المتعطلة للاختبار' });
    await expect(openBlocker).toBeInViewport();
    await expect(preflight).toContainText('لم يكتمل اعتماد القصة');
    await preflight.getByText('تفاصيل الموانع والتنبيهات', { exact: true }).click();
    await expect(preflight.getByText(/المسؤول/).first()).toBeVisible();
    await preflight.getByText('تفاصيل الموانع والتنبيهات', { exact: true }).click();
    await openBlocker.click();
    await expect(page.locator('#form-page-root .form-page')).toBeVisible();
    await expect(page.locator('#story-script')).toBeFocused();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /أدوات النشرة والبحث/ }).click();
    await page.getByTestId('bulletin-rundown').getByRole('button', { name: 'وضع الهواء', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'فتح وضع الهواء' }).click();
    await expect(page.getByRole('button', { name: 'بدء البث', exact: true })).toBeDisabled();
    await expect(page.getByText('خادم مدار', { exact: true })).toBeVisible();
    await openBlocker.click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'العودة إلى التطبيق' }).click();
    await expect(page).toHaveURL(path => path.pathname === `/bulletins/${bulletinId}`);
    await expect(page.locator('#form-page-root .form-page')).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('the programme directory offers a dense list and keeps the card view available', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'producer@akhbar.tv', { viewport: { width: 768, height: 900 } });
  try {
    await page.goto('/programs');
    const list = page.getByRole('list', { name: 'قائمة البرامج' });
    await expect(list).toBeVisible();
    await expect(list.getByText('الحلقة القادمة', { exact: true }).first()).toBeVisible();
    await expect(list.getByText('المنتج', { exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: 'البطاقات', exact: true }).click();
    await expect(list).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^فتح ملف البرنامج:/ }).first()).toBeVisible();
  } finally { await close(); }
});

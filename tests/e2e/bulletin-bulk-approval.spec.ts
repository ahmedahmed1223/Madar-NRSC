import { expect, test } from '@playwright/test';
import type { BulletinStory } from '../../src/shared/bulletins';
import type { EntityRow } from '../../src/shared/collections';
import { signIn } from './helpers';

test('approves only selected rows, then all ready stories throughout the bulletin', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const bulletinId = 'batch-approval-bulletin';
  const choices = [
    ['selected-a', 'التغطية الأولى', 'READY', false],
    ['selected-b', 'التغطية الثانية', 'READY', false],
    ['other-ready', 'فقرة مختلفة', 'READY', false],
    ['draft', 'مسودة غير مرسلة', 'DRAFT', false],
    ['killed', 'قصة مستبعدة', 'READY', true],
  ] as const;
  try {
    const { collections } = (await (await page.request.get('/api/v1/data')).json());
    const response = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [
        { c: 'bulletins', id: bulletinId, op: 'upsert', d: { ...collections.bulletins[0].d, id: bulletinId, title: 'تجربة اعتماد النشرة',
          status: 'PLANNING', approvalSteps: [{ id: 'editor', kind: 'BULLETIN_EDITOR' }, { id: 'chief', kind: 'CHIEF' }] } },
        ...choices.map(([id, slug, status, killed], index) => ({ c: 'bulletinStories', id, op: 'upsert',
          d: { id, bulletinId, type: 'READER', slug, script: 'يوضح هذا التقرير تفاصيل المادة التي راجعها فريق التحرير اليوم.', rank: index, status, killed } })),
      ] },
    });
    expect((await response.json()).results.every((result: { ok: boolean }) => result.ok)).toBe(true);
    const read = async () => {
      const data = await (await page.request.get('/api/v1/data')).json();
      return new Map<string, BulletinStory>(data.collections.bulletinStories.filter((row: EntityRow) => row.d.bulletinId === bulletinId)
        .map((row: EntityRow) => [row.id, row.d]));
    };

    await page.goto('/bulletins/' + bulletinId);
    await page.getByRole('button', { name: /أدوات النشرة والبحث/ }).click();
    await page.getByRole('searchbox', { name: 'بحث في قصص النشرة' }).fill('التغطية');
    const select = page.getByRole('checkbox', { name: 'تحديد القصص المتاحة الظاهرة' });
    await select.check();
    await expect(page.getByRole('checkbox', { name: 'تحديد التغطية الأولى' })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'تحديد التغطية الثانية' })).toBeChecked();
    const actions = page.getByRole('group', { name: 'اعتماد قصص النشرة' });
    await actions.getByRole('button', { name: 'اعتماد المحدد (2)' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'اعتماد المحدد', exact: true }).click();
    const feedback = page.getByRole('region', { name: 'نتيجة الاعتماد الجماعي' });
    await expect(feedback.getByRole('status')).toContainText('2 بانتظار خطوة تالية');
    const first = page.getByRole('row').filter({ hasText: 'التغطية الأولى' });
    await expect(first).toBeVisible();
    await expect(first).not.toHaveClass(/bg-emerald-50/);
    let stories = await read();
    expect(stories.get('selected-a')?.approvals?.map(approval => approval.stepId)).toEqual(['editor']);
    expect(stories.get('selected-b')?.approvals?.map(approval => approval.stepId)).toEqual(['editor']);
    expect(stories.get('other-ready')?.approvals ?? []).toHaveLength(0);

    const steps = page.getByRole('group', { name: 'القصص حسب خطوة الاعتماد' });
    await steps.getByRole('button', { name: /مدير التحرير.*2/ }).click();
    await expect(steps.getByRole('button', { name: /مدير التحرير.*2/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('table', { name: 'رانداون النشرة' }).getByRole('row')).toHaveCount(3);

    const syncUrl = '**/api/v1/data/sync';
    await page.route(syncUrl, async route => {
      const { ops } = route.request().postDataJSON() as { ops: { c: string; id: string }[] };
      if (!ops.some(op => op.c === 'bulletinStories' && op.id === 'other-ready')) return route.continue();
      const { rev, dbId, collections } = await (await page.request.get('/api/v1/data')).json();
      await route.fulfill({ json: { rev, dbId, results: ops.map(op => ({
        c: op.c, id: op.id, ok: false, code: 'CONFLICT', message: 'تغيّرت نسخة القصة. راجعها قبل الاعتماد.',
        current: collections.bulletinStories.find((row: EntityRow) => row.id === op.id),
      })) } });
    });
    const approveAll = async () => {
      await actions.getByRole('button', { name: /^اعتماد الكل/ }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'اعتماد الكل', exact: true }).click();
    };
    await approveAll();
    await expect(feedback.getByRole('status')).toContainText('2 معتمدة للهواء · 0 بانتظار خطوة تالية · 1 لم يُؤكّد اعتمادها');
    await expect(feedback.getByText('فقرة مختلفة', { exact: true })).toBeVisible();
    await expect(feedback.getByText(/تغيّرت نسخة القصة/)).toBeVisible();
    await expect(first).toHaveClass(/bg-emerald-50/);
    await page.unroute(syncUrl);
    await approveAll();
    await expect(feedback.getByRole('status')).toContainText('0 معتمدة للهواء · 1 بانتظار خطوة تالية · 0 لم يُؤكّد اعتمادها');
    stories = await read();
    expect(stories.get('selected-a')?.status).toBe('APPROVED');
    expect(stories.get('other-ready')?.approvals?.map(approval => approval.stepId)).toEqual(['editor']);
    expect(stories.get('draft')?.status).toBe('DRAFT');
    expect(stories.get('killed')?.approvals ?? []).toHaveLength(0);
  } finally { await close(); }
});

test('reviews 3 visible, 10 timed or 12 ready stories and rechecks a new lock before writing', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const colleague = await signIn(browser, 'editor@akhbar.tv');
  const bulletinId = 'review-scope';
  const lock = 'bulletinStories:scope-9';
  let lockVersion: number | undefined;
  const headers = { 'X-NRCS-Client': 'web' };
  try {
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const stories = Array.from({ length: 13 }, (_, index) => ({
      id: 'scope-' + index, bulletinId, type: 'READER', rank: index, status: 'READY',
      slug: (index < 3 ? 'القدس' : 'الخليل') + ' ' + index, floated: index === 10 || index === 11,
      killed: index === 12, script: 'يوضح هذا التقرير تفاصيل المادة التي راجعها فريق التحرير اليوم.',
    }));
    const seed = await page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'bulletins', id: bulletinId, op: 'upsert', d: { ...collections.bulletins[0].d, id: bulletinId,
        title: 'نطاق الاعتماد', status: 'PLANNING', approvalSteps: [{ id: 'editor', kind: 'BULLETIN_EDITOR' }] } },
      ...stories.map(d => ({ c: 'bulletinStories', id: d.id, op: 'upsert', d })),
    ] } });
    expect((await seed.json()).results.every((result: { ok: boolean }) => result.ok)).toBe(true);
    const approved = async () => (await (await page.request.get('/api/v1/data')).json()).collections.bulletinStories
      .filter((row: EntityRow) => row.d.bulletinId === bulletinId && row.d.status === 'APPROVED').map((row: EntityRow) => row.id).sort();
    await page.goto('/bulletins/' + bulletinId);
    await page.getByRole('button', { name: /أدوات النشرة والبحث/ }).click();
    await page.getByRole('searchbox', { name: 'بحث في قصص النشرة' }).fill('القدس');
    const actions = page.getByRole('group', { name: 'اعتماد قصص النشرة' });
    const dialog = page.getByRole('alertdialog');
    await actions.getByRole('button', { name: 'اعتماد ضمن التوقيت (10)' }).click();
    await expect(dialog).toContainText('مشمولة مخفية بالتصفية (7)');
    await expect(dialog).toContainText('مستبعدة من الاعتماد (3)');
    await expect(dialog).toContainText('خارج التوقيت');
    await page.keyboard.press('Escape');
    await actions.getByRole('button', { name: 'اعتماد الكل (12)' }).click();
    await expect(dialog).toContainText('منها 2 عائمة');
    await expect(dialog).toContainText('مشمولة مخفية بالتصفية (9)');
    await expect(dialog).toContainText('القصة مستبعدة من النشرة');
    for (const { id } of stories) await expect(dialog).toContainText('[' + id + ']');
    const response = await colleague.page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'editLocks', id: lock, op: 'upsert', baseV: 0, d: { id: lock, collection: 'bulletinStories', entityId: 'scope-9' } },
    ] } });
    const held = (await response.json()).results[0];
    expect(held.ok).toBe(true);
    lockVersion = held.row.v;
    await dialog.getByRole('button', { name: 'اعتماد الكل', exact: true }).click();
    const feedback = page.getByRole('region', { name: 'نتيجة الاعتماد الجماعي' });
    await expect(feedback).toContainText('تغيّر نطاق الاعتماد');
    expect(await approved()).toEqual([]);
    await expect(actions.getByRole('button', { name: 'اعتماد الكل (11)' })).toBeVisible();
    await actions.getByRole('button', { name: 'اعتماد الظاهر (3)' }).click();
    await expect(dialog).toContainText('مشمولة مخفية بالتصفية (0)');
    await dialog.getByRole('button', { name: 'اعتماد الظاهر', exact: true }).click();
    await expect(feedback.getByRole('status')).toContainText('3 معتمدة للهواء');
    expect(await approved()).toEqual(['scope-0', 'scope-1', 'scope-2']);
  } finally {
    if (lockVersion) await colleague.page.request.post('/api/v1/data/sync', { headers, data: { ops: [
      { c: 'editLocks', id: lock, op: 'delete', baseV: lockVersion },
    ] } });
    await colleague.close();
    await close();
  }
});

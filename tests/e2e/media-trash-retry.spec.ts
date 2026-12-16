import { expect, test } from '@playwright/test';
import type { SyncOp } from '../../src/shared/collections';
import { signIn } from './helpers';

test('retries just the refused asset out of ten without touching the linked asset', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const { collections: initial } = await (await page.request.get('/api/v1/data')).json();
    const source = initial.episodes.find((episode: { d: { rundown?: unknown[] } }) => episode.d.rundown?.length);
    const assets = Array.from({ length: 10 }, (_, i) => ({
      id: 'retry-media-' + i, title: 'دفعة المراجعة ' + i, mediaType: 'AUDIO', fileName: i + '.mp3',
      url: 'https://example.test/retry-' + i + '.mp3', uploadedById: user.id, ownerId: user.id,
    }));
    source.d.rundown[0].mediaIds = [assets[0].id];
    const response = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: {
      ops: [...assets.map(d => ({ c: 'media', op: 'upsert', id: d.id, d })),
        { c: 'episodes', id: source.id, op: 'upsert', baseV: source.v, d: source.d }],
    } });
    expect((await response.json()).results.map((item: { ok: boolean }) => item.ok)).toEqual(Array(11).fill(true));
    const { dbId, rev, collections } = await (await page.request.get('/api/v1/data')).json();
    const calls: string[] = [];
    await page.route('**/api/v1/data/sync', async route => {
      const { ops } = route.request().postDataJSON() as { ops: SyncOp[] };
      const item = ops.find(o => o.c === 'media');
      if (!item) return route.continue();
      calls.push(item.id);
      if (item.id !== assets[5].id || calls.filter(id => id === item.id).length > 1) return route.continue();
      await route.fulfill({ json: { dbId, rev, results: [{
        c: item.c, id: item.id, ok: false, code: 'FORBIDDEN', message: 'رفض النقل للاختبار',
        current: collections.media.find((u: { id: string }) => u.id === item.id),
      }] } });
    });
    await page.goto('/media');
    await page.getByRole('searchbox', { name: /بحث.*(?:مكتبة|وسائط)/ }).fill('دفعة المراجعة');
    await page.getByRole('button', { name: 'تحديد الملفات' }).click();
    const bar = page.getByRole('group', { name: 'إجراءات الوسائط المحددة' });
    await bar.getByRole('checkbox', { name: 'تحديد المواد المعروضة' }).check();
    await bar.getByRole('button', { name: 'نقل المحدد إلى السلة (9)' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'نقل الوسائط المحددة إلى السلة' });
    await confirm.getByRole('button', { name: 'نقل إلى السلة', exact: true }).click();
    const results = page.getByRole('region', { name: 'نتائج النقل إلى السلة' });
    await expect(results.getByRole('listitem')).toHaveCount(10);
    await expect(results.getByText(/نُقلت إلى السلة/)).toHaveCount(8);
    await expect(results.getByText(/محمية أو مرتبطة/)).toHaveCount(1);
    expect(calls.slice().sort()).toEqual(assets.slice(1).map(a => a.id));
    await results.getByRole('button', { name: 'إعادة محاولة نقل ' + assets[5].title }).click();
    await confirm.getByRole('button', { name: 'نقل إلى السلة', exact: true }).click();
    await expect(results.getByText(/نُقلت إلى السلة/)).toHaveCount(9);
    expect(calls.slice(9)).toEqual([assets[5].id]);
    await expect(page.getByText(assets[0].title, { exact: true })).toBeVisible();
  } finally { await close(); }
});

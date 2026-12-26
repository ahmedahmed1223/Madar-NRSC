import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

// A local 30-second mono PCM source keeps both cut points within the recording.
function silentInterview() {
  const data = Buffer.alloc(44 + 30 * 16000);
  data.write('RIFF'); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(8000, 24); data.writeUInt32LE(16000, 28);
  data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write('data', 36); data.writeUInt32LE(data.length - 44, 40);
  return data;
}

test('archive excerpts stay visible at narrow widths and belong only to the current results', async ({ browser }, testInfo) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 360, height: 844 }, serviceWorkers: 'block' });
  const first = { materialId: 'first', title: 'سوق غزة', state: 'active', mediaKind: 'audio', canPlay: true };
  const next = { ...first, materialId: 'next', title: 'السوق الجديد' };
  const posts: unknown[] = [];
  let releaseSearch!: () => void;
  const slowSearch = new Promise<void>(resolve => { releaseSearch = resolve; });
  let releaseSave!: () => void;
  const slowSave = new Promise<void>(resolve => { releaseSave = resolve; });
  try {
    await page.route('**/api/v1/media-archive/**', async route => {
      const { pathname, searchParams } = new URL(route.request().url());
      if (pathname.endsWith('/capabilities')) return route.fulfill({ json: { enabled: true, play: true, binding: 'a'.repeat(64) } });
      if (pathname.endsWith('/facets')) return route.fulfill({ json: { categories: [], tags: [], types: [] } });
      if (pathname.endsWith('/materials')) {
        if (searchParams.get('q') === 'بطيء') await slowSearch;
        if (searchParams.get('q') === 'ندوة التعليم') return route.fulfill({ json: { items: [], nextCursor: null } });
        if (searchParams.get('cursor')) return route.fulfill({ json: { items: [next], nextCursor: null } });
        return route.fulfill({ json: { items: [first], nextCursor: 'second' } });
      }
      if (pathname.endsWith('/materials/first')) return route.fulfill({ json: first });
      if (pathname.endsWith('/materials/next')) return route.fulfill({ json: next });
      if (pathname.endsWith('/stream')) return route.fulfill({ contentType: 'audio/wav', body: silentInterview() });
      if (pathname.includes('/attachments/news/')) {
        if (route.request().method() !== 'POST') return route.fulfill({ json: { items: [], editable: true } });
        const excerpt = route.request().postDataJSON();
        posts.push(excerpt);
        await slowSave;
        return route.fulfill({ status: 201, json: { id: 'excerpt', ...excerpt } });
      }
      return route.fulfill({ status: 404, body: '' });
    });
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    await page.goto('/news/' + collections.news[0].id);
    await page.getByRole('region', { name: 'مرفقات الأرشيف' }).getByRole('button', { name: 'إرفاق من الأرشيف' }).click();
    const picker = page.getByRole('dialog', { name: 'إرفاق من أرشيف MediaDB' });
    const preview = picker.getByRole('button', { name: 'التفاصيل والمعاينة' });
    const start = picker.getByLabel('البداية بالثواني', { exact: true });
    const end = picker.getByLabel('النهاية بالثواني', { exact: true });
    const play = picker.getByRole('button', { name: 'معاينة التوقيت' });
    const save = picker.getByRole('button', { name: 'إرفاق المادة' });
    const search = picker.getByRole('searchbox', { name: 'عبارة البحث' });
    const submit = picker.getByRole('button', { name: 'بحث', exact: true });
    await preview.click();
    for (const width of [360, 390, 412, 768]) {
      await page.setViewportSize({ width, height: 844 });
      await start.fill('12');
      await end.fill('27');
      await end.blur();
      await expect(start).toHaveValue('12');
      await expect(end).toHaveValue('27');
      await save.scrollIntoViewIfNeeded();
      for (const control of [start, end, play, save]) {
        const box = await control.boundingBox();
        expect(box!.height).toBeGreaterThanOrEqual(44);
        expect(await control.evaluate(el => {
          const panel = el.closest('section')!.getBoundingClientRect();
          const rect = el.getBoundingClientRect();
          return rect.left >= panel.left && rect.right <= panel.right && rect.width >= 100;
        })).toBe(true);
      }
      expect(await picker.evaluate(dialog => dialog.scrollWidth - dialog.clientWidth)).toBeLessThanOrEqual(1);
      await picker.screenshot({ path: testInfo.outputPath('archive-range-' + width + '.png'), animations: 'disabled' });
    }
    await search.fill('بطيء');
    const requested = page.waitForRequest(req => new URL(req.url()).searchParams.get('q') === 'بطيء');
    await submit.click();
    await requested;
    await expect(save).toHaveCount(0);
    await search.fill('ندوة التعليم');
    await submit.click();
    await expect(picker.getByText('لا توجد نتائج مطابقة.')).toBeVisible();
    releaseSearch();
    await expect(start).toHaveCount(0);
    await expect(save).toHaveCount(0);
    await picker.getByRole('button', { name: 'مسح البحث' }).click();
    await preview.click();
    await expect(start).toHaveValue('');
    await expect(end).toHaveValue('');
    await picker.getByRole('combobox', { name: 'حالة المادة' }).selectOption('active');
    await expect(save).toHaveCount(0);
    await preview.click();
    await picker.getByRole('button', { name: 'الصفحة التالية' }).click();
    await expect(save).toHaveCount(0);
    await preview.click();
    await expect(picker.getByRole('heading', { name: next.title })).toBeVisible();
    await start.fill('12');
    await end.fill('27');
    await save.click();
    await expect.poll(() => posts).toEqual([{ materialId: next.materialId, startMs: 12000, endMs: 27000 }]);
    await expect(search).toBeDisabled();
    await expect(start).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(picker).not.toBeVisible();
    const reopen = page.getByRole('region', { name: 'مرفقات الأرشيف' }).getByRole('button', { name: 'إرفاق من الأرشيف' });
    await expect(reopen).toBeDisabled();
    releaseSave();
    await expect(reopen).toBeEnabled();
    await expect(page.getByText('حُفظ المرفق.')).toBeVisible();
    expect(posts).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally {
    releaseSearch();
    releaseSave();
    if (await page.getByRole('dialog', { name: 'إرفاق من أرشيف MediaDB' }).isVisible()) await page.keyboard.press('Escape');
    await close();
  }
});

import { test, expect } from '@playwright/test';
import { signIn } from './helpers';

const roots = [
  { id: 'first', label: 'حفظ غزة', path: '/الأرشيف/غزة', binding: 'A', provider: 'dropbox' },
  { id: 'second', label: 'حفظ الإنتاج', path: 'الإنتاج', binding: 'B', provider: 'gdrive' },
];
const file = (name: string, isFolder = false) => ({
  name, isFolder, ref: 'opaque-ref', path: '/hidden/internal/path', size: 2048,
  modifiedAt: '2026-12-15T13:07:00Z', supported: !name.endsWith('zip'),
});

test('opens configured storage by default, navigates child names and refreshes without registering files', async ({ browser }, info) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const writes: string[] = [];
  let allowed = true;
  let arrived = false;
  let rebound = false;
  const calls: string[] = [];
  try {
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (request.method() !== 'GET' && (/\/(import|catalog|upload|resumable)$/.test(path) ||
        path.startsWith('/api/v1/storage/library') || (path === '/api/v1/data/sync' && request.postData()?.includes('"media"')))) {
        writes.push(path);
      }
    });
    await page.route('**/api/v1/storage/library/roots', route => route.fulfill({ json: { data: !allowed ? []
      : rebound ? [{ ...roots[0], label: 'حفظ بيروت', binding: 'C', path: '/الأرشيف/بيروت' }] : roots } }));
    await page.route('**/api/v1/storage/library/files?*', route => {
      const params = new URL(route.request().url()).searchParams;
      const root = params.get('root');
      const segments = JSON.parse(params.get('segments')!) as string[];
      calls.push([root, params.get('binding'), ...segments].join('/'));
      const items = rebound ? [file('بيروت.mp4')] : root === 'second' ? [file('إنتاج.mp4')] : segments.length
        ? [file('مقدمة.mp4'), file('نسخة.zip'), ...(arrived ? [file('مقابلة.mp3')] : [])]
        : [file('تقارير', true), file('ملف-جديد.mp4')];
      return route.fulfill({ json: { data: { items, hasMore: false } } });
    });
    await page.goto('/media');
    const panel = page.getByRole('region', { name: 'ملفات مجلدات الحفظ' });
    await expect(panel.getByText('ملف-جديد.mp4', { exact: true })).toBeVisible();
    await panel.getByRole('button', { name: 'تقارير' }).click();
    await expect(panel.getByText('مقدمة.mp4')).toBeVisible();
    await expect(panel.getByText('نسخة.zip')).toBeVisible();
    expect(calls).toContain('first/A/تقارير');
    await expect(panel).not.toContainText('hidden/internal');
    const search = panel.getByRole('searchbox');
    await search.fill('مقدمه');
    await expect(panel.getByText('مقدمة.mp4')).toBeVisible();
    await expect(panel.getByText('نسخة.zip')).toHaveCount(0);
    await search.clear();
    arrived = true;
    const refresh = panel.getByRole('button', { name: 'تحديث مجلدات الحفظ' });
    await refresh.click();
    await expect(panel.getByText('مقابلة.mp3')).toBeVisible();
    await page.setViewportSize({ width: 360, height: 800 });
    expect(await panel.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    await panel.screenshot({ path: info.outputPath('library-roots-mobile.png') });
    await panel.getByRole('button', { name: '/الأرشيف/غزة' }).click();
    await expect(panel.getByText('ملف-جديد.mp4')).toBeVisible();
    await panel.getByRole('combobox').selectOption('second');
    await expect(panel.getByText('إنتاج.mp4')).toBeVisible();
    await expect(panel.getByText('ملف-جديد.mp4')).toHaveCount(0);
    expect(calls).toContain('second/B');
    await panel.getByRole('combobox').selectOption('first');
    await panel.getByRole('button', { name: 'تقارير' }).click();
    await expect(panel.getByText('مقدمة.mp4')).toBeVisible();
    rebound = true;
    await refresh.click();
    await expect(panel.getByText('بيروت.mp4')).toBeVisible();
    await expect(panel.getByText('مقدمة.mp4')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'تقارير' })).toHaveCount(0);
    expect(calls.at(-1)).toBe('first/C');
    allowed = false;
    await refresh.click();
    await expect(panel).toHaveCount(0);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await page.setViewportSize({ width: 1366, height: 768 });
    await close();
  }
});

import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('delivers two timed archive excerpts across pages, retaining one withdrawn source', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const binding = 'a'.repeat(64);
    const items = [1, 2, 3].map(i => ({ materialId: 'material-' + i, title: 'مادة تجريبية ' + i + '.mp4',
      state: 'active', canPlay: true, canThumbnail: false }));
    const rechecked: string[] = [];
    await page.route('**/api/v1/media-archive/**', route => {
      const url = new URL(route.request().url());
      const json = (value: unknown) => route.fulfill({ json: value });
      const path = url.pathname;
      if (path.endsWith('/capabilities')) return json({ enabled: true, play: true, projects: true, projectTimeline: true, binding });
      if (path.endsWith('/project-workspace')) return json({ href: 'https://archive.example.test/projects', binding });
      if (path.endsWith('/projects')) return json({ items: [] });
      if (path.endsWith('/facets')) return json({ tags: [], types: [], categories: [] });
      if (path.endsWith('/materials')) {
        const index = Number(url.searchParams.get('cursor') || 0);
        return json({ items: [items[index]], nextCursor: index < 2 ? String(index + 1) : null });
      }
      if (path.endsWith('/stream')) return route.fulfill({ path: 'tests/fixtures/archive-timing.webm', contentType: 'video/webm' });
      const item = items.find(row => path.endsWith('/' + row.materialId));
      if (item) {
        if (url.searchParams.get('binding') === binding) {
          rechecked.push(item.materialId);
          if (item === items[1]) return route.fulfill({ status: 403, json: { code: 'FORBIDDEN' } });
        }
        return json(item);
      }
      return route.fulfill({ status: 404, json: {} });
    });
    await page.goto('/media-projects');
    await page.getByRole('button', { name: 'مشروع خاص جديد' }).click();
    await page.getByRole('button', { name: 'إضافة مقطع من الأرشيف' }).click();
    const dialog = page.getByRole('dialog', { name: 'اختيار مقطع من الأرشيف' });
    for (let i = 0; i < items.length; i++) {
      if (i) await dialog.getByRole('button', { name: 'الصفحة التالية' }).click();
      await expect(dialog.getByText(items[i].title, { exact: true }).first()).toBeVisible();
      await dialog.getByRole('button', { name: 'التفاصيل والمعاينة', exact: true }).click();
      await dialog.getByLabel('البداية بالثواني').fill(String(i + 0.25));
      await dialog.getByLabel('النهاية بالثواني').fill(String(i + 0.75));
      await dialog.getByRole('button', { name: 'إضافة إلى قائمة المقتطفات' }).click();
    }
    await dialog.getByRole('button', { name: 'إضافة المتاح إلى المشروع (3)' }).click();
    await expect(dialog.getByText(/أُضيف 2 إلى المشروع/)).toBeVisible();
    await expect(dialog.getByRole('region', { name: 'قائمة المقتطفات' })).toContainText(items[1].title);
    expect(rechecked).toEqual(items.map(item => item.materialId));
    await dialog.getByRole('button', { name: 'إغلاق اختيار المقاطع' }).click();
    await expect(page.getByRole('list', { name: 'مقاطع الخط الزمني' }).getByRole('listitem')).toHaveCount(2);
    await expect(page.getByRole('spinbutton', { name: 'نهاية المقطع 1 بالثواني' })).toHaveValue('0.75');
    await expect(page.getByRole('spinbutton', { name: 'نهاية المقطع 2 بالثواني' })).toHaveValue('2.75');
  } finally { await close(); }
});

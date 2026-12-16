import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('views only own archive accomplishments, distinct counts, date filters, and authorized preview', async ({ browser }) => {
  const session = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const { page } = session;
  const binding = 'a'.repeat(64);
  const queries: URLSearchParams[] = [];
  const material = { materialId: 'id:fixture', title: 'مادة وُصفت بعد الرفع', state: 'active', canPlay: true, mediaKind: 'video' };
  let outage = true;
  try {
    await page.route('**/api/v1/media-archive/**', route => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/capabilities')) return route.fulfill({ json: { enabled: true, play: true, transcript: false, storage: false, archiveAchievements: true, binding } });
      if (url.pathname.endsWith('/materials')) return route.fulfill({ json: { items: [], nextCursor: null } });
      if (url.pathname.endsWith('/facets')) return route.fulfill({ json: { categories: [], tags: [], types: [] } });
      if (url.pathname.endsWith('/achievements')) {
        expect(route.request().method()).toBe('GET');
        expect([...url.searchParams.keys()].sort()).toEqual(['from', 'limit', 'offset', 'to']);
        queries.push(url.searchParams);
        if (outage) return route.fulfill({ status: 503, json: { code: 'ARCHIVE_UNAVAILABLE' } });
        const performedAt = url.searchParams.get('from')!;
        return route.fulfill({ json: {
          items: [
            { materialId: 'id:fixture', title: material.title, action: 'uploaded', state: 'uploaded_only', folder: 'غرفة الأخبار', performedAt },
            { materialId: 'id:fixture', title: material.title, action: 'described', state: 'indexed', performedAt },
            ...[1, 2].map(i => ({ materialId: 'id:fixture', title: material.title, action: 'corrected', state: 'indexed',
              performedAt: new Date(Date.parse(performedAt) + i * 60_000).toISOString() })),
          // The provider counts distinct materials per action, while total counts movements.
          ], counts: { uploaded: 1, described: 1, corrected: 1, uniqueMaterials: 1 }, total: 4,
        } });
      }
      if (url.pathname.endsWith('/id%3Afixture')) {
        expect(url.searchParams.get('binding')).toBe(binding);
        return route.fulfill({ json: material });
      }
      if (url.pathname.endsWith('/stream')) {
        expect(url.searchParams.get('binding')).toBe(binding);
        return route.fulfill({ status: 404, json: { code: 'MEDIA_NOT_FOUND' } });
      }
      return route.fulfill({ status: 404, json: {} });
    });

    await page.goto('/media-archive');
    const region = page.getByRole('region', { name: 'إنجازي في الأرشيف' });
    await expect(region.getByText('بيانات من مَشهد فقط، ولا تُضاف إلى إنجازات مدار.')).toBeVisible();
    expect(queries).toHaveLength(0);
    await region.getByRole('button', { name: 'عرض سجل الإنجاز' }).click();
    await expect(region.getByRole('alert')).toContainText('تعذّر تحميل');
    outage = false;
    await region.getByRole('button', { name: 'إعادة المحاولة' }).click();
    await expect(region.getByText('مواد فريدة')).toBeVisible();
    await expect(region.getByText('مواد فريدة').locator('..').getByRole('definition')).toHaveText('1');
    const uploadedRow = region.getByRole('listitem').filter({ hasText: 'رُفعت؛ لم يُؤكَّد توثيق الأرشفة' });
    await expect(uploadedRow).toBeVisible();
    await expect(uploadedRow.getByRole('button', { name: 'معاينة المادة' })).toHaveCount(0);
    await expect(region.getByText('رُفعت ولم تُفهرس')).toHaveCount(0);
    await expect(region.getByText(/4 حركة/)).toBeVisible();
    await expect(region.getByRole('button', { name: 'معاينة المادة' })).toHaveCount(3);
    await region.getByRole('button', { name: 'معاينة المادة' }).first().click();
    await expect(region.getByRole('region', { name: 'معاينة مادة من سجل الإنجاز' }).locator('video')).toBeVisible();
    await region.getByRole('button', { name: 'إغلاق معاينة الإنجاز' }).click();
    await region.getByLabel('من تاريخ').fill('2026-12-01');
    await region.getByLabel('إلى تاريخ').fill('2026-12-03');
    await region.getByRole('button', { name: 'تطبيق الفترة' }).click();
    await expect.poll(() => queries.length).toBe(3);
    await expect(region.getByRole('listitem')).toHaveCount(4);
    await expect(region.getByText('مواد فريدة').locator('..').getByRole('definition')).toHaveText('1');
    // The date fields are calendar dates in the browser zone; the signed request is UTC.
    const expected = await page.evaluate(() => ({
      from: new Date('2026-12-01T00:00:00').toISOString(), to: new Date('2026-12-04T00:00:00').toISOString(),
    }));
    expect(queries.at(-1)?.get('from')).toBe(expected.from);
    expect(queries.at(-1)?.get('to')).toBe(expected.to);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally { await session.close(); }
});

test('distinguishes unavailable, disabled, verified empty and permission-denied archive achievements', async ({ browser }) => {
  const session = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block' });
  const { page } = session;
  let archiveAchievements: boolean | undefined;
  let denied = false;
  let requests = 0;
  try {
    await page.route('**/api/v1/media-archive/**', route => {
      const { pathname } = new URL(route.request().url());
      if (pathname.endsWith('/capabilities')) return route.fulfill({ json: { enabled: true, binding: 'a'.repeat(64), archiveAchievements } });
      if (pathname.endsWith('/materials')) return route.fulfill({ json: { items: [], nextCursor: null } });
      if (pathname.endsWith('/facets')) return route.fulfill({ json: { categories: [], tags: [], types: [] } });
      if (pathname.endsWith('/achievements')) {
        requests += 1;
        if (denied) return route.fulfill({ status: 403, json: { code: 'ARCHIVE_ACCESS_DENIED' } });
        return route.fulfill({ json: {
          items: [], counts: { uploaded: 0, described: 0, corrected: 0, uniqueMaterials: 0 }, total: 0,
        } });
      }
      return route.fulfill({ status: 404, json: {} });
    });

    const region = page.getByRole('region', { name: 'إنجازي في الأرشيف' });
    const open = region.getByRole('button', { name: 'عرض سجل الإنجاز' });
    const counts = region.getByRole('definition');
    await page.goto('/media-archive');
    await expect(region.getByText('نسخة الأرشيف المتصلة لا توفر سجل الإنجاز.')).toBeVisible();
    await expect(open).toHaveCount(0);
    await expect(counts).toHaveCount(0);
    expect(requests).toBe(0);

    archiveAchievements = false;
    await page.reload();
    await expect(region.getByText('سجل إنجاز الأرشيف غير مفعّل لهذا الحساب.')).toBeVisible();
    await expect(open).toHaveCount(0);
    await expect(counts).toHaveCount(0);
    expect(requests).toBe(0);

    archiveAchievements = true;
    await page.reload();
    await expect(open).toBeVisible();
    await expect(counts).toHaveCount(0);
    expect(requests).toBe(0);
    await open.click();
    await expect(region.getByText('لا توجد إنجازات مسجّلة في هذه الفترة.')).toBeVisible();
    await expect(counts).toHaveText(['0', '0', '0', '0']);
    expect(requests).toBe(1);

    denied = true;
    await region.getByRole('button', { name: 'تطبيق الفترة' }).click();
    await expect(region.getByRole('alert')).toContainText('سجل الأرشيف غير متاح لهذا الحساب.');
    await expect(counts).toHaveCount(0);
    await expect(region.getByText('لا توجد إنجازات مسجّلة في هذه الفترة.')).toHaveCount(0);
    expect(requests).toBe(2);
  } finally { await session.close(); }
});

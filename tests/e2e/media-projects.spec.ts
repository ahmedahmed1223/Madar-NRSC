import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('saves an ordered private rough cut and opens an authorized shared archive project', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const media = ['مقدمة التصوير', 'ختام التقرير'].map((title, index) => ({
      c: 'media', id: 'rough-fixture-' + index, op: 'upsert', d: {
        title, fileName: title + '.mp4', url: 'https://media.example.test/rough-' + index + '.mp4',
        mediaType: 'VIDEO', durationSeconds: 20, tags: [],
      },
    }));
    const response = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops: media } });
    expect((await response.json()).results.every((result: { ok: boolean }) => result.ok)).toBe(true);
    await page.route('**/api/v1/media-archive/project-workspace', route => route.fulfill({ json: { href: 'https://archive.example.test/projects', binding: 'a'.repeat(64) } }));
    await page.route('**/api/v1/media-archive/capabilities', route => route.fulfill({ json: { projects: true, projectCreate: true } }));
    await page.route('**/api/v1/media-archive/projects?binding=*', route => route.request().method() === 'POST'
      ? route.fulfill({ status: 201, json: route.request().postDataJSON() }) : route.fulfill({ json: { items: [] } }));

    await openNav(page, 'مشاريع المونتاج');
    await expect(page).toHaveURL(/\/media-projects$/);
    await page.getByRole('button', { name: 'مشروع خاص جديد' }).click();
    await page.getByRole('textbox', { name: 'اسم المشروع الخاص' }).fill('مونتاج نشرة المساء');
    for (const item of media) {
      await page.getByRole('combobox', { name: 'ملف الوسائط' }).selectOption(item.id);
      await page.getByRole('button', { name: 'إضافة مقطع' }).click();
    }
    await page.getByRole('spinbutton', { name: 'نهاية المقطع 1 بالثواني' }).fill('8');
    await page.getByRole('button', { name: 'تقديم المقطع 2' }).click();
    await openNav(page, 'الأرشيف');
    await openNav(page, 'مشاريع المونتاج');
    await expect(page.getByRole('textbox', { name: 'اسم المشروع الخاص' })).toHaveValue('مونتاج نشرة المساء');
    await page.getByRole('button', { name: 'حفظ المشروع' }).click();
    await expect(page.getByText('حُفظ المشروع.', { exact: true })).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: 'مونتاج نشرة المساء', exact: true }).click();
    const clips = page.getByRole('list', { name: 'مقاطع الخط الزمني' }).getByRole('listitem');
    await expect(clips.first()).toContainText('ختام التقرير');
    await expect(page.getByRole('spinbutton', { name: 'نهاية المقطع 2 بالثواني' })).toHaveValue('8');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await page.getByRole('button', { name: 'مشروع مشترك جديد' }).click();
    await page.getByRole('textbox', { name: 'اسم المشروع المشترك' }).fill('مشروع غرفة الأخبار');
    await page.getByRole('button', { name: 'إنشاء في MediaDB' }).click();
    await expect(page.getByRole('link', { name: 'مشروع غرفة الأخبار' })).toHaveAttribute('href', /^https:\/\/archive\.example\.test\/projects\/[a-f0-9-]{36}$/);
  } finally {
    await close();
  }
});

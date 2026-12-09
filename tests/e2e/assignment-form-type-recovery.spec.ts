import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('free assignment keeps work across types and focuses its missing title before creating anything', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const readCards = async () => (await (await page.request.get('/api/v1/data')).json()).collections.productionCards as { id: string; d: { title: string; kind: string; brief?: string } }[];
  try {
    await openNav(page, 'التكليفات');
    await page.getByRole('button', { name: 'تكليف حر', exact: true }).click();
    const form = page.getByRole('region', { name: 'تكليف حر جديد' });
    const title = form.getByLabel('عنوان المادة *', { exact: true });
    const type = form.getByLabel('نوع المادة', { exact: true });
    const brief = form.getByLabel('المطلوب إنجازه', { exact: true });
    const script = 'النص الأصلي للتكليف يبقى أثناء تغيير نوعه';
    const name = 'تكليف الحفاظ على المدخلات ' + Date.now();
    const initial = (await readCards()).map(row => row.id).sort();
    await title.fill(name);
    await brief.fill(script);
    await type.selectOption('NEWS');
    await type.selectOption('PROGRAM');
    await type.selectOption('OPERATIONS');
    await expect(title).toHaveValue(name);
    await expect(brief).toHaveValue(script);
    await title.fill('   ');
    await form.getByRole('button', { name: 'إنشاء التكليف', exact: true }).click();
    await expect(title).toHaveAccessibleDescription('أدخل عنوان التكليف.');
    await expect(title).toHaveAttribute('aria-invalid', 'true');
    await expect(title).toBeFocused();
    expect((await readCards()).map(row => row.id).sort()).toEqual(initial);
    await type.selectOption('PROGRAM');
    await expect(brief).toHaveValue(script);
    await title.fill(name);
    await expect(title).not.toHaveAttribute('aria-invalid', 'true');
    await form.getByRole('button', { name: 'إنشاء التكليف', exact: true }).click();
    await expect.poll(async () => (await readCards()).filter(row => row.d.title === name).map(row => row.d))
      .toMatchObject([{ title: name, kind: 'PROGRAM', brief: script }]);
  } finally {
    await close();
  }
});

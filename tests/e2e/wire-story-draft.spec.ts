import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

const wireId = 'wire-story-rss-fixture';
const bulletinId = 'wire-story-bulletin-fixture';
const firstStoryId = 'wire-story-saved-fixture';
const original = 'نص المحرر الأصلي لا يُستبدل.';
const summary = 'أعلنت البلدية عن بدء أعمال صيانة الطرق، وقالت إن النقل العام سيظل متاحًا.';
const article = 'أعلنت البلدية أن أعمال الصيانة تبدأ الثلاثاء في ثلاثة شوارع رئيسية بالمدينة، وأن المسارات البديلة ستبقى مفتوحة للسيارات والحافلات. وأوضحت البلدية أن فريق الصيانة سيعمل صباحًا وفق جدول منشور، وأن السكان يستطيعون متابعة أي تغييرات في مواعيد الإغلاق عبر موقعها الرسمي. ودعت إلى استخدام الطرق البديلة أثناء أعمال الصيانة، وأكدت أن أي تمديد للعمل سيُعلن في بيان لاحق بعد مراجعة تقدم الفرق الميدانية.';
const sourceName = 'وكالة الاختبار';

test('previews RSS on demand and saves a new attributed story or appends without replacing a draft', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  let editor: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const initial = await (await admin.page.request.get('/api/v1/data')).json();
    const setup = await admin.page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' }, data: { ops: [
        { c: 'bulletins', op: 'upsert', id: bulletinId, d: { ...initial.collections.bulletins[0].d, id: bulletinId, title: 'نشرة اختبار RSS', editorId: 'usr-2', status: 'PLANNING' } },
        { c: 'bulletinStories', op: 'upsert', id: firstStoryId, d: { id: firstStoryId, bulletinId, slug: 'مسودة كتبها المحرر',
          script: original, type: 'READER', status: 'DRAFT', rank: 1100 } },
      ] },
    });
    expect((await setup.json()).results.every((row: { ok: boolean }) => row.ok)).toBe(true);
    const now = new Date().toISOString();
    const wire = { id: wireId, title: 'خبر الصيانة التجريبي', sourceName, sourceId: 'test-source', summary,
      feedTextKind: 'summary', link: 'https://example.test/story', categories: [], publishedAt: now, fetchedAt: now };
    let articleRequests = 0;
    editor = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block', viewport: { width: 390, height: 844 },
      beforeNavigate: async page => {
        await page.route('**/api/v1/data', async route => {
          const response = await route.fetch();
          const data = await response.json();
          data.collections.wires.unshift({ id: wireId, d: wire, v: 1, p: -1 });
          await route.fulfill({ response, json: data });
        });
        await page.route('**/wires/' + wireId + '/article-text', route => {
          articleRequests++;
          return route.fulfill({ json: { data: { text: article, truncated: false } } });
        });
      },
    });
    const { page } = editor;
    const storyDialog = page.getByRole('dialog', { name: 'أضف للقصة · نحو ٧٠ كلمة' });
    await openNav(page, 'المصادر');
    await page.locator('#wire-' + wireId).getByRole('button', { name: 'أضف للقصة · نحو ٧٠ كلمة' }).click();
    await expect(storyDialog.getByLabel('نص المذيع المقترح')).toHaveValue(summary);
    expect(articleRequests).toBe(0);
    await storyDialog.getByRole('button', { name: 'جلب النص من المصدر' }).click();
    await expect(storyDialog.getByLabel('نص المذيع المقترح')).toHaveValue(article);
    await storyDialog.getByLabel('النشرة', { exact: true }).selectOption(bulletinId, { timeout: 6000 });
    const edited = 'مسودة راجعها المحرر قبل أن يحفظها.';
    await storyDialog.getByLabel('نص المذيع المقترح').fill(edited);
    await storyDialog.getByRole('button', { name: 'أنشئ مسودة قصة' }).click();
    await expect(storyDialog).toBeHidden();
    await page.waitForURL(/\/bulletins\/wire-story-bulletin-fixture\?story=/);
    const context = async () => (await (await page.request.post('/api/v1/data/context', {
      headers: { 'X-NRCS-Client': 'web' }, data: { collection: 'bulletins', id: bulletinId },
    })).json()).rows;
    expect((await context()).find((row: { d: { slug: string } }) => row.d.slug === wire.title)?.d)
      .toMatchObject({ status: 'DRAFT', wireId, script: edited, directorNotes: 'المصدر: ' + sourceName + ' · ' + wire.link });
    await page.goto('/bulletins/' + bulletinId);
    await page.getByRole('button', { name: 'أدوات النشرة والبحث' }).click();
    await page.getByRole('button', { name: 'من المصادر', exact: true }).click();
    await page.getByRole('listitem').filter({ hasText: wire.title })
      .getByRole('button', { name: 'أضف للقصة · نحو ٧٠ كلمة' }).click();
    await storyDialog.getByLabel('القصة', { exact: true }).selectOption(firstStoryId, { timeout: 6000 });
    await storyDialog.getByRole('button', { name: 'أضف إلى المسودة' }).click();
    await expect(storyDialog).toBeHidden();
    expect((await context()).find((row: { id: string }) => row.id === firstStoryId)?.d)
      .toMatchObject({ status: 'DRAFT', script: original + '\n\n' + summary, wireId });
    expect(articleRequests).toBe(1);
  } finally {
    await editor?.close();
    await admin.close();
  }
});

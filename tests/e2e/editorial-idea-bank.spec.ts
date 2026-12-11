import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const headers = { 'X-NRCS-Client': 'web' };
const bankPath = '/api/v1/editorial-ideas/news';
const wireId = 'wire-manual-studio-idea-review';
const sourceTitle = 'رصد حالة الطرق بعد هطول المطر';
const ideaTitle = 'متابعة: ' + sourceTitle;

test('an explicitly shared wire idea stays in scope and converts once after a lost response', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const accounts = [admin];
  try {
    const { collections } = await (await admin.page.request.get('/api/v1/data')).json();
    const { user: administrator } = await (await admin.page.request.get('/api/v1/auth/me')).json();
    const settings = collections.settings[0];
    const apply = async (ops: object[]) => {
      const response = await admin.page.request.post('/api/v1/data/sync', { headers, data: { ops } });
      expect(response.ok(), await response.text()).toBe(true);
      for (const result of (await response.json()).results) expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    };
    await apply([{ c: 'settings', id: settings.id, baseV: settings.v, op: 'upsert', d: { ...settings.d, stations: [
      { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
    ] } }]);
    const identities = [
      { email: 'editor@akhbar.tv', stationId: 'gaza', customPermissions: ['news.view', 'news.create'] },
      { email: 'journalist@akhbar.tv', stationId: 'gaza', customPermissions: ['news.view', 'news.review'] },
      { email: 'reporter@akhbar.tv', stationId: 'beirut', customPermissions: ['news.view', 'news.review'] },
    ];
    await apply(identities.map(({ email, stationId, customPermissions }) => {
      const row = collections.users.find((value: { d: { email: string } }) => value.d.email === email);
      return { c: 'users', id: row.id, baseV: row.v, op: 'upsert', d: { ...row.d, stationId, customPermissions, departmentId: 'newsroom' } };
    }));
    const now = new Date().toISOString();
    await apply([{ c: 'wires', id: wireId, op: 'upsert', d: {
      id: wireId, sourceId: 'manual', sourceName: 'المصادر التجريبية', manual: true, title: sourceTitle,
      summary: 'ملخص عربي محلي للعينة.', publishedAt: now, fetchedAt: now, categories: [],
      createdById: administrator.id, createdByName: administrator.fullName,
    } }]);

    const owner = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
    accounts.push(owner);
    await owner.page.goto('/news-preparation');
    await owner.page.getByRole('button', { name: 'ابدأ من مادة واردة' }).click();
    await owner.page.getByRole('button', { name: 'راجع فكرة متابعة ' + sourceTitle }).click();
    await owner.page.getByRole('dialog', { name: 'فكرة متابعة' }).getByRole('button', { name: 'حفظ في بنك الأفكار' }).click();
    const create = owner.page.getByRole('dialog', { name: 'حفظ فكرة' });
    await expect(create.getByLabel('عنوان الفكرة')).toHaveValue(ideaTitle);
    await create.getByRole('button', { name: 'حفظ الفكرة' }).click();
    const ownerBank = owner.page.getByRole('region', { name: 'بنك الأفكار' });
    const ownerIdea = ownerBank.getByRole('article').filter({ has: owner.page.getByRole('heading', { name: ideaTitle, exact: true }) });
    await expect(ownerIdea.getByText('خاصة', { exact: true })).toBeVisible();

    const reviewer = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    accounts.push(reviewer);
    const list = async () => (await (await reviewer.page.request.get(bankPath)).json()).data.ideas;
    expect(await list()).toEqual([]);
    const outsider = await signIn(browser, 'reporter@akhbar.tv', { serviceWorkers: 'block' });
    accounts.push(outsider);

    await ownerIdea.getByRole('button', { name: 'شارك مع الفريق' }).click();
    await owner.page.getByRole('dialog', { name: 'مشاركة الفكرة مع الفريق' }).getByRole('button', { name: 'تأكيد المشاركة' }).click();
    await expect(ownerIdea.getByText('مشتركة مع الفريق')).toBeVisible();
    expect((await (await outsider.page.request.get(bankPath)).json()).data.ideas).toEqual([]);

    await reviewer.page.goto('/news-preparation');
    await reviewer.page.getByRole('navigation', { name: 'أجزاء مساحة الإعداد' }).getByRole('button', { name: 'الأفكار', exact: true }).click();
    const reviewerBank = reviewer.page.getByRole('region', { name: 'بنك الأفكار' });
    await reviewerBank.getByRole('button', { name: 'أفكار الفريق' }).click();
    const reviewerIdea = reviewerBank.getByRole('article').filter({ has: reviewer.page.getByRole('heading', { name: ideaTitle, exact: true }) });
    await expect(reviewerIdea.getByRole('link', { name: sourceTitle })).toBeVisible();
    await reviewerIdea.getByRole('button', { name: 'قبول', exact: true }).click();
    await expect(reviewerIdea.getByText('مقبولة', { exact: true })).toBeVisible();
    await expect(reviewerIdea.getByRole('button', { name: 'حوّل إلى مسودة' })).toHaveCount(0);

    await ownerBank.getByRole('button', { name: 'تحديث بنك الأفكار' }).click();
    let responses = 0;
    await owner.page.route(url => url.pathname === bankPath, async route => {
      const request = route.request();
      if (request.method() !== 'POST' || request.postDataJSON().action !== 'convert') return route.continue();
      const upstream = await route.fetch();
      expect(upstream.ok(), await upstream.text()).toBe(true);
      responses++;
      if (responses === 1) await route.abort('failed');
      else await route.fulfill({ response: upstream });
    });
    await ownerIdea.getByRole('button', { name: 'حوّل إلى مسودة' }).click();
    const convert = owner.page.getByRole('dialog', { name: 'تأكيد إنشاء مسودة' });
    await convert.getByRole('button', { name: 'إنشاء المسودة' }).click();
    await expect(convert.getByRole('alert')).toBeVisible();
    await convert.getByRole('button', { name: 'إنشاء المسودة' }).click();
    await expect(ownerIdea.getByRole('link', { name: 'فتح مسودة الخبر' })).toBeVisible();
    expect(responses).toBe(2);
    await ownerBank.getByRole('button', { name: 'فكرة جديدة' }).click();
    const standalone = owner.page.getByRole('dialog', { name: 'حفظ فكرة' });
    await standalone.getByLabel('عنوان الفكرة').fill('متابعة الخدمات الميدانية');
    await standalone.getByLabel('الزاوية أو المحور').fill('كيف يتابع السكان الخدمات المتاحة؟');
    await standalone.getByLabel('سبب اختيار الفكرة').fill('جمع نقاط للتحقق قبل إعداد التقرير.');
    await standalone.getByRole('button', { name: 'حفظ الفكرة' }).click();
    const standaloneIdea = ownerBank.getByRole('article').filter({
      has: owner.page.getByRole('heading', { name: 'متابعة الخدمات الميدانية', exact: true }),
    });
    await standaloneIdea.getByRole('button', { name: 'قبول', exact: true }).click();
    await standaloneIdea.getByRole('button', { name: 'حوّل إلى مسودة' }).click();
    await owner.page.getByRole('dialog', { name: 'تأكيد إنشاء مسودة' }).getByRole('button', { name: 'إنشاء المسودة' }).click();
    await expect(standaloneIdea.getByRole('link', { name: 'فتح مسودة الخبر' })).toBeVisible();
    const rows = (await (await admin.page.request.get('/api/v1/data')).json()).collections.news;
    expect(rows.filter((row: { d: { title: string } }) => row.d.title === 'متابعة الخدمات الميدانية')).toMatchObject([{ d: { status: 'DRAFT' } }]);
    expect(rows.filter((row: { d: { wireId: string } }) => row.d.wireId === wireId)).toMatchObject([{ d: { status: 'DRAFT' } }]);
    expect((await list())[0]).not.toHaveProperty('draft');
    for (const account of accounts) expect(account.errors).toEqual([]);
  } finally {
    for (const account of accounts.reverse()) await account.close();
  }
});

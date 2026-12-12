import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

// This fixture verifies the newsroom's human review path, not a model's fact checking.
test('S1/S2/S3: the editor reviews and inserts only the attributed correction into an unpublished Arabic draft', async ({ browser }) => {
  const model = 'scenario-local';
  const prompt = [
    'مدينة سُهيمار الخيالية. قارن الروايات وافصل كل مصدر في فقرة مستقلة مع إسناد واضح.',
    'S1: أحصى التقرير الأولي 120 أسرة.',
    'S2: تداولت حسابات شائعة عن 200 أسرة.',
    'S3: صححت البلدية العدد رسميًا إلى 100 أسرة.',
  ].join('\n');
  const paragraphs = [
    'أورد التقرير الأولي (S1) عددًا سابقًا بلغ 120 أسرة.',
    'تداولت حسابات شائعة غير مؤكدة عن 200 أسرة (S2).',
    'أكدت بلدية سُهيمار في تصحيحها الرسمي (S3) أن عدد الأسر المستفيدة بلغ 100 أسرة.',
  ];
  let manualSubmit = false;
  const sent: unknown[] = [];
  const unexpected: string[] = [];
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
    serviceWorkers: 'block',
    beforeNavigate: async page => { await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.port === '11434') {
        unexpected.push(url.origin);
        return route.abort();
      }
      if (url.pathname === '/api/v1/ai-workspace/generation') {
        return route.fulfill({ json: { data: { enabled: true, allowedModels: [model], defaultModel: model,
          requestKey: Date.now() + '.synthetic' } } });
      }
      if (url.pathname === '/api/v1/ai-workspace/temporary/generate' && request.method() === 'POST') {
        sent.push(request.postDataJSON());
        const frames = [
          { type: 'accepted', id: 'fictional-city-turn', createdAt: Date.now(), model },
          ...paragraphs.map((text, index) => ({ type: 'delta', text: (index ? '\n\n' : '') + text })),
          { type: 'complete' },
        ].map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('');
        return route.fulfill({ headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' }, body: frames });
      }
      if (url.pathname.endsWith('/generate') || url.pathname === '/api/v1/ai/copilot' ||
          (!manualSubmit && url.pathname === '/api/v1/data/sync' && request.method() === 'POST' &&
            request.postDataJSON().ops.some((op: { c: string }) => op.c === 'news'))) {
        unexpected.push(url.pathname);
        return route.abort();
      }
      return route.continue();
    }); },
  });
  try {
    // Only the isolated fixture API creates this DRAFT. The assistant must issue no news write before manual submission.
    const data = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const settings = (await data()).settings[0];
    const id = randomUUID();
    const title = 'تحديث برنامج دعم الأسر في سُهيمار';
    const summary = 'متابعة فريق التحرير للبرنامج البلدي.';
    const original = 'تواصل البلدية تسجيل طلبات الاستفادة.';
    const seed = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' }, data: { ops: [
        { c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: { ...settings.d,
          moduleAccess: { ...settings.d.moduleAccess, aiWorkspace: { mode: 'everyone' } } } },
        { c: 'news', id, op: 'upsert', d: { id, authorId: user.id, status: 'DRAFT', title, summary,
          content: '<p>' + original + '</p>' } },
      ] },
    });
    expect((await seed.json()).results).toMatchObject([{ ok: true }, { ok: true }]);
    const stored = (await data()).news;
    expect(stored).toContainEqual(expect.objectContaining({ id, d: expect.objectContaining({ status: 'DRAFT' }) }));
    await page.goto('/news/' + id);
    const body = page.getByRole('textbox', { name: 'محتوى الخبر', exact: true });
    await expect(body).toHaveText(original);
    const edited = original + ' أضاف المحرّر موعد المتابعة صباح الغد.';
    await body.fill(edited);
    const launcher = page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ });
    await launcher.click();
    const dock = page.locator('.aiw-dock[aria-label="مساحة مساعد مدار"]');
    await expect(dock.getByRole('button', { name: 'خيارات المحادثة' })).toHaveAttribute('aria-expanded', 'false');
    await page.setViewportSize({ width: 1366, height: 768 });
    await dock.getByRole('button', { name: 'ملء الشاشة', exact: true }).click();
    await expect(dock.getByRole('heading', { name: 'بماذا نبدأ؟' })).toBeVisible();
    await expect(dock.getByRole('button', { name: 'أخبار المناوبة', exact: true })).toBeVisible();
    await expect(dock.getByRole('button', { name: 'مشاريعي وحلقاتي', exact: true })).toBeVisible();
    if (process.env.MADAR_UAT_IMAGES) await page.screenshot({ path: 'test-results/desk.png' });
    await dock.getByRole('button', { name: 'المراجعات المعلّقة', exact: true }).click();
    await expect(dock.getByRole('heading', { name: 'مراجعة التعليمات التحريرية' })).toBeVisible();
    await expect(dock.getByText('لا توجد تعليمات تنتظر قرارك.')).toBeVisible();
    await dock.getByRole('button', { name: 'محادثة عامة', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(dock.getByRole('button', { name: 'خيارات المحادثة' })).toHaveAttribute('aria-expanded', 'false');
    expect(await dock.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.MADAR_UAT_IMAGES) await page.screenshot({ path: 'test-results/phone.png' });
    await page.setViewportSize({ width: 1366, height: 768 });
    await dock.getByRole('button', { name: 'خيارات المحادثة' }).click();
    const scope = dock.getByRole('group', { name: 'خيارات الطلب التالي' });
    await expect(dock.getByLabel('النموذج المحلي')).toHaveValue(model);
    await dock.getByRole('checkbox', { name: 'استخدام ذاكرتي' }).check();
    await expect(scope).toContainText('شخصية');
    await dock.getByRole('checkbox', { name: 'محادثة مؤقتة' }).check();
    await expect(scope).toContainText('دون ذاكرة');
    await dock.getByRole('button', { name: 'خيارات المحادثة' }).click();
    const free = dock.getByRole('button', { name: 'الوضع الحر', exact: true });
    await free.click();
    await expect(free).toHaveAttribute('aria-pressed', 'true');
    await dock.getByRole('button', { name: 'فكّر معي' }).click();
    const input = dock.getByLabel('اكتب رسالة مؤقتة');
    await expect(input).toHaveValue(/اقترح ثلاثة مسارات/);
    expect(sent).toEqual([]);
    await free.click();
    await expect(input).toHaveValue(/اقترح ثلاثة مسارات/);
    await input.fill(prompt);
    await dock.getByRole('button', { name: 'إرسال', exact: true }).click();
    const useReply = dock.getByRole('button', { name: 'استخدام الرد في المحرر' });
    const compare = dock.locator('.aiw-claim-review');
    await compare.locator('summary').click();
    await expect(compare).toContainText('100');
    await expect(compare).toContainText('200');
    await useReply.click();
    const review = page.getByRole('dialog', { name: 'مراجعة إدراج المقترح' });
    const proposals = review.getByRole('group', { name: 'الفقرات المقترحة' });
    await expect(proposals.getByRole('checkbox')).toHaveCount(3);
    for (const paragraph of paragraphs) await expect(proposals).toContainText(paragraph);
    await review.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(body).toHaveText(edited);
    await launcher.click();
    await useReply.click();
    await expect(review.getByRole('radio', { name: 'متن الخبر' })).toBeChecked();
    const choose = (index: number) => review.getByRole('checkbox', { name: 'اختيار الفقرة ' + index });
    const insert = review.getByRole('button', { name: 'إدراج المحدد في المسودة' });
    for (const index of [1, 2, 3]) await choose(index).uncheck();
    await expect(insert).toBeDisabled();
    await choose(3).check();
    const diff = review.getByRole('region', { name: 'مقارنة النص قبل وبعد' });
    await expect(diff).toContainText(edited);
    await expect(diff).toContainText(paragraphs[2]!);
    await expect(diff).not.toContainText(/S1|S2|120|200/);
    await expect(body).toHaveText(edited);
    await insert.click();
    await expect(review).toHaveCount(0);
    await expect(body).toHaveText(edited + ' ' + paragraphs[2], { useInnerText: true });
    await expect(page.locator('#news-headline-input')).toHaveValue(title);
    await expect(page.locator('#news-summary-textarea')).toHaveValue(summary);
    expect((await data()).news).toEqual(stored);
    expect(sent).toEqual([expect.objectContaining({ model, text: prompt, useMemory: false })]);
    expect((await (await page.request.get('/api/v1/ai-workspace/threads')).json()).data).toEqual([]);
    manualSubmit = true;
    await page.getByRole('button', { name: 'إرسال للمراجعة والتدقيق', exact: true }).click();
    const submit = page.getByRole('dialog', { name: /نقل الخبر إلى/ });
    await submit.getByRole('button', { name: 'تأكيد ونقل الحالة' }).click();
    await expect.poll(async () => (await data()).news.find((row: { id: string }) => row.id === id)?.d).toMatchObject({
      status: 'UNDER_REVIEW', content: expect.stringContaining('100 أسرة'),
    });
    expect(unexpected).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

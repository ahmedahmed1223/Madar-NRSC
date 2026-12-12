import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

async function mockProviders(page: Page) {
  await page.route(/\/api\/v1\/ai\/status(?:\?.*)?$/, route => route.fulfill({ json: {
    success: true, configured: true, defaultProvider: 'gemini', model: 'test-gemini',
    providers: [
      { id: 'gemini', model: 'test-gemini' }, { id: 'openai', model: 'test-openai' }, { id: 'openrouter', model: 'test-router' },
    ],
  } }));
}

test('the newsroom previews a proofreading result with the chosen provider before applying it', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 390, height: 900 }, serviceWorkers: 'block' });
  try {
    await mockProviders(page);
    let input: Record<string, unknown> | undefined;
    await page.route('**/api/v1/ai/copilot', route => {
      input = route.request().postDataJSON();
      return route.fulfill({ json: { success: true, data: { type: 'PROOFREAD', notes: ['تصويب أسلوبي'], correctionsCount: 1, polishedContent: '<p>صياغة محررة للمراجعة</p>' } } });
    });
    await page.goto('/news/new');
    const body = page.getByRole('textbox', { name: 'محتوى الخبر', exact: true });
    const source = 'نص الخبر الأصلي للمراجعة';
    await body.fill(source);
    await page.getByText('أدوات الخبر', { exact: true }).click();
    await page.getByRole('button', { name: 'المساعد الذكي', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'المساعد التحريري الذكي لغرفة الأخبار' });
    await expect(dialog.getByLabel('مزوّد الذكاء الاصطناعي')).toBeVisible({ timeout: 4_000 });
    await dialog.getByLabel('مزوّد الذكاء الاصطناعي').selectOption('openai');
    await dialog.getByRole('button', { name: 'التدقيق الأسلوبي' }).click();
    const local = dialog.getByRole('checkbox', { name: 'إبقاء المحتوى الحساس على هذا الجهاز' });
    await local.check();
    await expect(dialog.getByLabel('مزوّد الذكاء الاصطناعي')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'فحص النص محليًا', exact: true }).click();
    await expect(dialog.getByRole('region', { name: 'تصحيحات التدقيق المحلي', exact: true })).toBeVisible();
    await expect(dialog.getByText('الناتج محلي ويعتمد على النص الموجود.')).toBeVisible();
    expect(input).toBeUndefined();
    await expect(body).toHaveText(source);
    await local.uncheck();
    await expect(dialog.getByLabel('مزوّد الذكاء الاصطناعي')).toHaveValue('openai');
    await dialog.getByLabel('توجيه تحريري اختياري').fill('صحّح الترقيم');
    await dialog.getByRole('button', { name: 'توليد المقترحات' }).click();
    await expect(dialog.locator('.rich-content').getByText('صياغة محررة للمراجعة')).toBeVisible();
    await expect(dialog.getByRole('region', { name: 'مقارنة النص قبل وبعد' }).locator('del').last()).toHaveText('نص الخبر الأصلي');
    expect(input).toMatchObject({ mode: 'PROOFREAD', provider: 'openai', instruction: 'صحّح الترقيم', content: expect.stringContaining(source) });
    await expect(body).toHaveText(source);
    await dialog.getByRole('button', { name: 'تطبيق النص المصوب' }).click();
    await expect(body).toHaveText('صياغة محررة للمراجعة');
  } finally { await close(); }
});

test('the episode copilot opens a question draft and treats guest names as suggestions', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'producer@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const episodeId = collections.episodes[0].id;
    const question = 'ما الأثر المتوقع على الأسر خلال العام المقبل؟';
    const guest = 'ضيف عام مقترح للتحقق';
    const idea = 'قارن السلال الغذائية في ثلاث مناطق';
    await mockProviders(page);
    await page.route('**/api/v1/ai/copilot', route => {
      const { mode, title, content } = route.request().postDataJSON();
      expect(content).toBe('التغيرات في تكلفة المعيشة');
      expect(title).toBe('موضوع للنشر بلا تفاصيل داخلية');
      const suggestion = mode === 'QUESTIONS' ? question : mode === 'GUESTS' ? guest : idea;
      return route.fulfill({ json: { success: true, data: { type: mode, suggestions: [{ title: suggestion, reason: 'زاوية اقتصادية للمناقشة' }] } } });
    });
    await page.goto(`/episodes/${episodeId}`);
    await page.getByRole('button', { name: /أسئلة الحوارات/ }).click();
    await expect(page.getByRole('button', { name: 'اقتراح أسئلة وأفكار' })).toBeVisible({ timeout: 4_000 });
    await page.getByRole('button', { name: 'اقتراح أسئلة وأفكار' }).click();
    const dialog = page.getByRole('dialog', { name: 'المساعد الذكي لإعداد الحلقة' });
    await dialog.getByLabel('عنوان الموضوع للمساعد').fill('موضوع للنشر بلا تفاصيل داخلية');
    await dialog.getByLabel('موجز الموضوع للمساعد').fill('التغيرات في تكلفة المعيشة');
    await dialog.getByRole('button', { name: 'توليد المقترحات' }).click();
    await expect(dialog.getByText(question, { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'فتح مسودة سؤال' }).click();
    await expect(page.getByRole('textbox', { name: /نص السؤال/ })).toHaveValue(question);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('episode-questions')).not.toContainText(question);

    await page.getByRole('button', { name: /الضيوف والحجز/ }).click();
    await page.getByRole('button', { name: 'اقتراح ضيوف بالذكاء الاصطناعي' }).click();
    await dialog.getByLabel('عنوان الموضوع للمساعد').fill('موضوع للنشر بلا تفاصيل داخلية');
    await dialog.getByLabel('موجز الموضوع للمساعد').fill('التغيرات في تكلفة المعيشة');
    await dialog.getByRole('button', { name: 'توليد المقترحات' }).click();
    await expect(dialog.getByText(guest, { exact: true })).toBeVisible();
    await expect(dialog.getByText(/تحقّق من الهوية/)).toBeVisible();
    const copyGuest = dialog.getByRole('button', { name: 'نسخ المقترح' });
    await expect(copyGuest).toBeDisabled();
    await dialog.getByRole('checkbox', { name: 'راجعت الاسم أو الصفة من مصدر موثوق' }).check();
    await expect(copyGuest).toBeEnabled();
    await expect(dialog.getByRole('button', { name: 'فتح مسودة سؤال' })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'أفكار وزوايا' }).click();
    await dialog.getByRole('button', { name: 'توليد المقترحات' }).click();
    await expect(dialog.getByText(idea, { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  } finally { await close(); }
});


for (const scenario of ['mobile-selection', 'desktop-selection', 'desktop-stale'] as const) {
  test('television rewrite reviews independent fields and the originating revision: ' + scenario, async ({ browser }) => {
    const mobile = scenario === 'mobile-selection';
    const changesWhilePending = scenario === 'desktop-stale';
    const { page, close } = await signIn(browser, 'admin@akhbar.tv', {
      serviceWorkers: 'block', viewport: { width: mobile ? 390 : 1440, height: 900 },
    });
    const id = 'ais09-rewrite-' + scenario;
    const headers = { 'X-NRCS-Client': 'web' };
    const revised = { type: 'TV_REWRITE', title: 'عنوان مقترح من المساعد', summary: 'ملخص مقترح من المساعد', content: '<p>وصلت ثلاث حافلات إلى المحطة.</p>' };
    const readRow = async () => ((await (await page.request.get('/api/v1/data')).json()).collections.news)
      .find((row: { id: string }) => row.id === id);
    let answer!: () => void;
    const responseGate = new Promise<void>(resolve => { answer = resolve; });
    let requestReceived!: () => void;
    const started = new Promise<void>(resolve => { requestReceived = resolve; });
    try {
      const { user } = await (await page.request.get('/api/v1/auth/me')).json();
      const title = 'العنوان الأصلي لمسودة الخبر';
      const summary = 'الملخص الأصلي لمسودة الخبر';
      const text = 'وصلت حافلتان إلى المحطة.';
      const created = await page.request.post('/api/v1/data/sync', { headers, data: { ops: [{
        c: 'news', id, op: 'upsert', d: { id, authorId: user.id, status: 'DRAFT', title, summary, content: '<p>' + text + '</p>' },
      }] } });
      expect((await created.json()).results[0].ok).toBe(true);
      const initial = await readRow();
      await mockProviders(page);
      await page.route('**/api/v1/ai/copilot', async route => {
        requestReceived();
        if (changesWhilePending) await responseGate;
        await route.fulfill({ json: { success: true, data: revised } });
      });
      await page.goto('/news/' + id);
      const body = page.getByRole('textbox', { name: 'محتوى الخبر', exact: true });
      await expect(body).toHaveText(text);
      const localText = text + ' وهذه إضافة محلية.';
      if (changesWhilePending) await body.fill(localText);
      await page.locator('summary').filter({ hasText: 'أدوات الخبر' }).click();
      await page.getByRole('button', { name: 'المساعد الذكي', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'المساعد التحريري الذكي لغرفة الأخبار' });
      await dialog.getByRole('button', { name: 'توليد المقترحات', exact: true }).click();
      await started;
      if (changesWhilePending) {
        const receivedRevision = page.waitForResponse(async response => {
          if (!response.url().includes('/api/v1/data/changes?') || !response.ok()) return false;
          const { changes } = await response.json();
          return changes?.some((row: { c: string; id: string; v: number }) => row.c === 'news' && row.id === id && row.v > initial.v);
        });
        const outsideEdit = await page.request.post('/api/v1/data/sync', { headers, data: { ops: [{
          c: 'news', id, op: 'upsert', baseV: initial.v, d: { ...initial.d, locationName: 'مكان عدّله زميل' },
        }] } });
        expect((await outsideEdit.json()).results[0].ok).toBe(true);
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await receivedRevision;
        answer();
        await expect(dialog.getByText('تغيّرت نسخة التحرير. أعد توليد المقترح للنسخة الحالية.')).toBeVisible();
        await expect(dialog.getByRole('region', { name: 'المسودة التلفزيونية المقترحة' })).toHaveCount(0);
        await expect(body).toHaveText(localText);
        expect((await readRow()).v).toBe(initial.v + 1);
        return;
      }
      const review = dialog.getByRole('region', { name: 'المسودة التلفزيونية المقترحة' });
      const apply = review.getByRole('button', { name: 'إدراج الحقول المحددة' });
      const fields = review.getByRole('group', { name: 'الحقول المقترحة للإدراج' });
      await expect(fields.getByRole('checkbox')).toHaveCount(3);
      await expect(apply).toBeDisabled();
      await fields.getByRole('checkbox', { name: 'الملخص', exact: true }).focus();
      await page.keyboard.press('Space');
      await expect(fields.getByRole('checkbox', { name: 'الملخص', exact: true })).toBeChecked();
      await expect(apply).toBeEnabled();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: test.info().outputPath('rewrite-review-' + scenario + '.png') });
      await apply.click();
      await expect(dialog).toHaveCount(0);
      await expect(page.locator('#news-summary-textarea')).toHaveValue(revised.summary);
      await expect(page.locator('#news-headline-input')).toHaveValue(title);
      await expect(body).toHaveText(text);
      expect(await readRow()).toEqual(initial);
    } finally {
      answer();
      await close();
    }
  });
}


test('the episode producer confirms only selected questions and recovers a missing save response', async ({ browser }, testInfo) => {
  const { page, close } = await signIn(browser, 'producer@akhbar.tv', { viewport: { width: 390, height: 900 }, serviceWorkers: 'block' });
  const first = 'كيف تغيّرت أولويات النقل العام بعد فتح المسار الجديد؟';
  const unused = 'ما الوجهة التالية للمسار؟';
  const second = 'ما الخطوات التي بقيت لاستكمال خطة النقل؟';
  try {
    const episodeId = 'ep-102';
    async function savedQuestions() {
      const { collections } = await (await page.request.get('/api/v1/data')).json();
      return collections.episodes.find((row: { id: string }) => row.id === episodeId).d.questions?.map((question: { questionText: string }) => question.questionText) ?? [];
    }
    const original = await savedQuestions();
    await mockProviders(page);
    let providerCalls = 0;
    await page.route('**/api/v1/ai/copilot', route => {
      providerCalls++;
      expect(route.request().postDataJSON()).toMatchObject({ mode: 'QUESTIONS', workspace: 'programmes',
        title: 'النقل العام', content: 'موجز اختاره المحرّر للنقل العام' });
      return route.fulfill({ json: { success: true, data: { type: 'QUESTIONS',
        suggestions: [first, unused, second].map(title => ({ title, reason: 'زاوية للمراجعة التحريرية' })) } } });
    });
    const submitted: unknown[] = [];
    await page.route('**/question-import/apply', async route => {
      submitted.push(route.request().postDataJSON());
      const committed = await route.fetch();
      expect(committed.ok()).toBe(true);
      if (submitted.length === 1) return route.fulfill({ status: 503, json: { error: 'فقد رد الحفظ في الاختبار' } });
      return route.fulfill({ response: committed });
    });

    await page.goto('/episodes/' + episodeId);
    await page.getByRole('button', { name: /أسئلة الحوارات/ }).click();
    await page.getByRole('button', { name: 'اقتراح أسئلة وأفكار' }).click();
    const copilot = page.getByRole('dialog', { name: 'المساعد الذكي لإعداد الحلقة' });
    await copilot.getByLabel('عنوان الموضوع للمساعد').fill('النقل العام');
    await copilot.getByLabel('موجز الموضوع للمساعد').fill('موجز اختاره المحرّر للنقل العام');
    expect(providerCalls).toBe(0);
    await copilot.getByRole('button', { name: 'توليد المقترحات' }).click();
    const reviewChoice = copilot.getByRole('button', { name: /راجع الأسئلة المختارة/ });
    await expect(reviewChoice).toBeDisabled();
    await copilot.getByRole('checkbox', { name: 'اختيار السؤال ' + first }).check();
    await copilot.getByRole('checkbox', { name: 'اختيار السؤال ' + second }).check();
    await reviewChoice.click();

    const review = page.getByRole('region', { name: 'مراجعة إدراج الأسئلة' });
    await expect(review).toBeVisible();
    await expect(review).not.toContainText(unused);
    expect(await savedQuestions()).toEqual(original);
    const checked = page.waitForRequest('**/question-import/preview');
    await review.getByRole('button', { name: 'راجع النسخة الحالية' }).click();
    expect((await checked).postDataJSON()).toEqual({ questions: [first, second] });
    const apply = review.getByRole('button', { name: 'أدرج الأسئلة المحددة' });
    await expect(apply).toBeEnabled();
    await expect(review.getByRole('list', { name: 'الأسئلة التي ستُضاف' })).toContainText(first);
    expect(await savedQuestions()).toEqual(original);
    await page.screenshot({ path: testInfo.outputPath('episode-questions-review-mobile.png') });
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.screenshot({ path: testInfo.outputPath('episode-questions-review-desktop.png') });

    await apply.click();
    await expect(review.getByRole('alert')).toContainText('تعذّر تأكيد الحفظ');
    expect(await savedQuestions()).toEqual([...original, first, second]);
    await review.getByRole('button', { name: 'أعد محاولة الإدراج' }).click();
    await expect(review).toHaveCount(0);
    expect(submitted).toHaveLength(2);
    expect(submitted[1]).toEqual(submitted[0]);
    expect(providerCalls).toBe(1);
    expect(await savedQuestions()).toEqual([...original, first, second]);
  } finally { await close(); }
});

test('the Copilot refreshes a single warning per exhausted station period and retains the chosen provider', async ({ browser }, info) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 390, height: 900 }, serviceWorkers: 'block' });
  try {
    let reached = false;
    let requests = 0;
    await page.route(/\/api\/v1\/ai\/status(?:\?.*)?$/, route => route.fulfill({ json: {
      success: true, configured: true, defaultProvider: 'gemini',
      providers: [{ id: 'gemini', model: 'synthetic' }, { id: 'openai', model: 'synthetic' }],
      budget: { limit: 10, remaining: 10, resetsAt: '2026-12-11T00:00:00.000Z',
        ...(reached ? { stationNotices: [
          { period: 'daily', resetsAt: '2026-12-11T00:00:00.000Z' },
          { period: 'monthly', resetsAt: '2027-01-01T00:00:00.000Z' },
        ] } : {}) },
    } }));
    await page.route('**/api/v1/ai/copilot', route => {
      requests++;
      reached = true;
      return route.fulfill({ status: 429, json: { code: 'AI_SCOPED_BUDGET', error: 'بلغت الحصة المقررة لاستخدام المساعد.' } });
    });
    await page.goto('/news/new');
    await page.getByRole('textbox', { name: 'محتوى الخبر', exact: true }).fill('نص اختبار محلي');
    await page.locator('summary').filter({ hasText: 'أدوات الخبر' }).click();
    await page.getByRole('button', { name: 'المساعد الذكي', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'المساعد التحريري الذكي لغرفة الأخبار' });
    const provider = dialog.getByLabel('مزوّد الذكاء الاصطناعي');
    await provider.selectOption('openai');
    const send = dialog.getByRole('button', { name: 'توليد المقترحات', exact: true });
    const daily = dialog.getByText(/بلغت محطتك الحد اليومي/);
    const monthly = dialog.getByText(/بلغت محطتك الحد الشهري/);
    await expect(daily).toHaveCount(0);
    await send.click();
    await expect(daily).toHaveCount(1);
    await expect(monthly).toHaveCount(1);
    await expect(provider).toHaveValue('openai');
    await send.click();
    await expect(daily).toHaveCount(1);
    await expect(monthly).toHaveCount(1);
    await expect(provider).toHaveValue('openai');
    expect(requests).toBe(2);
    await daily.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('station-quota-notice-mobile.png') });
    await dialog.getByRole('checkbox', { name: 'إبقاء المحتوى الحساس على هذا الجهاز' }).check();
    await expect(daily).toHaveCount(0);
    await expect(monthly).toHaveCount(0);
  } finally { await close(); }
});

test('paragraph review sends only the selected paragraph and preserves the surrounding text', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 390, height: 860 }, serviceWorkers: 'block' });
  try {
    await mockProviders(page);
    const calls: Record<string, unknown>[] = [];
    await page.route('**/api/v1/ai/copilot', route => {
      calls.push(route.request().postDataJSON());
      return route.fulfill({ json: { success: true, data: {
        type: 'PROOFREAD', notes: [], correctionsCount: 1, polishedContent: '<p>بلغ العدد 20 في السجل.</p>',
      } } });
    });
    await page.goto('/news/new');
    const editor = page.getByRole('textbox', { name: 'محتوى الخبر', exact: true });
    await editor.evaluate(element => {
      element.innerHTML = '<p>الفقرة الأولى محفوظة <strong>بتنسيقها</strong>.</p><p>بلغ العدد 10 في السجل.</p><p>الفقرة الأخيرة تبقى في المحرر.</p>';
      element.dispatchEvent(new InputEvent('input', { bubbles: true }));
    });
    await page.getByText('أدوات الخبر', { exact: true }).click();
    await page.getByRole('button', { name: 'المساعد الذكي', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'المساعد التحريري الذكي لغرفة الأخبار' });
    await dialog.getByRole('button', { name: 'التدقيق الأسلوبي' }).click();
    await dialog.getByLabel('نطاق مراجعة النص').selectOption('1');
    await dialog.getByRole('button', { name: 'توليد المقترحات' }).click();
    await expect(dialog.getByText(/راجع الأرقام والاقتباسات التي تغيّرت/)).toBeVisible();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ mode: 'PROOFREAD', content: 'بلغ العدد 10 في السجل.' });
    expect(calls[0]).not.toHaveProperty('title');
    await dialog.getByRole('button', { name: 'تطبيق تعديل الفقرة', exact: true }).click();
    await expect(editor.locator('p').nth(1)).toHaveText('بلغ العدد 20 في السجل.');
    await expect(editor.locator('p').first().locator('strong')).toHaveText('بتنسيقها');
    await expect(editor.locator('p').last()).toHaveText('الفقرة الأخيرة تبقى في المحرر.');
  } finally { await close(); }
});

test('a broadcast soundbite template requires a source, quote and valid in and out before inserting spoken copy', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  try {
    let paidCalls = 0;
    await page.route('**/api/v1/ai/copilot', route => { paidCalls++; return route.abort(); });
    await page.goto('/news/new');
    const editor = page.getByRole('textbox', { name: 'محتوى الخبر', exact: true });
    await editor.fill('النص الأصلي للمراجعة وتحرير نسخة البث.');
    await page.getByText('أدوات الخبر', { exact: true }).click();
    await page.getByRole('button', { name: 'المساعد الذكي', exact: true }).click();
    await page.getByRole('button', { name: 'قوالب الصياغة للبث', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'قوالب الصياغة للبث', exact: true });
    await dialog.getByLabel('نوع القالب').selectOption('SOT');
    const apply = dialog.getByRole('button', { name: 'إدراج نص المذيع في المتن' });
    await expect(apply).toBeDisabled();
    await dialog.getByRole('textbox', { name: 'نص المذيع', exact: true }).fill('وفيما يلي تصريح الجهة المعنية.');
    await dialog.getByLabel('مرجع المادة المصوّرة').fill('لقطة مصطنعة في الاختبار');
    await dialog.getByLabel('نص التصريح من المصدر').fill('هذا تصريح مصطنع للمعاينة.');
    await dialog.getByLabel('نقطة الدخول').fill('00:24');
    await dialog.getByLabel('نقطة الخروج').fill('00:12');
    await expect(apply).toBeDisabled();
    await dialog.getByLabel('نقطة الخروج').fill('00:36');
    await apply.click();
    await expect(editor).toHaveText('وفيما يلي تصريح الجهة المعنية.');
    expect(paidCalls).toBe(0);
  } finally { await close(); }
});

test('desktop newsroom reviews the selected paragraph without sending the rest or silently widening after edits', async ({ browser }, testInfo) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  try {
    await mockProviders(page);
    const calls: Record<string, unknown>[] = [];
    await page.route('**/api/v1/ai/copilot', route => {
      calls.push(route.request().postDataJSON());
      return route.fulfill({ json: { success: true, data: {
        type: 'PROOFREAD', notes: [], polishedContent: '<p>الصياغة المقترحة للمادة.</p>',
      } } });
    });
    await page.goto('/news/new');
    const body = page.getByRole('textbox', { name: 'محتوى الخبر', exact: true });
    await body.evaluate(element => {
      element.innerHTML = '<p>مقدمة داخلية لا ترسل.</p><p>النص الجاري تحريره.</p><p>النص الجاري تحريره.</p>';
      element.dispatchEvent(new InputEvent('input', { bubbles: true }));
    });
    await body.evaluate(element => {
      const text = element.lastElementChild!.firstChild!;
      window.getSelection()!.setBaseAndExtent(text, 1, text, 5);
      element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    await page.getByRole('button', { name: 'مراجعة الفقرة المحددة' }).click();
    const panel = page.getByRole('dialog', { name: 'المساعد التحريري الذكي لغرفة الأخبار' });
    await expect(panel.getByLabel('نطاق مراجعة النص')).toHaveValue('2');
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await expect(page.locator('#news-editor-metadata')).toBeHidden();
    expect((await panel.boundingBox())!.x).toBeLessThan((await body.boundingBox())!.x);
    const sources = panel.getByRole('button', { name: 'مقارنة المصادر', exact: true });
    await sources.click();
    await expect(panel.getByRole('region', { name: 'أدلة الخبر' })).toBeVisible();
    await panel.getByRole('button', { name: 'مراجعة النص', exact: true }).click();
    expect(calls).toHaveLength(0);
    const generate = panel.getByRole('button', { name: 'توليد المقترحات' });
    await generate.click();
    const apply = panel.getByRole('button', { name: 'تطبيق تعديل الفقرة' });
    await expect(apply).toBeEnabled();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ mode: 'PROOFREAD', content: 'النص الجاري تحريره.' });
    await apply.scrollIntoViewIfNeeded();
    const captured = await panel.evaluate(element => {
      const close = element.querySelector('button[aria-label="إغلاق"]')!.getBoundingClientRect();
      return element.contains(document.elementFromPoint(close.x + close.width / 2, close.y + close.height / 2));
    });
    expect(captured).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('news-editor-panel.png') });
    await page.setViewportSize({ width: 1280, height: 768 });
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    await expect(apply).toBeEnabled();
    await apply.scrollIntoViewIfNeeded();
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await expect.poll(() => page.evaluate(() => {
      const bar = document.querySelector('.app-topbar')!;
      const actions = document.querySelector('[role="toolbar"][aria-label="إجراءات تحرير الخبر"]')!.parentElement!;
      return actions.getBoundingClientRect().top >= bar.getBoundingClientRect().bottom - 1;
    })).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('news-editor-panel-dark.png') });
    await body.fill('نص جديد من المحرر أثناء مراجعة الاقتراح.');
    await expect(panel.getByText(/تغيّرت الفقرة/)).toBeVisible();
    await expect(apply).toBeDisabled();
    await expect(generate).toBeDisabled();
    await panel.getByRole('button', { name: 'إغلاق', exact: true }).click();
    await expect(page.locator('#news-editor-metadata')).toBeVisible();
    await expect(body).toHaveText('نص جديد من المحرر أثناء مراجعة الاقتراح.');
    expect(calls).toHaveLength(1);
  } finally { await close(); }
});

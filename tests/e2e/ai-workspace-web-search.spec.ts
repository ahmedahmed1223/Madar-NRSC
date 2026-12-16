import { expect, test } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

test('admin reviews web search per OpenAI chat model and removing a route removes its permission', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const saved: unknown[] = [];
    let policy = { revision: null, enabled: false, allowedModels: [], defaultModel: null, remote: {
      allowContext: false, routes: [{ provider: 'openai', model: 'a' }, { provider: 'openai', model: 'b' }, { provider: 'gemini', model: 'a' }],
    } };
    await page.route('**/api/v1/admin/ai/workspace-local-settings', route => {
      if (route.request().method() === 'PUT') {
        const update = route.request().postDataJSON();
        saved.push(update.values.remote);
        policy = { revision: null, ...update.values };
      }
      return route.fulfill({ json: { data: { policy, saved: true, serviceCloudDisabled: false, version: 'a'.repeat(64) } } });
    });
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'الذكاء الاصطناعي');
    const settings = page.locator('section[aria-labelledby="ai-workspace-local-settings-title"]');
    const toggles = settings.getByRole('checkbox', { name: /بحث الويب تلقائيًا/ });
    await expect(toggles).toHaveCount(2);
    await expect(toggles.first()).not.toBeChecked();
    const session = settings.getByRole('checkbox', { name: /السماح للجميع بموافقة واحدة/ });
    await expect(session).toBeChecked();
    await session.uncheck();
    const features = settings.getByRole('group', { name: 'المحادثة والعرض' }).getByRole('checkbox');
    await expect(features).toHaveCount(4);
    for (const feature of await features.all()) {
      await expect(feature).toBeChecked();
      await feature.uncheck();
    }
    await toggles.first().check();
    const review = settings.getByRole('button', { name: 'مراجعة الحفظ' });
    const confirm = settings.getByRole('button', { name: 'تأكيد الحفظ' });
    await review.click();
    await expect(settings.getByText(/^بحث الويب التلقائي ·/)).toContainText('a');
    await expect(settings.getByText(/^القدرات المسموح بها/)).not.toContainText('المحادثة المؤقتة');
    await expect(features.first()).toBeDisabled();
    expect(saved).toHaveLength(0);
    await confirm.click();
    await expect(settings.getByText(/حُفظت سياسة المحادثة/)).toBeVisible();
    await expect(features.first()).not.toBeChecked();
    expect(saved[0]).toMatchObject({ allowContext: false, allowSessionApproval: false, webSearchModels: ['a'] });
    await expect(session).not.toBeChecked();
    await settings.getByLabel('معرّف النموذج').first().fill('c');
    await expect(toggles.first()).not.toBeChecked();
    await settings.getByRole('button', { name: 'إلغاء التغييرات' }).click();
    await expect(toggles.first()).toBeChecked();
    await settings.getByRole('button', { name: 'إزالة OpenAI a' }).click();
    await review.click();
    await confirm.click();
    await expect(settings.getByText(/حُفظت سياسة المحادثة/)).toBeVisible();
    expect(saved[1]).toEqual({ allowContext: false, allowSessionApproval: false, routes: [{ provider: 'openai', model: 'b' }, { provider: 'gemini', model: 'a' }] });
  } finally { await close(); }
});

test('free chat reviews web search for each turn, never reuses consent or includes prior messages', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const reviews: unknown[] = [];
    const sent: unknown[] = [];
    const confirmation = 'f'.repeat(64);
    let available = true;
    await page.route('**/api/v1/ai-workspace/generation*', route => route.fulfill({ json: { data: {
      enabled: true, allowedModels: [], defaultModel: null, requestKey: 'test', remoteContext: true,
      remoteRoutes: [{ provider: 'openai', model: 'sample', webSearch: available },
        { provider: 'openai', model: 'other', webSearchUnavailable: 'tariff' },
        { provider: 'openai', model: 'unfunded', webSearchUnavailable: 'budget' }],
    } } }));
    await page.route('**/api/v1/ai-workspace/temporary/review', route => {
      const body = route.request().postDataJSON();
      reviews.push(body);
      return route.fulfill({ json: { data: {
        confirmation, instructionLabels: ['سياسة المؤسسة'], webSearch: body.disclosure.webSearch, providerBilling: body.disclosure.webSearch,
        messages: [{ role: 'system', content: 'سياسة الاختبار' }, { role: 'user', content: body.text }],
      } } });
    });
    await page.route('**/api/v1/ai-workspace/temporary/generate', route => {
      sent.push(route.request().postDataJSON());
      const answer = sent.length === 2 ? 'جواب 2 🌍 ثم https://unverified.example' : 'جواب ' + sent.length;
      const webResult = sent.length === 2 ? { searched: true, citations: [
        { url: 'https://news.example/story', title: 'المصدر التجريبي', start: 0, end: 'جواب 2 🌍'.length },
      ] } : sent.length > 2 ? { searched: false, citations: [] } : undefined;
      return route.fulfill({ contentType: 'text/event-stream', body: [
        { type: 'accepted', model: 'sample', id: 'turn' + sent.length, createdAt: Date.now() },
        { type: 'delta', text: answer }, { type: 'complete', webResult },
      ].map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') });
    });
    await page.locator('.aiw-launcher').click();
    const dock = page.locator('.aiw-dock');
    const web = dock.getByRole('checkbox', { name: 'بحث الويب لهذه الرسالة' });
    await expect(web).toHaveCount(0);
    await dock.getByRole('button', { name: 'الوضع الحر' }).click();
    const options = dock.getByRole('button', { name: 'خيارات المحادثة' });
    await options.click();
    await dock.getByRole('checkbox', { name: 'محادثة مؤقتة' }).check();
    await expect(web).toBeChecked();
    const model = dock.getByLabel('المزوّد والنموذج');
    await model.selectOption('openai/other');
    await expect(web).toHaveCount(0);
    await expect(dock.getByText(/البحث غير متاح لهذا النموذج/)).toBeVisible();
    await expect(dock.getByText(/إعداد تسعير النموذج/)).toHaveCount(0);
    await model.selectOption('openai/unfunded');
    await expect(dock.getByText(/البحث غير متاح لهذا النموذج/)).toBeVisible();
    await expect(dock.getByText(/إعداد حد مالي/)).toHaveCount(0);
    await model.selectOption('openai/sample');
    await expect(web).toBeChecked();
    const history = dock.getByRole('checkbox', { name: /إرفاق آخر الرسائل/ });
    await history.check();
    await expect(web).toBeDisabled();
    await expect(web).not.toBeChecked();
    await history.uncheck();
    await options.click();
    await web.uncheck();
    const composer = dock.getByLabel('اكتب رسالة مؤقتة');
    const send = dock.getByRole('button', { name: 'إرسال', exact: true });
    const dialog = page.getByRole('dialog', { name: /مراجعة الإرسال/ });
    const remember = dialog.getByRole('checkbox', { name: /تثبيت الموافقة/ });
    const accept = dialog.getByRole('button', { name: 'تأكيد الإرسال' });
    await composer.fill('سؤال سابق');
    await send.click();
    await remember.check();
    await accept.click();
    await expect(dock.getByText('جواب 1')).toBeVisible();
    expect(sent[0]).not.toHaveProperty('disclosure.webSearch');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(web).toBeChecked();
    await composer.fill('سؤال عام جديد');
    await send.click();
    await expect(dialog).toContainText('بحث الويب');
    await expect(dialog).toContainText('تطبّق تعرفة المزوّد');
    await expect(remember).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(composer).toHaveValue('سؤال عام جديد');
    expect(sent).toHaveLength(1);
    await send.click();
    await accept.click();
    const reply = dock.locator('.aiw-message-assistant').last();
    await expect(reply).toContainText('جواب 2 🌍1 · news.example ثم https://unverified.example');
    await expect(reply.getByRole('link')).toHaveCount(1);
    const citation = reply.getByRole('link', { name: /المصدر التجريبي/ });
    await expect(citation).toHaveAttribute('href', 'https://news.example/story');
    await expect(citation).toHaveAttribute('rel', 'noreferrer noopener');
    const clean = { includeHistory: false, includeInstructions: false, webSearch: true };
    expect(reviews[2]).toMatchObject({ disclosure: clean, temporaryHistory: [], evidence: [], useMemory: false, useSharedMemory: false, useProjectMemory: false });
    expect(sent[1]).toEqual({ ...(reviews[2] as object), disclosure: { ...clean, confirmation } });
    await composer.fill('رسالة لا تستدعي البحث');
    await send.click();
    await accept.click();
    await expect(reply).toContainText('لم يستخدم النموذج بحث الويب');
    available = false;
    await composer.fill('بعد تغيير السياسة');
    await send.click();
    await expect(dock.getByText(/لم يعد بحث الويب متاحًا/)).toBeVisible();
    expect(reviews).toHaveLength(4);
    expect(sent).toHaveLength(3);
  } finally { await close(); }
});

test('stored assistant replies restore verified web citations only', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const now = new Date().toISOString();
    const thread = { id: 'ai-thread-' + 'a'.repeat(64), version: 1, title: 'تجربة المصادر', state: 'active', createdAt: now, updatedAt: now };
    const urls = ['https://source.example/article', 'http://source.example', 'https://example.org/?token=invalid'];
    await page.route('**/api/v1/ai-workspace/threads**', route => {
      const path = new URL(route.request().url()).pathname;
      const data = path.endsWith('/turns') ? urls.map((url, index) => ({
        id: 'ai-turn-' + String(index).repeat(64), input: 'سؤال', output: 'معلومة موثقة', state: 'complete', createdAt: Date.now(),
        webResult: { searched: true, citations: [{ title: 'مرجع', start: 0, end: 6, url }] },
      })) : path.endsWith('/draft') ? { text: '', version: 0 } : route.request().method() === 'POST' ? thread : [thread];
      return route.fulfill({ json: { data } });
    });
    await page.locator('.aiw-launcher').click();
    const dock = page.locator('.aiw-dock');
    await dock.getByRole('button', { name: 'إنشاء محادثة جديدة' }).click();
    const replies = dock.locator('.aiw-message-assistant');
    await expect(replies).toHaveCount(3);
    await expect(replies.getByRole('link')).toHaveCount(1);
    await expect(replies.getByRole('link')).toHaveAttribute('href', urls[0]);
    await expect(dock.getByText('تعذّر التحقق من مصادر الويب.')).toHaveCount(2);
  } finally { await close(); }
});

test('revocation ends a temporary chat without copying its draft and preserves stored text when formatting is off', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    let allowed = true;
    const secret = 'مسودة مؤقتة يجب ألا تخرج من الواجهة';
    const writes: string[] = [];
    page.on('request', request => {
      if (request.method() !== 'GET') writes.push(request.postData() ?? '');
    });
    await page.route('**/api/v1/ai-workspace/generation*', route => route.fulfill({ json: { data: {
      enabled: true, allowedModels: ['local'], defaultModel: 'local', requestKey: 'test',
      capabilities: {
        history: true, personalMemory: true, sharedMemory: true, projectMemory: true, evidence: true, agents: true, editorialInstructions: true,
        ...(!allowed && { temporaryChat: false, branching: false, regeneration: false, formattedAnswers: false }),
      },
    } } }));
    await page.route('**/api/v1/ai-workspace/threads/*/turns', route => route.fulfill({ json: { data: [{
      id: 'ai-turn-' + 'b'.repeat(64), input: 'سؤال', output: '**عنوان بارز**', state: 'complete', createdAt: Date.now(),
    }] } }));
    await page.locator('.aiw-launcher').click();
    const dock = page.locator('.aiw-dock');
    await dock.getByRole('button', { name: 'إنشاء محادثة جديدة' }).click();
    const normal = dock.getByLabel('اكتب رسالتك');
    await normal.fill('مسودة عادية');
    const regeneration = dock.getByRole('button', { name: 'إعادة التوليد بالنموذج المختار' });
    const fork = dock.getByRole('button', { name: 'تفرّع لتعديل الرسالة' });
    await expect(regeneration).toBeVisible();
    await expect(fork).toBeVisible();
    await expect(dock.locator('.aiw-answer strong')).toHaveText('عنوان بارز');
    await dock.getByRole('button', { name: 'خيارات المحادثة' }).click();
    const temp = dock.getByRole('checkbox', { name: 'محادثة مؤقتة' });
    await temp.check();
    const draft = dock.getByLabel('اكتب رسالة مؤقتة');
    await draft.fill(secret);
    allowed = false;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(normal).toHaveValue('مسودة عادية');
    await expect(temp).toHaveCount(0);
    await expect(regeneration).toHaveCount(0);
    await expect(fork).toHaveCount(0);
    await expect(dock.locator('.aiw-answer')).toHaveCount(0);
    await expect(dock.getByText('**عنوان بارز**', { exact: true })).toBeVisible();
    allowed = true;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(regeneration).toBeVisible();
    await temp.check();
    await expect(draft).toHaveValue('');
    expect(writes.join('')).not.toContain(secret);
  } finally { await close(); }
});

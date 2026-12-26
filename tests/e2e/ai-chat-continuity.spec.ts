import { randomUUID } from 'node:crypto';
import express from 'express';
import { expect, test, type BrowserContext } from '@playwright/test';
import { sessionMiddleware } from '../../src/server/auth';
import { readAiServicePreferences } from '../../src/server/aiServicePreferences';
import { aiWorkspaceGenerationRouter } from '../../src/server/aiWorkspace/generation';
import { aiWorkspaceThreadsRouter } from '../../src/server/aiWorkspace/threads';
import { createTestServer, DEMO_PASSWORD, listen } from '../helpers';
import { browserBuildDir } from './buildDir';

const base = '/api/v1/ai-workspace';
const alpha = 'fixture-alpha';
const beta = 'fixture-beta';
const firstText = 'المحادثة الأولى عن جدول الاستوديو';
const secondText = 'رسالة مستقلة من الجهاز الثاني';
const thirdText = 'تابع الرسائل التي وافقت عليها';

test('restores saved replies on another device and scopes history disclosure to one reviewed send', async ({ browser }) => {
  test.setTimeout(90_000);
  const instance = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  const { db, config } = instance;
  const settings = db.getRow('settings', 'singleton')!;
  db.writeRow('settings', settings.id, { ...settings.d,
    moduleAccess: { ...settings.d.moduleAccess, aiWorkspace: { mode: 'everyone' } } }, settings.p, null);
  config.openai.apiKey = 'synthetic-fixture';
  config.aiUsage.roleLimits = {};
  config.aiUsage.dailyRequests = 50;
  config.aiPersonalUsageSummaryEnabled = true;
  config.aiUsage.requireKnownAttemptCost = false;
  config.aiUsage.monetaryBudgets = {};
  const { values } = readAiServicePreferences(db, config);
  db.transaction(() => db.setMeta('integrations.aiGateway.servicePreferences.v1', JSON.stringify({
    revision: randomUUID(), values: { ...values, finOps: { ...values.finOps, providerManagedWebSearch: true } },
  })));
  db.transaction(() => db.setMeta('integrations.aiWorkspace.localPolicy.v1', JSON.stringify({
    revision: randomUUID(), values: {
      enabled: false, allowedModels: [], defaultModel: null,
      remote: { allowContext: true, webSearchModels: [alpha], routes: [alpha, beta].map(model => ({ provider: 'openai', model })) },
    },
  })));
  const calls: { model: string; contents: string[] }[] = [];
  const webCalls: string[][] = [];
  let finishReply!: () => void;
  const delayedReply = new Promise<void>(resolve => { finishReply = resolve; });
  // Exercise the real journal, authorization, disclosure binding and streaming handler.
  // No provider has a network implementation in this fixture.
  const app = express();
  app.use(base, express.json(), sessionMiddleware(db, config),
    aiWorkspaceGenerationRouter(db, config, {
      transport: () => { throw new Error('No local model in the continuity fixture'); },
      remoteTransport: async input => {
        calls.push({ model: input.model, contents: input.messages.map(message => message.content) });
        if (input.messages.at(-1)?.content === 'سؤال بطيء') await delayedReply;
        input.onText('الرد التجريبي ' + calls.length);
        if (input.webSearch) {
          if (input.requireWebSearch) webCalls.push(input.messages.map(m => m.content));
          input.onWebResult?.({ searched: true, citations: [{ start: 0, end: 4, title: 'مصدر تجريبي', url: 'https://news.example/test' }] });
        }
        input.observe({ usage: { input: 12, output: 3, total: 15 }, latencyMs: 1, cost: { kind: 'unknown' } });
      },
    }), aiWorkspaceThreadsRouter(db));
  app.use(instance.app);
  app.use(express.static(browserBuildDir));
  app.get('/{*path}', (_req, res) => res.sendFile('index.html', { root: browserBuildDir }));
  const server = await listen(app);
  const devices: BrowserContext[] = [];
  async function open(width: number) {
    const context = await browser.newContext({
      baseURL: server.baseUrl, serviceWorkers: 'block', viewport: { width, height: 900 },
    });
    devices.push(context);
    const response = await context.request.post('/api/v1/auth/login', {
      headers: { 'X-NRCS-Client': 'web' }, data: { email: 'producer@akhbar.tv', password: DEMO_PASSWORD },
    });
    expect(response.ok()).toBe(true);
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    await page.goto('/');
    await page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ }).click();
    const dock = page.locator('.aiw-dock[aria-label="مساحة مساعد مدار"]');
    await dock.getByRole('button', { name: 'خيارات المحادثة' }).click();
    const model = dock.getByLabel('المزوّد والنموذج');
    const history = dock.getByRole('checkbox', { name: 'إرفاق آخر الرسائل' });
    const composer = dock.getByLabel('اكتب رسالتك');
    const review = page.getByRole('dialog', { name: /مراجعة الإرسال/ });
    const ask = async (text: string) => {
      await composer.fill(text);
      await dock.getByRole('button', { name: 'إرسال', exact: true }).click();
      await expect(review).toBeVisible();
      await expect(review).toContainText(text);
    };
    const approve = async (number: number) => {
      await review.getByRole('button', { name: 'تأكيد الإرسال' }).click();
      await expect(dock.getByText('الرد التجريبي ' + number, { exact: true })).toBeVisible();
      await expect(model).toBeEnabled();
    };
    return { page, dock, model, history, composer, review, ask, approve };
  }
  try {
    const first = await open(1440);
    const context = first.dock.getByRole('group', { name: 'خيارات الطلب التالي' });
    await expect(context).toContainText('بحث الويب متاح');
    await expect(context).toContainText('متابعة السياق متاحة');
    expect(calls).toEqual([]);
    await first.dock.getByRole('button', { name: 'إنشاء محادثة جديدة' }).click();
    await expect(first.model).toHaveValue('openai/' + alpha);
    await expect(first.dock.getByRole('checkbox', { name: 'بحث الويب لهذه الرسالة' })).toBeChecked();
    await first.ask(firstText);
    expect(calls).toEqual([]);
    await first.approve(1);
    await expect(first.dock.locator('.aiw-conversation-title h1')).toHaveText(firstText);
    const list = await (await first.page.request.get(base + '/threads')).json();
    expect(list.data).toHaveLength(1);
    expect(list.data[0].title).toBe(firstText);
    const id = list.data[0].id;

    const other = await open(390);
    const show = other.dock.getByRole('button', { name: 'عرض قائمة المحادثات' });
    if (await show.isVisible()) await show.click();
    await other.dock.getByRole('button', { name: list.data[0].title, exact: true }).click();
    await expect(other.dock.locator('.aiw-message-user').getByText(firstText, { exact: true })).toBeVisible();
    await expect(other.dock.getByText('الرد التجريبي 1', { exact: true })).toBeVisible();
    expect(calls).toHaveLength(1);
    const continuous = other.dock.getByRole('button', { name: 'متابعة سياق المحادثة', exact: true });
    await expect(continuous).toHaveAttribute('aria-pressed', 'true');
    await other.ask('اختصر ردك');
    await expect(other.review).toContainText('الرد التجريبي 1');
    await expect(other.review.getByRole('checkbox', { name: /تثبيت الموافقة/ })).toHaveCount(0);
    await other.review.getByRole('button', { name: 'إلغاء', exact: true }).click();
    expect(calls).toHaveLength(1);
    await continuous.click();
    await other.model.selectOption('openai/' + beta);
    await expect(other.history).not.toBeChecked();
    await other.history.check();
    await other.model.selectOption('openai/' + alpha);
    await expect(other.history).not.toBeChecked();
    await other.model.selectOption('openai/' + beta);
    await expect(other.history).not.toBeChecked();
    await other.history.check();
    await other.dock.getByTitle('تصغير', { exact: true }).click();
    await other.page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ }).click();
    await expect(other.history).not.toBeChecked();
    await other.ask(secondText);
    await expect(other.review).not.toContainText(firstText);
    await expect(other.review).not.toContainText('الرد التجريبي 1');
    await other.approve(2);
    expect(calls[1].model).toBe(beta);
    expect(calls[1].contents.join(' ')).not.toContain(firstText);
    expect(calls[1].contents.join(' ')).not.toContain('الرد التجريبي 1');
    expect(calls[1].contents.slice(1)).toEqual([secondText]);

    await other.history.check();
    await other.ask(thirdText);
    await expect(other.review).toContainText(firstText);
    await expect(other.review).toContainText('الرد التجريبي 2');
    await other.review.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(other.composer).toHaveValue(thirdText);
    await expect(other.history).not.toBeChecked();
    expect(calls).toHaveLength(2);
    await other.history.check();
    await other.ask(thirdText);
    await other.approve(3);
    await expect(other.history).not.toBeChecked();
    expect(calls[2].contents.slice(1)).toEqual([firstText, 'الرد التجريبي 1', secondText, 'الرد التجريبي 2', thirdText]);
    await first.page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(first.dock.getByText('الرد التجريبي 3', { exact: true })).toBeVisible();
    await expect(first.dock.locator('.aiw-reply-origin summary')).toHaveText([
      'openai · ' + alpha, 'openai · ' + beta, 'openai · ' + beta,
    ]);
    const turns = await (await first.page.request.get(base + '/threads/' + id + '/turns')).json();
    expect(turns.data.map((turn: { input: string }) => turn.input)).toEqual([firstText, secondText, thirdText]);
    expect(calls).toHaveLength(3);
    // A follow-up must reach the model with its antecedent, not just be visible in the UI.
    await expect(continuous).toHaveAttribute('aria-pressed', 'false');
    await continuous.click();
    const followUp = 'اختصر ردك الأخير إلى جملة';
    await other.ask(followUp);
    await expect(other.review).toContainText('الرد التجريبي 3');
    expect(calls).toHaveLength(3);
    await other.approve(4);
    expect(calls[3].contents.slice(-3)).toEqual([thirdText, 'الرد التجريبي 3', followUp]);
    await expect(continuous).toHaveAttribute('aria-pressed', 'true');
    await other.ask('حوّلها إلى عنوان');
    await expect(other.review).toContainText('الرد التجريبي 4');
    expect(calls).toHaveLength(4);
    await other.approve(5);
    await expect(other.composer).toHaveValue('');
    expect(calls[4].contents.slice(-3)).toEqual([followUp, 'الرد التجريبي 4', 'حوّلها إلى عنوان']);
    await other.model.selectOption('openai/' + alpha);
    await expect(continuous).toHaveAttribute('aria-pressed', 'true');
    await continuous.click();
    await expect(continuous).toHaveAttribute('aria-pressed', 'false');
    await other.ask('رسالة بلا سياق');
    await expect(other.review).not.toContainText('الرد التجريبي 5');
    await other.review.getByRole('button', { name: 'إلغاء', exact: true }).click();
    expect(calls).toHaveLength(5);
    await other.ask('سؤال بطيء');
    await other.review.getByRole('button', { name: 'تأكيد الإرسال' }).click();
    await expect.poll(() => calls.length).toBe(6);
    await other.composer.fill('متابعة كتبتها قبل اكتمال الرد');
    finishReply();
    await expect(other.dock.getByText('الرد التجريبي 6', { exact: true })).toBeVisible();
    await expect(other.model).toBeEnabled();
    await expect(other.composer).toHaveValue('متابعة كتبتها قبل اكتمال الرد');
    await other.dock.getByRole('button', { name: 'خيارات المحادثة' }).click();
    await continuous.click();
    for (const mode of ['الإعداد', 'الوضع الحر', 'الوضع الاستباقي']) {
      if (mode !== 'الإعداد') await other.dock.getByRole('button', { name: mode, exact: true }).click();
      await expect(other.dock.getByRole('button', { name: mode, exact: true })).toHaveAttribute('aria-pressed', 'true');
      const question = 'ما آخر أخبار اليوم؟ ' + mode;
      await other.ask(question);
      await expect(other.review).toContainText('بحث الويب الآن');
      await expect(other.review).not.toContainText('الرد التجريبي');
      const before = calls.length;
      await other.review.getByRole('button', { name: 'تأكيد الإرسال' }).click();
      await expect(other.composer).toHaveValue('');
      expect(calls).toHaveLength(before + 1);
      expect(webCalls.at(-1)?.slice(1)).toEqual([question]);
      await expect(other.dock.getByRole('link', { name: /مصدر تجريبي/ }).last()).toBeVisible();
      await expect(continuous).toHaveAttribute('aria-pressed', 'true');
    }
    expect(webCalls).toHaveLength(3);
    await other.composer.fill('موضوع أريد استقصاءه');
    await other.dock.getByRole('button', { name: 'بحث الويب الآن' }).click();
    await expect(other.review).toContainText('بحث الويب الآن');
    await other.review.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(other.composer).toHaveValue('موضوع أريد استقصاءه');
    await other.ask('اختصر الرد السابق');
    await expect(other.review).toContainText('الرد التجريبي 9');
    await other.review.getByRole('button', { name: 'إلغاء', exact: true }).click();
    expect(calls).toHaveLength(9);
    await other.dock.getByRole('button', { name: 'خيارات المحادثة' }).click();
    await other.ask('أكمل الحوار ضمن الجلسة');
    await other.review.getByRole('checkbox', { name: /موافقة واحدة للجلسة/ }).check();
    await other.approve(10);
    const background = async (prompt: string, n: number) => {
      await other.composer.fill(prompt);
      await other.dock.getByRole('button', { name: 'إرسال', exact: true }).click();
      await expect(other.dock).toContainText('التجريبي ' + n);
      await expect(other.composer).toHaveValue('');
      await expect(other.review).toBeHidden();
    };
    await background('اختصر ما سبق في سطر', 11);
    expect(calls[10].contents).toContain('الرد التجريبي 10');
    await background('ما آخر أخبار اليوم؟', 12);
    expect(webCalls.at(-1)?.slice(1)).toEqual(['ما آخر أخبار اليوم؟']);
    await first.ask('جهاز آخر');
    await first.review.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await other.dock.getByRole('button', { name: 'إلغاء موافقة الجلسة' }).click();
    await other.ask('أعد التأكيد بعد الإلغاء');
    await other.review.getByRole('checkbox', { name: /موافقة واحدة للجلسة/ }).check();
    await other.approve(13);
    const policyKey = 'integrations.aiWorkspace.localPolicy.v1';
    const policy = JSON.parse(db.getMeta(policyKey)!);
    policy.values.remote.allowSessionApproval = false;
    db.transaction(() => db.setMeta(policyKey, JSON.stringify({ ...policy, revision: randomUUID() })));
    await other.ask('بعد إيقاف المدير للموافقة');
    await expect(other.review.getByRole('checkbox', { name: /موافقة واحدة للجلسة/ })).toHaveCount(0);
    expect(calls).toHaveLength(13);
  } finally {
    finishReply();
    await Promise.all(devices.map(device => device.close()));
    await server.close();
    instance.close();
  }
});

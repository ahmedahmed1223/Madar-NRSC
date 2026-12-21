import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

async function mockFields(page: Page) {
  const requests: Record<string, unknown>[] = [];
  await page.route(/\/api\/v1\/ai\/status(?:\?.*)?$/, route => route.fulfill({ json: {
    defaultProvider: 'gemini', providers: [{ id: 'gemini', model: 'demo-only' }],
    featureProviders: { LOWER_THIRDS: { provider: 'openai', model: 'demo-news' }, HEADLINES: null },
    featurePolicyRevision: 'demo-policy',
  } }));
  await page.route('**/api/v1/ai/copilot', route => {
    const request = route.request().postDataJSON();
    requests.push(request);
    const type = request.mode;
    const data = type === 'QUESTIONS' ? { type, suggestions: [{ title: 'ما أبرز التحديات؟' }] }
      : type === 'LOWER_THIRDS' ? { type, breakingTicker: 'خ'.repeat(91), topicStraps: [{ headline: 'قمة اقتصادية' }] }
      : { type, anchorIntro: 'السطر الأول', voiceOver: ['السطر الثاني'] };
    return route.fulfill({ json: { data } });
  });
  return requests;
}

test('field cards respect routes, guard replacements, edit locally and undo with Ctrl+Z', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const requests = await mockFields(page);
    const writes: unknown[] = [];
    page.on('request', request => {
      if (request.url().endsWith('/api/v1/data/sync') && request.postDataJSON()?.ops?.some((op: { c: string }) => op.c === 'news')) writes.push(request.url());
    });
    await page.goto('/news/new');
    const title = page.locator('#news-headline-input');
    const ticker = page.locator('#news-short-title-input');
    await title.fill('العنوان الأصلي');
    await ticker.fill('الشريط الأصلي');
    await page.getByRole('button', { name: 'توليد سريع للكايران' }).click();
    const panel = page.getByRole('dialog', { name: 'المساعد التحريري الذكي لغرفة الأخبار' });
    const generate = panel.getByRole('button', { name: 'توليد سريع', exact: true });
    await panel.getByRole('button', { name: '/عناوين' }).click();
    await expect(generate).toBeDisabled();
    const input = panel.getByLabel('أمر تحرير سريع');
    await input.fill('/عاجل');
    await input.press('Enter');
    const sensitive = panel.getByRole('checkbox', { name: 'إبقاء المحتوى الحساس على هذا الجهاز' });
    await sensitive.check();
    await expect(generate).toBeDisabled();
    await sensitive.uncheck();
    expect(requests).toHaveLength(0);
    await generate.click();
    const apply = panel.getByRole('button', { name: 'اعتماد في الحقل' });
    await expect(apply).toBeDisabled();
    expect(requests[0]).toMatchObject({ mode: 'LOWER_THIRDS', provider: 'openai', featurePolicyRevision: 'demo-policy' });
    await panel.getByRole('button', { name: 'تعديل', exact: true }).click();
    await panel.getByLabel(/تعديل مقترح/).fill('عاجل من المحطة');
    await apply.click();
    await expect(ticker).toHaveValue('الشريط الأصلي');
    await panel.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await title.fill('تغيير قبل الاعتماد');
    await expect(apply).toBeDisabled();
    await panel.getByRole('button', { name: 'إعادة التوليد' }).click();
    await panel.getByRole('button', { name: 'تعديل', exact: true }).click();
    await panel.getByLabel(/تعديل مقترح/).fill('عاجل من المحطة');
    await apply.click();
    await panel.getByRole('button', { name: 'تأكيد الاستبدال' }).click();
    await expect(ticker).toHaveValue('عاجل من المحطة');
    await expect(title).toHaveValue('تغيير قبل الاعتماد');
    await page.keyboard.press('Control+z');
    await expect(ticker).toHaveValue('الشريط الأصلي');
    expect(writes).toHaveLength(0);
    expect(requests).toHaveLength(2);
  } finally { await close(); }
});

test('story duration and the edited script target the open draft only', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const requests = await mockFields(page);
    await page.goto('/bulletins/bul-demo-main');
    await page.getByRole('button', { name: 'مساعد القصة: القمة الاقتصادية' }).click();
    const panel = page.getByRole('dialog', { name: 'مساعد نص المذيع' });
    await panel.getByRole('button', { name: '/اختصار-للهواء' }).click();
    await panel.getByLabel('مدة القراءة المطلوبة بالثواني').fill('39');
    await panel.getByRole('button', { name: 'توليد سريع', exact: true }).click();
    await panel.getByRole('button', { name: 'اعتماد في الحقل' }).click();
    expect(requests[0]).toMatchObject({ mode: 'BROADCAST_FORMAT', targetSeconds: 39, workspace: 'newsroom' });
    await panel.getByRole('button', { name: 'تأكيد الاستبدال' }).click();
    await expect(page.locator('#story-script')).toHaveValue('السطر الأول\nالسطر الثاني');
    await page.getByRole('button', { name: /تراجع Ctrl/ }).click();
    await expect(page.locator('#story-script')).not.toHaveValue('السطر الأول\nالسطر الثاني');
  } finally { await close(); }
});

test('a guest question opens a local editable draft on a narrow screen', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'producer@akhbar.tv', { serviceWorkers: 'block', viewport: { width: 320, height: 640 } });
  try {
    const requests = await mockFields(page);
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    await page.goto('/episodes/' + collections.episodes[0].id);
    await page.getByRole('button', { name: /أسئلة الحوارات/ }).click();
    await page.getByRole('button', { name: 'اقتراح أسئلة وأفكار' }).click();
    const panel = page.getByRole('dialog', { name: 'المساعد الذكي لإعداد الحلقة' });
    await panel.getByRole('button', { name: '/أسئلة-ضيف' }).click();
    await panel.getByLabel('موجز الموضوع للمساعد').fill('المحور والضيف');
    await panel.getByRole('button', { name: 'توليد سريع', exact: true }).click();
    await panel.getByRole('button', { name: 'اعتماد في الحقل' }).click();
    expect(requests[0]).toMatchObject({ mode: 'QUESTIONS', content: 'المحور والضيف', workspace: 'programmes' });
    await expect(page.getByRole('textbox', { name: /نص السؤال/ })).toHaveValue('ما أبرز التحديات؟');
    await page.getByRole('button', { name: 'توليد سريع لأسئلة الضيف' }).click();
    await expect(panel.getByRole('button', { name: '/أسئلة-ضيف', pressed: true })).toBeVisible();
    expect(requests).toHaveLength(1);
  } finally { await close(); }
});

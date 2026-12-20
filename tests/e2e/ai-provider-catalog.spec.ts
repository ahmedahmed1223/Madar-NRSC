import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const endpoint = '/api/v1/admin/ai/providers';
const title = 'مزوّدو الذكاء الاصطناعي';
const profileId = '00000000-0000-4000-8000-000000000001';
const siblingId = '00000000-0000-4000-8000-000000000002';

test('admin reviews exact provider metadata and refreshes after a conflicting revocation', async ({ browser }, info) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    let revision = 1;
    let revoked = false;
    let reads = 0;
    let attemptedOpenAiChecks = 0;
    const version = () => String(revision).repeat(64);
    const profile = () => ({
      id: profileId, provider: 'openai',name:'مرجع OpenAI',purpose:'copilot',scopes:['newsroom','programmes'], revision, state: revoked ? 'revoked' : 'active', updatedAt: '2026-11-20T12:00:00.000Z',
      syntheticSecret: 'private-browser-canary',
    });
    const sibling = { id: siblingId, provider: 'gemini',name:'مرجع Gemini',purpose:'copilot',scopes:['newsroom'], revision: 1, state: 'active', updatedAt: '2026-11-20T12:00:00.000Z' };
    const expiresAt = Date.now() + 120_000;
    const proof = 'c'.repeat(64);
    const fingerprint = 'a'.repeat(64);
    const payloads: unknown[] = [];
    await page.route('**/api/v1/admin/runtime', async route => {
      const response = await route.fetch();
      const json = await response.json();
      json.data.aiProviderCatalogAvailable = true;
      return route.fulfill({ response, json });
    });
    await page.route('**' + endpoint, route => {
      reads++;
      return route.fulfill({ json: { success: true, data: {
        version: version(), defaultProvider: 'openai', storageEncryption: 'configured', managedCredentialsEnabled: false,selected:{},
        providers: [
          { id: 'openai', kind: 'hosted', adapter: 'existing', credentialSource: 'server-environment', state: 'configured-unverified' },
          { id: 'gemini', kind: 'hosted', adapter: 'existing', credentialSource: 'none', state: 'not-configured' },
          { id: 'openrouter', kind: 'hosted', adapter: 'existing', credentialSource: 'none', state: 'not-configured' },
        ],
        profiles: [profile(), sibling],
      } } });
    });
    await page.route('**' + endpoint + '/preview-revocation', route => {
      expect(route.request().postDataJSON()).toEqual({ profileId, expectedVersion: version() });
      return route.fulfill({ json: { success: true, data: {
        action: 'revoke', version: version(), fingerprint, profile: profile(), review: { expiresAt, proof }, managedCredentialsEnabled: false,
      } } });
    });
    await page.route('**' + endpoint + '/apply-revocation', route => {
      const request = route.request();
      expect(request.headers()['x-nrcs-client']).toBe('web');
      payloads.push(request.postDataJSON());
      if (revision++ === 1) return route.fulfill({ status: 409, json: {
        success: false, code: 'AI_PROVIDER_VERSION_CHANGED', error: 'private-browser-canary',
      } });
      revoked = true;
      return route.fulfill({ json: { success: true, data: {
        action: 'revoke', version: version(), profile: profile(), managedCredentialsEnabled: false,
      } } });
    });
    await page.route('**' + endpoint + '/openai/check', route => { attemptedOpenAiChecks++; return route.abort(); });

    await page.goto('/settings/ai');
    const panel = page.getByRole('region', { name: title });
    const reference = panel.getByRole('listitem').filter({ hasText: profileId });
    const previewButton = reference.getByRole('button', { name: 'مراجعة الإبطال' });
    const dialog = page.getByRole('dialog', { name: 'مراجعة إبطال المرجع' });
    await expect(panel.getByText('مُعدّ على الخادم · الاتصال غير متحقق')).toBeVisible();
    await page.getByRole('navigation', { name: 'الانتقال داخل القسم' }).getByRole('button', { name: title }).click();
    await expect(page.locator('#settings-panel-ai-providers')).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await previewButton.focus();
    await page.keyboard.press('Space');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'إلغاء' })).toBeFocused();
    await expect(dialog.getByText(profileId)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(previewButton).toBeFocused();
    expect(payloads).toHaveLength(0);

    await previewButton.click();
    await dialog.screenshot({ path: info.outputPath('provider-revocation-review-390.png') });
    await dialog.getByRole('button', { name: 'تأكيد الإبطال' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(panel.getByRole('alert')).toContainText('تغيّر سجل المراجع');
    await expect(previewButton).toBeEnabled();
    expect(reads).toBe(2);
    expect(payloads).toEqual([{ profileId, expectedVersion: '1'.repeat(64), fingerprint, review: { expiresAt, proof } }]);

    await previewButton.click();
    await expect(dialog.getByText('٢', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'تأكيد الإبطال' }).click();
    await expect(panel.getByRole('status')).toContainText('أُبطل مرجع الاتصال');
    await expect(reference.getByText('مُبطل', { exact: true })).toBeVisible();
    await expect(previewButton).toHaveCount(0);
    await expect(panel.getByRole('listitem').filter({ hasText: siblingId }).getByRole('button', { name: 'مراجعة الإبطال' })).toBeEnabled();
    expect(payloads).toEqual([
      { profileId, expectedVersion: '1'.repeat(64), fingerprint, review: { expiresAt, proof } },
      { profileId, expectedVersion: '2'.repeat(64), fingerprint, review: { expiresAt, proof } },
    ]);
    await expect(panel).not.toContainText('private-browser-canary');
    await expect(panel).not.toContainText(proof);
    expect(attemptedOpenAiChecks).toBe(0);
    await page.setViewportSize({ width: 1440, height: 900 });
    await panel.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('provider-catalog-1440.png') });
  } finally { await close(); }
});

test('producer has no provider controls or catalog requests', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'producer@akhbar.tv', { serviceWorkers: 'block' });
  try {
    let requests = 0;
    await page.route('**' + endpoint + '**', route => { requests++; return route.abort(); });
    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: 'هذه الصفحة ليست ضمن صفحات دورك' })).toBeVisible();
    await expect(page.getByRole('region', { name: title })).toHaveCount(0);
    expect((await page.request.get('/api/v1/admin/runtime')).status()).toBe(403);
    expect(requests).toBe(0);
  } finally { await close(); }
});

test('the real server advertises the admin catalog only when enabled', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const flag = process.env.AI_PROVIDER_CATALOG_ENABLED;
    const advertised = flag === undefined || flag === '' || ['1','true','yes','on'].includes(flag.toLowerCase());
    const responses: number[] = [];
    page.on('response', response => {
      if (new URL(response.url()).pathname === endpoint) responses.push(response.status());
    });
    await page.goto('/settings');
    await expect(page.getByText('كوكي الاتصال الآمن')).toBeVisible();
    await page.getByRole('button', { name: 'إدارة الذكاء الاصطناعي', exact: true }).click();
    const panel = page.getByRole('region', { name: title });
    if (advertised) {
      await expect(panel.getByRole('list', { name: 'إعداد المزوّدين' }).getByText('OpenRouter', { exact: true })).toBeVisible();
      await expect(panel.getByText('لا توجد مراجع اتصال محفوظة.')).toBeVisible();
      await expect(panel.getByRole('button', { name: 'مراجعة الإبطال' })).toHaveCount(0);
      expect(responses).toEqual([200]);
    } else {
      await expect(panel).toHaveCount(0);
      expect(responses).toEqual([]);
    }
  } finally { await close(); }
});

test('admin creates and replaces a credential using the local encrypted vault', async ({ browser }, info) => {
  test.skip(process.env.E2E_AI_VAULT_WRITE !== 'true', 'Requires the isolated encrypted browser fixture.');
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const initialSecret = 'synthetic-browser-initial-credential';
    const replacement = 'synthetic-browser-replacement-credential';
    const previewRequests: unknown[] = [];
    const applyRequests: { action: string; secret: string }[] = [];
    page.on('request', request => {
      const resource = new URL(request.url()).pathname;
      if (resource === endpoint + '/preview-credential') previewRequests.push(request.postDataJSON());
      if (resource === endpoint + '/apply-credential') applyRequests.push(request.postDataJSON());
    });
    let providerChecks = 0;
    await page.route('**' + endpoint + '/openai/check', route => { providerChecks++; return route.abort(); });

    await page.goto('/settings/ai');
    const panel = page.getByRole('region', { name: title });
    await panel.getByLabel('مزوّد المرجع الجديد').selectOption('openrouter');
    await panel.getByRole('button', { name: 'إضافة مفتاح API' }).click();
    const review = page.getByRole('dialog', { name: 'مراجعة إضافة مرجع' });
    const input = review.getByLabel('مفتاح الاتصال الجديد');
    await expect(input).toHaveAttribute('type', 'password');
    await expect(input).toHaveValue('');
    await input.fill(initialSecret);
    await review.getByRole('button', { name: 'حفظ المرجع' }).click();
    await expect(panel.getByRole('status')).toContainText('حُفظ مرجع الاتصال');

    const references = panel.getByRole('list', { name: 'مراجع الاتصال المحفوظة' });
    const target = references.getByRole('listitem').filter({ hasText: 'OpenRouter' });
    await expect(target).toContainText('الإصدار ١');
    await target.getByRole('button', { name: 'مراجعة الاستبدال' }).click();
    const rotation = page.getByRole('dialog', { name: 'مراجعة استبدال المفتاح' });
    const newInput = rotation.getByLabel('مفتاح الاتصال الجديد');
    await expect(newInput).toHaveValue('');
    await rotation.screenshot({ path: info.outputPath('provider-key-replacement-390.png') });
    await newInput.fill(replacement);
    await page.keyboard.press('Escape');
    await expect(rotation).toHaveCount(0);
    expect(applyRequests).toHaveLength(1);

    await target.getByRole('button', { name: 'مراجعة الاستبدال' }).click();
    await expect(newInput).toHaveValue('');
    await newInput.fill(replacement);
    await rotation.getByRole('button', { name: 'تأكيد الاستبدال' }).click();
    await expect(panel.getByRole('status')).toContainText('استُبدل مفتاح مرجع الاتصال');
    await expect(target).toContainText('الإصدار ٢');
    await expect(panel).not.toContainText(/synthetic-browser/);
    expect(previewRequests).toHaveLength(3);
    for (const request of previewRequests) expect(request).not.toHaveProperty('secret');
    expect(applyRequests.map(({ action, secret }) => ({ action, secret }))).toEqual([
      { action: 'create', secret: initialSecret }, { action: 'rotate', secret: replacement },
    ]);
    expect(providerChecks).toBe(0);
    const listed = await page.request.get(endpoint);
    expect(listed.status()).toBe(200);
    expect(await listed.text()).not.toContain('synthetic-browser');
  } finally { await close(); }
});

test('editing a selected credential leaves the create form inactive and guards changes on section switches', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    await page.route('**/api/v1/admin/runtime', async route => {
      const response = await route.fetch();
      const json = await response.json();
      json.data.aiProviderCatalogAvailable = true;
      await route.fulfill({ response, json });
    });
    await page.route('**' + endpoint, route => route.fulfill({ json: { success: true, data: {
      version: 'd'.repeat(64), defaultProvider: 'openai', storageEncryption: 'configured', managedCredentialsEnabled: true,
      selected: { 'openai:copilot': profileId },
      providers: [{ id: 'openai', state: 'vault-selected' }],
      profiles: [{
        id: profileId, provider: 'openai', name: 'المرجع المحدد',
        purpose: 'copilot', scopes: ['newsroom'], revision: 1, state: 'active', updatedAt: '2026-11-20T12:00:00.000Z',
      }],
    } } }));
    await page.goto('/settings/ai');
    const panel = page.getByRole('region', { name: title });
    const creationName = panel.getByLabel('اسم واضح للمرجع');
    const creationActivation = panel.getByRole('checkbox', { name: 'تفعيل هذا المرجع بعد الحفظ' });
    const profile = panel.getByRole('listitem').filter({ hasText: profileId });
    await profile.getByRole('button', { name: 'تعديل الاسم والنطاق' }).click();
    await expect(profile.getByRole('checkbox', { name: 'تفعيل لهذا الاستخدام' })).toBeChecked();
    await expect(creationActivation).not.toBeChecked();
    await expect(creationName).toHaveValue('');
    const editedName = profile.getByLabel('اسم المرجع', { exact: true });
    await editedName.fill('تعديل لم يُحفظ');
    await creationName.fill('مسودة مرجع جديد');
    await expect(editedName).toHaveValue('تعديل لم يُحفظ');

    await page.getByLabel('قسم الإعدادات').selectOption('system');
    const discard = page.getByRole('alertdialog', { name: 'تغييرات غير محفوظة' });
    await discard.getByRole('button', { name: 'البقاء في القسم' }).click();
    await expect(editedName).toHaveValue('تعديل لم يُحفظ');
    await expect(creationName).toHaveValue('مسودة مرجع جديد');

    await page.getByLabel('قسم الإعدادات').selectOption('system');
    await discard.getByRole('button', { name: 'تجاهل التغييرات' }).click();
    await expect(panel).toHaveCount(0);
    await page.getByLabel('قسم الإعدادات').selectOption('ai');
    await expect(creationName).toHaveValue('');
    await expect(creationActivation).not.toBeChecked();
    await expect(editedName).toHaveCount(0);
  } finally { await close(); }
});

test('model discovery waits for admin confirmation and selection only changes the draft', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  let reads = 0;
  let saves = 0;
  try {
    await page.route('**/api/v1/admin/ai/service-settings', async route => {
      if (route.request().method() === 'PUT') { saves++; return route.abort(); }
      const response = await route.fetch();
      const json = await response.json();
      json.data.values.checks.openai = true;
      return route.fulfill({ response, json });
    });
    await page.route('**' + endpoint + '/openai/models-review', route => route.fulfill({ json: {
      success: true, data: { provider: 'openai', capability: 'model-directory', profile: null, review: null },
    } }));
    await page.route('**' + endpoint + '/openai/models', route => {
      reads++;
      return route.fulfill({ json: {
        success: true, data: { provider: 'openai', state: 'available', partial: false, models: [{ id: 'gpt-directory-model' }] },
      } });
    });
    await page.goto('/settings/ai');
    const launch = page.getByRole('button', { name: 'استعراض نماذج OpenAI' });
    await expect(launch).toBeVisible();
    expect(reads).toBe(0);
    await launch.click();
    const review = page.getByRole('dialog', { name: 'مراجعة استعراض نماذج OpenAI' });
    await expect(review).toBeVisible();
    expect(reads).toBe(0);
    await review.getByRole('button', { name: 'تحميل النماذج' }).click();
    await page.getByLabel('اختر من نماذج OpenAI').selectOption('gpt-directory-model');
    await expect(page.getByLabel('نموذج OpenAI', { exact: true })).toHaveValue('gpt-directory-model');
    expect(reads).toBe(1);
    expect(saves).toBe(0);
    await page.getByRole('button', { name: 'إلغاء التعديلات', exact: true }).click();
    await expect(page.getByLabel('نموذج OpenAI', { exact: true })).not.toHaveValue('gpt-directory-model');
  } finally { await close(); }
});

test('admin saves and reloads AI service policy on the real isolated server without a provider request', async ({ browser }, info) => {
  test.skip(process.env.E2E_EXTERNAL_SERVER !== 'true' || !process.env.E2E_TEST_DATA_DIR, 'Requires the per-file isolated fixture.');
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const service = '/api/v1/admin/ai/service-settings';
  const originalResponse = await page.request.get(service);
  expect(originalResponse.ok()).toBe(true);
  const original = (await originalResponse.json()).data;
  let outbound = 0;
  await page.route('**/api/v1/ai/copilot', route => { outbound++; return route.abort(); });
  await page.route('**/api/v1/admin/ai/providers/*/check', route => { outbound++; return route.abort(); });
  try {
    await page.goto('/settings/ai');
    const panel = page.getByRole('region', { name: 'إعدادات خدمة الذكاء الاصطناعي' });
    const generation = panel.getByRole('checkbox', { name: 'السماح بطلبات التوليد' });
    await expect(generation).toBeVisible();
    await expect(generation).toBeChecked({ checked: original.values.generationEnabled });
    await generation.setChecked(!original.values.generationEnabled);
    const routing = panel.getByRole('region', { name: 'المزوّد والنموذج لكل ميزة' });
    await routing.getByText('الأخبار', { exact: true }).click();
    await routing.getByLabel('مزوّد الأخبار · التدقيق', { exact: true }).selectOption('openai');
    await routing.getByLabel('نموذج الأخبار · التدقيق', { exact: true }).fill('gpt-fixture');
    const budget = panel.getByRole('region', { name: 'ميزانية الإنفاق بالدولار' });
    await budget.getByLabel('الحد اليومي').fill('5.50');
    await budget.getByLabel('الحد اليومي').blur();
    const reviewButton = panel.getByRole('button', { name: 'مراجعة إعدادات الخدمة' });
    await expect(reviewButton).toBeInViewport({ ratio: 0.95 });
    const notes = page.getByRole('complementary', { name: 'ملصقاتي' }).getByRole('button', { name: 'ملاحظاتي' });
    const notesBox = await notes.boundingBox();
    const reviewBox = await reviewButton.boundingBox();
    expect(notesBox).not.toBeNull();
    expect(reviewBox).not.toBeNull();
    // Notes are docked in the header, clear of the bottom review controls.
    await expect(page.locator('.workspace-topbar .pinned-notes-dock')).toBeVisible();
    expect(reviewBox!.y).toBeGreaterThanOrEqual(notesBox!.y + notesBox!.height);
    await notes.click({ trial: true });
    await reviewButton.click({ trial: true });
    await page.screenshot({ path: info.outputPath('ai-policy-sticky-390.png') });
    await page.setViewportSize({ width: 1440, height: 900 });
    await budget.scrollIntoViewIfNeeded();
    await expect(reviewButton).toBeInViewport({ ratio: 0.95 });
    await page.screenshot({ path: info.outputPath('ai-policy-sticky-1440.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await reviewButton.click();
    await expect(panel.getByRole('group', { name: 'تأكيد إعدادات الخدمة' })).toBeVisible();
    await panel.getByRole('button', { name: 'إلغاء المراجعة' }).click();
    expect((await (await page.request.get(service)).json()).data.version).toBe(original.version);
    await panel.getByRole('button', { name: 'مراجعة إعدادات الخدمة' }).click();
    await panel.getByRole('button', { name: 'تأكيد حفظ إعدادات الخدمة' }).click();
    await expect(panel.getByRole('status').filter({ hasText: 'حُفظت إعدادات الخدمة' })).toBeVisible();
    const saved = (await (await page.request.get(service)).json()).data;
    expect(saved.values).toEqual({
      ...original.values, generationEnabled: !original.values.generationEnabled,
      featureRoutes: {
        ...original.values.featureRoutes,
        newsroom: { ...original.values.featureRoutes.newsroom, PROOFREAD: { provider: 'openai', model: 'gpt-fixture' } },
      },
      monetaryBudgets: { USD: { ...original.values.monetaryBudgets.USD, daily: '5.50' } },
    });
    expect(saved.version).not.toBe(original.version);
    await page.reload();
    await expect(generation).toBeChecked({ checked: !original.values.generationEnabled });
    await expect(budget.getByLabel('الحد اليومي')).toHaveValue('5.50');
    await routing.getByText('الأخبار', { exact: true }).click();
    await expect(routing.getByLabel('نموذج الأخبار · التدقيق', { exact: true })).toHaveValue('gpt-fixture');
    await routing.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('ai-policy-390.png') });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(outbound).toBe(0);
  } finally {
    try {
      const current = (await (await page.request.get(service)).json()).data;
      if (JSON.stringify(current.values) !== JSON.stringify(original.values)) {
        const restored = await page.request.put(service, { headers: { 'X-NRCS-Client': 'web' }, data: { expectedVersion: current.version, values: original.values } });
        expect(restored.ok()).toBe(true);
      }
    } finally { await close(); }
  }
});

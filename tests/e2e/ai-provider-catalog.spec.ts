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
      id: profileId, provider: 'openai', revision, state: revoked ? 'revoked' : 'active', updatedAt: '2026-11-20T12:00:00.000Z',
      syntheticSecret: 'private-browser-canary',
    });
    const sibling = { id: siblingId, provider: 'gemini', revision: 1, state: 'active', updatedAt: '2026-11-20T12:00:00.000Z' };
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
        version: version(), defaultProvider: 'openai', storageEncryption: 'configured', managedCredentialsEnabled: false,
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

    await page.goto('/settings');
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
    const advertised = process.env.AI_PROVIDER_CATALOG_ENABLED === 'true';
    const responses: number[] = [];
    page.on('response', response => {
      if (new URL(response.url()).pathname === endpoint) responses.push(response.status());
    });
    await page.goto('/settings');
    await expect(page.getByText('كوكي الاتصال الآمن')).toBeVisible();
    const panel = page.getByRole('region', { name: title });
    if (advertised) {
      await expect(panel.getByText('OpenRouter', { exact: true })).toBeVisible();
      await expect(panel.getByText('لا توجد مراجع اتصال محفوظة.')).toBeVisible();
      await expect(panel.getByRole('button', { name: 'مراجعة الإبطال' })).toHaveCount(0);
      expect(responses).toEqual([200]);
    } else {
      await expect(panel).toHaveCount(0);
      expect(responses).toEqual([]);
    }
  } finally { await close(); }
});

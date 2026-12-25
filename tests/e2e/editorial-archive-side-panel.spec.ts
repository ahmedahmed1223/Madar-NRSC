import { expect, test } from '@playwright/test';
import { DEMO_PASSWORD, signIn } from './helpers';

for (const { width, style } of [{ width: 1440, style: 'modern' }, { width: 390, style: 'modern' }, { width: 390, style: 'midone' }]) {
  test(`W02 archive preserves the news draft and filters at ${width}px in ${style}`, async ({ browser }) => {
    const session = await signIn(browser, 'admin@akhbar.tv', { viewport: { width, height: 900 }, serviceWorkers: 'block', beforeNavigate: async page => {
      await page.addInitScript(value => localStorage.setItem('nrcs-ui-style', value), style);
    } });
    await expect(session.page.locator('html')).toHaveAttribute('data-ui-style', style);
    const { page } = session;
    const name = 'مادة أرشيف اصطناعية للمراجعة';
    const headline = 'عنوان خبر لم يُحفظ بعد';
    const text = 'متن الخبر يبقى أثناء مراجعة المادة';
    const fixture = { materialId: 'w02-fixture', title: name, state: 'archived', canPlay: true, canThumbnail: false, mediaKind: 'video', summary: 'وصف المادة الاصطناعية' };
    let requests = 0;
    let streamRequests = 0;
    const archiveWrites: string[] = [];
    try {
      await page.route('**/api/v1/media-archive/**', async route => {
        const path = new URL(route.request().url()).pathname;
        requests++;
        if (!['GET', 'HEAD'].includes(route.request().method())) archiveWrites.push(route.request().method() + ' ' + path);
        if (path.endsWith('/capabilities')) return route.fulfill({ json: { enabled: true, play: true } });
        if (path.endsWith('/facets')) return route.fulfill({ json: { categories: [], tags: [], types: [] } });
        if (path.endsWith('/materials')) return route.fulfill({ json: { items: [fixture], total: 1, nextCursor: null } });
        if (path.endsWith('/materials/w02-fixture')) return route.fulfill({ json: fixture });
        if (path.endsWith('/stream')) { streamRequests++; return route.fulfill({ status: 404, body: '' }); }
        return route.fulfill({ status: 404, json: {} });
      });
      await page.goto('/news/new');
      const title = page.getByPlaceholder('اكتب عنواناً جذاباً ودقيقاً يصف جوهر الحدث...');
      const body = page.locator('#news-body-editor').getByRole('textbox');
      const archiveLabel = style === 'midone' ? 'بحث في الأرشيف' : 'أرشيف الخبر';
      const toggle = page.getByRole('button', { name: archiveLabel, exact: true });
      const panel = page.getByRole('region', { name: archiveLabel, exact: true });
      if (style === 'midone') await expect(page.getByRole('button', { name: 'أرشيف الخبر', exact: true })).toHaveCount(0);
      await title.fill(headline);
      await body.fill(text);
      expect(requests).toBe(0);
      await toggle.press('Enter', { timeout: 5_000 });
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      const small = panel.getByRole('radio', { name: 'أضيق' });
      const wide = panel.getByRole('radio', { name: 'أوسع' });
      const status = panel.getByRole('combobox', { name: 'حالة المادة' });
      await status.selectOption('archived');

      if (width >= 1440) {
        await small.focus();
        const smallBox = await panel.boundingBox();
        await small.press('ArrowLeft');
        await expect(wide).toBeChecked();
        await expect(wide).toBeFocused();
        await expect.poll(async () => (await panel.boundingBox())?.width ?? 0).toBeGreaterThan(smallBox?.width ?? 0);
        const draftBox = await title.boundingBox();
        const archiveBox = await panel.boundingBox();
        expect(draftBox!.x).toBeGreaterThan(archiveBox!.x + archiveBox!.width - 3);
      }
      await panel.getByRole('button', { name: 'التفاصيل والمعاينة', exact: true }).press('Enter');
      await expect(panel.getByText(fixture.summary, { exact: true })).toBeVisible();
      const explicit = panel.getByRole('button', { name: 'تحميل معاينة الفيديو', exact: true });
      await expect(explicit).toBeVisible();
      await expect(panel.locator('video')).toHaveCount(0);
      expect(streamRequests).toBe(0);
      await explicit.press('Escape');
      await expect(toggle).toBeFocused();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(panel).toHaveCount(0);
      await expect(title).toHaveValue(headline);
      await expect(body).toHaveText(text);
      await toggle.press('Enter');
      await expect(status).toHaveValue('archived');
      await expect(panel.getByText(fixture.summary, { exact: true })).toBeVisible();
      expect(streamRequests).toBe(0);
      const requested = page.waitForRequest(req => new URL(req.url()).pathname.endsWith('/materials/w02-fixture/stream'));
      await explicit.press('Enter');
      await requested;
      await expect(panel.locator('video')).toHaveCount(1);
      await expect(panel.getByRole('button', { name: 'إيقاف المعاينة', exact: true })).toBeFocused();
      await toggle.press('Enter');
      await expect(page.locator('video')).toHaveCount(0);
      await expect(title).toHaveValue(headline);
      await expect(body).toHaveText(text);
      await expect(page).toHaveURL(/\/news\/new$/);
      const beforeReopen = streamRequests;
      await toggle.press('Enter');
      await expect(explicit).toBeVisible();
      await expect(status).toHaveValue('archived');
      await expect(panel.locator('video')).toHaveCount(0);
      expect(streamRequests).toBe(beforeReopen);
      expect(archiveWrites).toEqual([]);
      expect(session.errors).toEqual([]);
    } finally {
      await page.context().close();
    }
  });
}

test('W02 keeps the news editor available without advertising an unauthorized archive', async ({ browser, request, playwright, baseURL }) => {
  const endpoint = '/api/v1/admin/permissions';
  const email = 'editor@akhbar.tv';
  const headers = { 'X-NRCS-Client': 'web' };
  const login = await request.post('/api/v1/auth/login', { headers, data: { email: 'admin@akhbar.tv', password: DEMO_PASSWORD } });
  expect(login.ok()).toBe(true);
  const read = async () => {
    const response = await request.get(endpoint);
    expect(response.ok()).toBe(true);
    return (await response.json()).data as { version: string; users: { id: string; customPermissions?: string[] }[] };
  };
  const actor = await playwright.request.newContext({ baseURL });
  let actorId: string;
  try {
    const signedIn = await actor.post('/api/v1/auth/login', { headers, data: { email, password: DEMO_PASSWORD } });
    expect(signedIn.ok()).toBe(true);
    const me = await actor.get('/api/v1/auth/me');
    expect(me.ok()).toBe(true);
    actorId = (await me.json()).user.id;
  } finally { await actor.dispose(); }
  const original = await read();
  const editor = original.users.find(user => user.id === actorId);
  expect(editor).toBeTruthy();
  if (!editor) throw new Error('The isolated newsroom fixture did not provide its demo editor.');
  const permissions = editor.customPermissions ?? [];
  const save = async (version: string, codes: string[]) => {
    const response = await request.put(endpoint, { headers, data: { version, kind: 'user', id: editor.id, permissions: codes } });
    expect(response.ok()).toBe(true);
  };
  await save(original.version, [...permissions.filter(code => code !== 'media.view' && code !== '!media.view'), '!media.view']);
  try {
    const { page } = await signIn(browser, email, { serviceWorkers: 'block' });
    try {
      const archiveRequests: string[] = [];
      page.on('request', req => {
        if (new URL(req.url()).pathname.startsWith('/api/v1/media-archive/')) archiveRequests.push(req.url());
      });
      await page.goto('/news/new');
      const title = page.getByPlaceholder('اكتب عنواناً جذاباً ودقيقاً يصف جوهر الحدث...');
      await expect(title).toBeEditable();
      await expect(page.getByRole('button', { name: 'أرشيف الخبر', exact: true })).toHaveCount(0);
      expect(archiveRequests).toEqual([]);
      expect((await page.request.get('/api/v1/media-archive/capabilities')).status()).toBe(403);
    } finally { await page.context().close(); }
  } finally {
    await save((await read()).version, permissions);
  }
});

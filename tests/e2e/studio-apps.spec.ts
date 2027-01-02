import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { DEMO_PASSWORD, signIn } from './helpers';
import { expectTextContrast } from './theme-contrast';

const title = 'تطبيقات الاستوديو';
const catalog = JSON.parse(readFileSync('tools/studio-installer/catalogs/10.11.1.json', 'utf8'));
const packages = Object.fromEntries(catalog.packages.map(({app, url}) => [app, url]));
const release = new URL('./', packages.Playout).href;
const setup = release + 'MadarStudioSetup-Windows-x64.exe';
const apps = [
  ['تشغيل المواد', 'MadarPlayout.exe', packages.Playout],
  ['كنترول الجرافيك', 'MadarGraphics.exe', '/api/v1/graphics-control/ograf/installer'],
  ['ملقّن مدار', 'MadarPrompter.exe', '/prompter/index.html?install=1'],
] as const;
let admin: string;
const limited = 'reporter@akhbar.tv';

// Provision an independent station user in the disposable database. The shared
// demo accounts keep their original roles, home stations and permissions.
test.beforeAll(async ({ request, baseURL }) => {
  expect(['localhost', '127.0.0.1']).toContain(new URL(baseURL!).hostname);
  admin = `studio-${randomUUID()}@example.invalid`;
  const headers = { 'X-NRCS-Client': 'web' };
  const login = (email: string, password: string) => request.post('/api/v1/auth/login', { headers, data: { email, password } });
  expect((await login('admin@akhbar.tv', DEMO_PASSWORD)).ok()).toBe(true);
  const currentPassword = 'StudioQa2026!' + randomUUID();
  const creation = await request.post('/api/v1/users', { headers, data: {
    user: { email: admin, fullName: 'مدير اختبار الاستوديو', role: 'ADMIN', stationId: 'gaza', departmentId: 'newsroom' },
    password: currentPassword,
  } });
  expect(creation.status()).toBe(201);
  expect((await login(admin, currentPassword)).ok()).toBe(true);
  const changed = await request.post('/api/v1/auth/change-password', {
    headers, data: { currentPassword, newPassword: DEMO_PASSWORD },
  });
  expect(changed.ok()).toBe(true);
});

async function guardDownloads(page: Page, attempted: string[]) {
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url());
    if (!['localhost', '127.0.0.1'].includes(url.hostname) || /\.(exe|zip)$|\/ograf\/installer$/i.test(url.pathname)) {
      attempted.push(url.pathname);
      return route.abort();
    }
    return route.continue();
  });
}

async function fits(target: Locator, width: number, interactive = true) {
  await expect(target).toBeVisible();
  const box = (await target.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(-1);
  expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
  if (interactive && width <= 390) expect(box.height).toBeGreaterThanOrEqual(44);
}

for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 844 }, { width: 320, height: 740 }]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`studio apps open from the air section with local instructions at ${viewport.width}px in ${theme}`, async ({ browser }, info) => {
      const attempted: string[] = [];
      const { page, close, errors } = await signIn(browser, admin, {
        viewport, serviceWorkers: 'block',
        beforeNavigate: async page => {
          await guardDownloads(page, attempted);
          await page.addInitScript(theme => {
            localStorage.setItem('nrcs-theme', theme);
            Object.defineProperty(navigator, 'clipboard', { value: {
              writeText: async (value: string) => { document.body.dataset.copiedOrigin = value; },
            } });
          }, theme);
        },
      });
      try {
        const nav = page.locator('#workspace-navigation');
        if (await nav.getAttribute('aria-hidden') === 'true') {
          await page.getByRole('button', { name: 'فتح القائمة الرئيسية', exact: true }).click();
        }
        const group = nav.getByRole('group', { name: 'الهواء والاستديو', exact: true });
        const folded = group.locator('button[aria-expanded="false"]');
        if (await folded.isVisible()) await folded.click();
        await group.getByRole('button', { name: title, exact: true }).click();
        await expect(page).toHaveURL(/\/studio-apps$/);
        const main = page.getByRole('region', { name: title, exact: true });
        const heading = main.getByRole('heading', { name: title, level: 1, exact: true });
        await expect(heading).toBeVisible();
        await expect(main).toHaveCSS('direction', 'rtl');
        await expect(page.locator('html')).toHaveCSS('color-scheme', theme === 'dark' ? 'dark' : 'normal');
        await page.evaluate(() => document.fonts.ready);
        await expectTextContrast(heading);
        const installer = main.getByRole('link', { name: 'تنزيل المثبّت', exact: true });
        await fits(installer, viewport.width);
        await expect(installer).toHaveAttribute('href', setup);
        await expect(main.getByRole('heading', { name: /مدير الاستوديو.*10\.11\.1/ })).toBeVisible();
        await expect(main.getByRole('link', { name: /المثبّت السابق/ })).toHaveAttribute('href',
          'https://github.com/ahmedahmed1223/Madar-NRSC/releases/download/v10.7.0/MadarStudioSetup-Windows-x64.exe');
        await expect(main.getByRole('link', { name: /بصمة الملف/ })).toHaveAttribute('href', setup + '.sha256');
        await expect(main.getByText(new URL(page.url()).origin, { exact: true })).toBeVisible();
        const screenshot = (name: string) => page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
        const checkWidth = async () => expect(await main.evaluate(node => Math.max(node.scrollWidth - node.clientWidth,
          document.documentElement.scrollWidth - innerWidth))).toBeLessThanOrEqual(1);
        await checkWidth();
        await screenshot('collapsed');
        for (const [name, exe, path] of apps) {
          const appHeading = page.getByRole('heading', { name, level: 2, exact: true });
          const app = main.getByRole('article').filter({ has: appHeading });
          await fits(appHeading, viewport.width, false);
          await expectTextContrast(appHeading);
          const details = app.locator('details');
          const summary = details.locator('summary');
          await expect(summary).toContainText('خطوات التثبيت');
          await expect(summary).toHaveAttribute('aria-label', 'خطوات التثبيت — ' + name);
          await expect(details).toHaveJSProperty('open', false);
          await expect(details.getByText(exe, { exact: true })).toBeHidden();
          await summary.click();
          await expect(details).toHaveJSProperty('open', true);
          await expect(details.getByText(exe, { exact: true })).toBeVisible();
          const help = details.getByRole('link', { name: /صورة توضيحية/ });
          const archive = app.locator(`a[href="${packages[exe.slice(5, -4)]}"]`);
          await expect(archive).toHaveCount(1);
          await expect(archive).toHaveAttribute('rel', /noopener/);
          await fits(archive, viewport.width);
          await expect(help).toHaveAttribute('href', '/studio-help/' + exe.slice(5, -4).toLowerCase() + '.png');
          await expect(help).toHaveAttribute('rel', /noopener/);
          await fits(help, viewport.width);
          await fits(summary, viewport.width);
          const link = app.locator(`a[href="${path}"]`);
          await fits(link, viewport.width);
          await expect(link).toHaveAttribute('rel', /noopener/);
          await checkWidth();
          if (viewport.width === 390) {
            await app.scrollIntoViewIfNeeded();
            await screenshot(exe.slice(0, -4));
          }
        }
        const windows = main.getByRole('button', { name: 'تنزيل برنامج القارئ لويندوز', exact: true });
        await expect(windows).toBeEnabled();
        await fits(windows, viewport.width);
        const sync = main.locator('details').filter({ hasText: 'كيف أزامن الفقرات بين البرامج؟' });
        await expect(sync).toHaveJSProperty('open', false);
        await sync.locator('summary').click();
        await expect(sync).toHaveJSProperty('open', true);
        await expect(sync.getByText(/من «مزامنة الاستوديو» في Playout/)).toBeVisible();
        await checkWidth();
        await screenshot('expanded');
        for (const summary of await main.locator('details summary').all()) await summary.click();
        await expect(main.locator('details[open]')).toHaveCount(0);
        const copy = main.getByRole('button', { name: 'نسخ العنوان', exact: true });
        await fits(copy, viewport.width);
        await copy.click();
        await expect(main.getByRole('status')).toHaveText('نُسخ العنوان');
        await expect(page.locator('body')).toHaveAttribute('data-copied-origin', new URL(page.url()).origin);
        await checkWidth();
        expect(attempted).toEqual([]);
        expect(errors).toEqual([]);
      } finally { await close(); }
    });
  }
}

test('a presenter sees the prompter without gaining the graphics and playout shortcuts', async ({ browser }) => {
  const attempted: string[] = [];
  const { page, errors, close } = await signIn(browser, 'presenter@akhbar.tv', {
    serviceWorkers: 'block', beforeNavigate: page => guardDownloads(page, attempted),
  });
  try {
    await page.goto('/studio-apps');
    const hub = page.getByRole('region', { name: title });
    await expect(hub.getByRole('heading', { name: 'ملقّن مدار', level: 2 })).toBeVisible();
    await expect(hub.getByRole('article')).toHaveCount(1);
    await expect(hub.locator(`a[href="${packages.Graphics}"]`)).toHaveCount(0);
    await expect(hub.locator(`a[href="${packages.Prompter}"]`)).toHaveCount(1);
    await expect(hub.getByRole('link', { name: 'تثبيت الملقّن' })).toHaveAttribute('href', apps[2][2]);
    for (const [, , path] of apps.slice(0, 2)) await expect(hub.locator(`a[href="${path}"]`)).toHaveCount(0);
    await hub.getByRole('button', { name: 'فتح الملقّن', exact: true }).click();
    await expect(page).toHaveURL(/\/prompter-control$/);
    expect(attempted).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('a reporter without rundown access cannot open studio applications from a direct URL', async ({ browser }) => {
  const attempted: string[] = [];
  const { page, errors, close } = await signIn(browser, limited, {
    serviceWorkers: 'block', beforeNavigate: page => guardDownloads(page, attempted),
  });
  try {
    await expect(page.locator('#workspace-navigation').getByRole('button', { name: title })).toHaveCount(0);
    await page.goto('/studio-apps');
    await expect(page.getByRole('heading', { name: 'هذه الصفحة ليست ضمن صفحات دورك', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: title, level: 1 })).toHaveCount(0);
    for (const [, , path] of apps) await expect(page.locator(`a[href$="${path}"]`)).toHaveCount(0);
    expect(attempted).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

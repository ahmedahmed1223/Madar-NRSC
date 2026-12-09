import { expect, test, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { DEMO_PASSWORD, enterWorkspace } from './helpers';

const user = 'journalist@akhbar.tv';
const api = '/api/v1/work-log';

async function unusedLoopbackPort() {
  const listener = createServer();
  await new Promise<void>((done, fail) => {
    listener.once('error', fail);
    listener.listen(0, '127.0.0.1', done);
  });
  const { port } = listener.address() as AddressInfo;
  await new Promise<void>(done => listener.close(() => done()));
  return port;
}

async function login(page: Page, origin: string) {
  await page.goto(origin + '/');
  await page.locator('#login-email').fill(user);
  await page.locator('#login-password').fill(DEMO_PASSWORD);
  await page.locator('button[type=submit]').click();
  await enterWorkspace(page);
  const reply = await page.request.get(origin + '/api/v1/auth/me');
  expect(reply.ok()).toBe(true);
  const identity = (await reply.json()).user;
  expect(identity.email).toBe(user);
  return identity.id as string;
}

test('the same WorkLog owner cannot replay a queued achievement on a replacement database', async ({ browser }) => {
  test.setTimeout(100_000);
  const dataRoot = resolve('.e2e-fixtures');
  await mkdir(dataRoot, { recursive: true });
  const original = await mkdtemp(resolve(dataRoot, 'worklog-original-'));
  const replacement = await mkdtemp(resolve(dataRoot, 'worklog-replacement-'));
  const port = await unusedLoopbackPort();
  const origin = 'http://127.0.0.1:' + port;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const title = 'إنجاز محلي من القاعدة الأصلية';
  const body = 'محتوى محلي لا يُرسل إلى قاعدة بديلة ' + crypto.randomUUID();
  const posts: { phase: string; scope: { id: string; userId: string; dbId: string; departmentId: string } }[] = [];
  let phase = 'original';
  let child: ChildProcess | undefined;
  let stopped: Promise<unknown> | undefined;

  const stop = async () => {
    child?.kill();
    await stopped;
    child = undefined;
  };
  const start = async (dataDir: string) => {
    let log = '';
    child = spawn(process.execPath, ['tests/e2e/server.mjs'], {
      env: { ...process.env, E2E_PORT: String(port), E2E_TEST_DATA_DIR: dataDir, DATABASE_ENGINE: 'sqlite', POSTGRES_URL: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    stopped = new Promise(done => child!.once('close', done));
    child.stdout?.on('data', chunk => { log = (log + chunk).slice(-4_000); });
    child.stderr?.on('data', chunk => { log = (log + chunk).slice(-4_000); });
    await expect.poll(async () => {
      if (child?.exitCode != null) throw new Error('Isolated WorkLog server exited: ' + log);
      const result = await fetch(origin + '/api/ready', { signal: AbortSignal.timeout(1_000) }).catch(() => null);
      return result?.ok ?? false;
    }, { timeout: 20_000 }).toBe(true);
  };
  const databaseId = async (page: Page) => {
    const response = await page.request.get(origin + '/api/health');
    expect(response.ok()).toBe(true);
    const id = (await response.json()).dbId;
    expect(id).toEqual(expect.any(String));
    return id as string;
  };
  const panelFor = async (page: Page) => {
    await page.goto(origin + '/work-log');
    await page.getByRole('button', { name: 'سجل العمل دون اتصال', exact: true }).click();
    return page.getByRole('dialog', { name: 'مساحة العمل دون اتصال', exact: true });
  };
  const savedOn = async (page: Page) => {
    const reply = await page.request.get(origin + api);
    expect(reply.ok()).toBe(true);
    return ((await reply.json()).entries as { id: string; values: Record<string, string> }[])
      .filter(entry => Object.values(entry.values).includes(body));
  };
  context.on('request', request => {
    const url = new URL(request.url());
    if (url.origin === origin && url.pathname === api + '/entries' && request.method() === 'POST') {
      posts.push({ phase, scope: request.postDataJSON()?.offline });
    }
  });
  const nextSession = async (page: Page) => {
    await page.close();
    await context.clearCookies();
    await context.setOffline(false);
    return context.newPage();
  };
  try {
    await start(original);
    let page = await context.newPage();
    const ownerId = await login(page, origin);
    const originalId = await databaseId(page);
    let panel = await panelFor(page);
    const begin = panel.getByRole('button', { name: 'تسجيل إنجاز', exact: true });
    const prepare = panel.getByRole('button', { name: 'تجهيز السجل', exact: true });
    const open = panel.getByRole('button', { name: 'فتح السجل', exact: true });
    await expect(begin.or(prepare).or(open)).toBeVisible();
    if (await prepare.isVisible()) {
      await panel.getByRole('radio', { name: /حماية على هذا الجهاز/ }).check();
      await prepare.click();
    }
    if (await open.isVisible()) await open.click();
    await expect(begin).toBeVisible();
    await context.setOffline(true);
    await begin.click();
    await panel.locator('form input[required]').first().fill(title);
    await panel.getByLabel('ملخص الإنجاز *', { exact: true }).fill(body);
    await panel.getByRole('button', { name: 'حفظ الإنجاز على الجهاز', exact: true }).click();
    await expect(panel.getByText('بانتظار المزامنة', { exact: true })).toBeVisible();
    expect(await savedOn(page)).toEqual([]);
    expect(posts).toEqual([]);

    await stop();
    phase = 'replacement';
    await start(replacement);
    page = await nextSession(page);
    expect(await login(page, origin)).toBe(ownerId);
    expect(await databaseId(page)).not.toBe(originalId);
    panel = await panelFor(page);
    await panel.getByRole('button', { name: 'فتح السجل', exact: true }).click();
    await expect(panel.getByRole('alert')).toContainText('تغيّرت قاعدة البيانات');
    await expect(panel.getByRole('combobox', { name: 'أقسام العمل دون اتصال' })).toHaveCount(0);
    for (const privateText of [title, body]) await expect(page.getByText(privateText, { exact: true })).toHaveCount(0);
    expect(await savedOn(page)).toEqual([]);
    expect(posts).toEqual([]);

    await stop();
    phase = 'restored-original';
    await start(original);
    page = await nextSession(page);
    expect(await login(page, origin)).toBe(ownerId);
    expect(await databaseId(page)).toBe(originalId);
    panel = await panelFor(page);
    const resume = panel.getByRole('button', { name: 'فتح السجل', exact: true });
    const tabs = panel.getByRole('combobox', { name: 'أقسام العمل دون اتصال' });
    await expect(resume.or(tabs)).toBeVisible();
    if (await resume.isVisible()) await resume.click();
    await tabs.selectOption('sync');
    await expect.poll(async () => (await savedOn(page)).length).toBe(1);
    await expect(panel.getByRole('region', { name: 'مزامنة الإنجازات' })
      .getByText('لا توجد إنجازات محلية تنتظر الإرسال أو المراجعة.', { exact: true })).toBeVisible();
    expect(posts).toEqual([{ phase, scope: { id: expect.any(String), userId: ownerId, dbId: originalId,
      departmentId: expect.any(String) } }]);
    expect(await savedOn(page)).toEqual([expect.objectContaining({ values: expect.objectContaining({
      result: body,
    }) })]);
  } finally {
    await context.close().catch(() => {});
    await stop();
    await Promise.all([rm(original, { recursive: true, force: true }), rm(replacement, { recursive: true, force: true })]);
  }
});

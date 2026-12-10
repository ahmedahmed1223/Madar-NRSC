import { expect, test, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import pg from 'pg';
import { DEMO_PASSWORD, enterWorkspace, signIn } from './helpers';

// The verification uses a fixture session cookie; do not record network traces for it.
test.use({ trace: 'off' });

const handovers = '/api/v1/shift-handovers';
const routePath = '/roster/handover';
const ownerEmail = 'journalist@akhbar.tv';
const otherEmail = 'editor@akhbar.tv';
const logout = '/api/v1/auth/logout';

function fixtureDatabase(baseURL: string, fixtureDir: string) {
  const url = new URL(baseURL);
  const fixture = realpathSync(fixtureDir);
  if (process.env.E2E_EXTERNAL_SERVER !== 'true' || url.protocol !== 'http:' ||
      !['localhost', '127.0.0.1'].includes(url.hostname) || url.port !== process.env.E2E_PORT ||
      dirname(fixture) !== realpathSync(resolve('.e2e-fixtures')) || !basename(fixture).startsWith(url.port + '-')) {
    throw new Error('Session expiry requires a verified isolated browser database fixture');
  }
  return fixture;
}

type ExpiryInput = { dbId: string; sid: string; ownerId: string };

async function expireFixtureSession(fixture: string, { dbId, sid, ownerId }: ExpiryInput) {
  const now = new Date();
  const expired = new Date(now.getTime() - 1_000).toISOString();
  if (process.env.DATABASE_ENGINE === 'postgresql') {
    const schema = process.env.POSTGRES_SCHEMA;
    const configured = process.env.POSTGRES_URL;
    if (!configured || !schema || !/^madar_e2e_[a-f0-9]{20}$/.test(schema)) {
      throw new Error('Session expiry requires a disposable PostgreSQL schema created by the isolated browser runner');
    }
    const url = new URL(configured);
    if (!['postgresql:', 'postgres:'].includes(url.protocol) || !['127.0.0.1', 'localhost'].includes(url.hostname) || url.search) {
      throw new Error('The PostgreSQL fixture requires an explicit loopback connection');
    }
    const db = new pg.Client({ connectionString: configured });
    await db.connect();
    try {
      await db.query('BEGIN');
      const identity = await db.query(`SELECT value, current_setting('server_version_num') AS version
        FROM "${schema}".meta WHERE key = 'db_id' FOR SHARE`);
      if (identity.rows[0]?.value !== dbId || !/^19\d{4}$/.test(identity.rows[0].version)) {
        throw new Error('The browser is not connected to the isolated PostgreSQL 19 fixture');
      }
      const result = await db.query(`UPDATE "${schema}".sessions SET expires_at = $1
        WHERE id = $2 AND user_id = $3 AND expires_at > $4`, [expired, sid, ownerId, now.toISOString()]);
      if (result.rowCount !== 1) throw new Error('The isolated owner session was not uniquely expired');
      await db.query('COMMIT');
    } finally { await db.end(); }
    return;
  }
  const dbFile = join(fixture, 'newsroom.sqlite');
  if (!lstatSync(dbFile).isFile() || realpathSync(dbFile) !== dbFile) throw new Error('The isolated SQLite file is not a regular fixture file');
  const db = new Database(dbFile, { fileMustExist: true, timeout: 2_000 });
  try {
    const metadata = db.prepare("SELECT value FROM meta WHERE key = 'db_id'").get() as { value: string } | undefined;
    if (metadata?.value !== dbId) throw new Error('The browser is not connected to the isolated SQLite fixture');
    const result = db.prepare('UPDATE sessions SET expires_at = ? WHERE id = ? AND user_id = ? AND expires_at > ?')
      .run(expired, sid, ownerId, now.toISOString());
    if (result.changes !== 1) throw new Error('The isolated owner session was not uniquely expired');
  } finally { db.close(); }
}

async function loginAs(page: Page, email: string) {
  await page.locator('#login-email').fill(email);
  await page.locator('#login-password').fill(DEMO_PASSWORD);
  await page.locator('button[type=submit]').click();
  await enterWorkspace(page);
  const reply = await page.request.get('/api/v1/auth/me');
  expect(reply.ok()).toBe(true);
  const user = (await reply.json()).user;
  expect(user.email).toBe(email);
  return user.id as string;
}

test('a real session expiry keeps an unsaved handover private and recoverable only for its author', async ({ browser, baseURL }) => {
  test.skip(!baseURL || !process.env.E2E_TEST_DATA_DIR || process.env.E2E_EXTERNAL_SERVER !== 'true',
    'This test needs a disposable database created by the isolated browser runner');
  const fixture = fixtureDatabase(baseURL!, process.env.E2E_TEST_DATA_DIR!);
  const author = await signIn(browser, ownerEmail, { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const { page } = author;
  const context = page.context();
  const title = 'مسودة تسليم لم تُحفظ ' + randomUUID().slice(0, 8);
  const note = 'نص خاص للمناوبة لا يظهر لحساب آخر';
  const titleInput = page.getByRole('textbox', { name: 'عنوان التسليم', exact: true });
  const noteInput = page.getByRole('textbox', { name: 'ملاحظات القسم', exact: true });
  const create = page.getByRole('button', { name: 'إنشاء تسليم', exact: true });
  const save = page.getByRole('button', { name: 'حفظ المسودة', exact: true });
  const attempts: { id: string; status: number }[] = [];
  const list = async () => {
    const response = await page.request.get(handovers);
    expect(response.ok()).toBe(true);
    return ((await response.json()).rows as { id: string; v: number; d: { title: string; note: string; state: string } }[])
      .filter(row => row.d.title === title);
  };
  try {
    const me = await page.request.get('/api/v1/auth/me');
    expect(me.ok()).toBe(true);
    const ownerId = (await me.json()).user.id;
    const health = await page.request.get('/api/health');
    expect(health.ok()).toBe(true);
    const { dbId } = await health.json();
    const authCookie = (await context.cookies(baseURL!)).find(cookie => cookie.name === 'nrcs_sid' && cookie.httpOnly);
    if (!authCookie || typeof dbId !== 'string') throw new Error('The isolated owner session was not established');
    const sid = createHash('sha256').update(authCookie.value).digest('hex');

    await page.route('**' + handovers, async route => {
      if (route.request().method() !== 'POST') return route.continue();
      const requested = route.request().postDataJSON() as { id: string; title: string; note: string };
      if (requested.title !== title) return route.continue();
      expect(requested.note).toBe(note);
      if (!attempts.length) {
        // Trigger the real server expiry path just as the Save reaches the HTTP boundary.
        // The browser's cookie is unchanged, and no session or token is written to logs.
        await expireFixtureSession(fixture, { dbId, sid, ownerId });
      }
      const response = await route.fetch();
      attempts.push({ id: requested.id, status: response.status() });
      if (attempts.length === 1) expect((await response.json()).code).toBe('UNAUTHENTICATED');
      return route.fulfill({ response });
    });

    await page.goto(routePath);
    await create.click();
    await titleInput.fill(title);
    await noteInput.fill(note);
    await expect(page.getByRole('status').filter({ hasText: 'مسودة محفوظة على هذا الجهاز' })).toBeVisible();
    expect(await list()).toEqual([]);
    await save.click();
    await expect(page.getByText('انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجدداً', { exact: true })).toBeVisible();
    await expect(page.locator('#login-email')).toBeVisible();
    await expect(titleInput).toHaveCount(0);
    await expect(noteInput).toHaveCount(0);
    expect(attempts).toEqual([{ id: expect.any(String), status: 401 }]);

    expect(await loginAs(page, otherEmail)).not.toBe(ownerId);
    await page.goto(routePath);
    await create.click();
    await expect(titleInput).toHaveValue('');
    await expect(noteInput).toHaveValue('');
    await expect(page.getByText(title, { exact: true })).toHaveCount(0);
    await expect(page.getByText(note, { exact: true })).toHaveCount(0);
    expect(await list()).toEqual([]);
    expect(attempts).toHaveLength(1);

    const signOut = await page.request.post(logout, { headers: { 'X-NRCS-Client': 'web' } });
    expect(signOut.ok()).toBe(true);
    await page.reload();
    expect(await loginAs(page, ownerEmail)).toBe(ownerId);
    await page.goto(routePath);
    await create.click();
    await expect(titleInput).toHaveValue(title);
    await expect(noteInput).toHaveValue(note);
    await expect(page.getByRole('status').filter({ hasText: 'استُعيدت الحقول من هذا الجهاز؛ ليست تأكيداً للحفظ على الخادم.' })).toBeVisible();
    expect(await list()).toEqual([]);
    expect(attempts).toHaveLength(1);

    await save.click();
    await expect(page.getByRole('status').filter({ hasText: 'حُفظت المسودة على الخادم' })).toBeVisible();
    expect(attempts).toEqual([{ id: attempts[0].id, status: 401 }, { id: attempts[0].id, status: 200 }]);
    expect(await list()).toEqual([expect.objectContaining({
      id: attempts[0].id, v: 1, d: expect.objectContaining({ title, note, authorId: ownerId, state: 'DRAFT' }),
    })]);
  } finally {
    await context.close();
  }
});

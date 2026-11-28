import { expect, test, type Page } from '@playwright/test';
import type { EntityRow, SyncOp } from '../../src/shared/collections';
import { DEMO_PASSWORD, enterWorkspace, openNav, signIn } from './helpers';

const syncPath = '/api/v1/data/sync';
const syncUrl = `**${syncPath}`;
const headers = { 'X-NRCS-Client': 'web' };
const trashSuccess = 'نُقل الخبر إلى سلة المحذوفات؛ يستعيده من يملك صلاحية الحذف.';
const trashInterrupted = 'انتهت صلاحية الجلسة أثناء نقل خبر إلى السلة.';

async function newsRow(page: Page, id: string): Promise<EntityRow | undefined> {
  const { collections } = await (await page.request.get('/api/v1/data')).json();
  return collections.news.find((row: EntityRow) => row.id === id);
}

async function seedDraft(page: Page, id: string, title: string): Promise<EntityRow> {
  const [{ collections }, { user }] = await Promise.all([
    page.request.get('/api/v1/data').then(response => response.json()),
    page.request.get('/api/v1/auth/me').then(response => response.json()),
  ]);
  const d = {
    ...collections.news[0].d, id, title, shortTitle: title, content: '<p>نص قصير</p>', summary: 'مقدمة اختباريّة',
    status: 'DRAFT', workflowLog: [], authorId: user.id, authorName: user.fullName,
    deletedAt: null, embargoUntil: undefined, publishedAt: undefined, isBreaking: false,
  };
  const response = await page.request.post(syncPath, { headers, data: { ops: [{ c: 'news', op: 'upsert', id, d }] } });
  const { results } = await response.json();
  expect(results[0]).toMatchObject({ ok: true, row: { id, d: { status: 'DRAFT' } } });
  return results[0].row;
}

async function openTrashConfirmation(page: Page, title: string) {
  await openNav(page, 'الأخبار');
  const row = page.getByRole('row').filter({ hasText: title });
  await row.getByRole('button', { name: 'نقل إلى سلة المحذوفات', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: 'نقل الخبر إلى سلة المحذوفات' }).getByRole('button', { name: 'نقل إلى السلة', exact: true });
  await expect(confirm).toBeVisible();
  return { row, confirm };
}

function isTrashWrite(op: SyncOp, id: string) {
  return op.c === 'news' && op.id === id && !!op.d?.deletedAt;
}

async function signInOnPage(page: Page, email: string) {
  await page.locator('#login-email').fill(email);
  await page.locator('#login-password').fill(DEMO_PASSWORD);
  await page.locator('button[type=submit]').click();
  await enterWorkspace(page);
}

test('news moves to Trash only after the server acknowledges the confirmed revision', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  const id = 'news-trash-ack';
  const title = 'خبر اختبار تأكيد نقله إلى السلة';
  const draft = await seedDraft(page, id, title);
  await page.reload();
  const { row, confirm } = await openTrashConfirmation(page, title);
  let seenVersion: number | undefined;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(syncUrl, async route => {
    const { ops } = route.request().postDataJSON() as { ops: SyncOp[] };
    const move = ops.find(op => isTrashWrite(op, id));
    if (!move) return route.continue();
    seenVersion = move.baseV;
    await gate;
    return route.continue();
  });
  try {
    await confirm.click();
    await expect.poll(() => seenVersion).toBe(draft.v);
    await expect(page.getByText(trashSuccess, { exact: true })).not.toBeVisible();
    expect((await newsRow(page, id))?.d.deletedAt).toBeFalsy();
    await expect(row).toBeVisible();
  } finally { release(); }
  await expect(page.getByText(trashSuccess, { exact: true })).toBeVisible();
  await expect(row).not.toBeVisible();
  expect((await newsRow(page, id))?.d.deletedAt).toEqual(expect.any(String));
  await close();
});

test('an expired session leaves a short draft in place and never replays the confirmed click on sign-in', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  const id = 'news-trash-expired';
  const title = 'خبر قصير بقي في المسودة عند انتهاء الجلسة';
  const draft = await seedDraft(page, id, title);
  const submit = await page.request.post(syncPath, { headers, data: { ops: [
    { c: 'news', op: 'upsert', id, baseV: draft.v, d: { ...draft.d, status: 'UNDER_REVIEW' } },
  ] } });
  expect((await submit.json()).results[0]).toMatchObject({ ok: false, message: expect.stringContaining('الحد الأدنى 10 كلمات') });
  expect((await newsRow(page, id))?.d.status).toBe('DRAFT');

  await page.reload();
  const { confirm } = await openTrashConfirmation(page, title);
  let attempts = 0;
  let unauthenticatedStatus: number | undefined;
  await page.route(syncUrl, async route => {
    const { ops } = route.request().postDataJSON() as { ops: SyncOp[] };
    if (!ops.some(op => isTrashWrite(op, id))) return route.continue();
    attempts++;
    const response = await route.fetch();
    if (attempts === 1) unauthenticatedStatus = response.status();
    return route.fulfill({ response });
  });
  await page.context().clearCookies();
  await confirm.click();
  await expect.poll(() => unauthenticatedStatus).toBe(401);
  await expect(page.getByText(new RegExp(trashInterrupted))).toBeVisible();
  await expect(page.getByText(title, { exact: true })).not.toBeVisible();

  await signInOnPage(page, 'editor@akhbar.tv');
  await expect(page.getByText(new RegExp(trashInterrupted))).not.toBeVisible();
  await page.context().clearCookies();
  await page.reload();
  await signInOnPage(page, 'admin@akhbar.tv');
  await expect.poll(async () => (await newsRow(page, id))?.d.status).toBe('DRAFT');
  expect((await newsRow(page, id))?.d.deletedAt).toBeFalsy();
  expect(attempts).toBe(1);
  await close();
});

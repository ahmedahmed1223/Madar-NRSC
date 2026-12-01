import { expect, test, type Page } from '@playwright/test';
import type { ApprovalStep, BulletinStory } from '../../src/shared/bulletins';
import type { EntityRow, SyncOp } from '../../src/shared/collections';
import { signIn } from './helpers';

const syncUrl = '**/api/v1/data/sync';

async function showNewStory(page: Page, type = /قراءة/) {
  await page.getByRole('button', { name: 'قصة جديدة', exact: true }).click();
  await page.getByRole('menuitem', { name: type }).click();
  return page.getByTestId('story-editor');
}

async function openNewStory(page: Page, id: string, slug: string, approvalSteps: ApprovalStep[], type?: RegExp) {
  const data = await (await page.request.get('/api/v1/data')).json();
  const seed = await page.request.post('/api/v1/data/sync', {
    headers: { 'X-NRCS-Client': 'web' },
    data: { ops: [{ c: 'bulletins', op: 'upsert', id, d: { ...data.collections.bulletins[0].d, id, title: slug, status: 'PLANNING', approvalSteps } }] },
  });
  expect((await seed.json()).results[0].ok).toBe(true);
  await page.goto(`/bulletins/${id}`);
  const form = await showNewStory(page, type);
  await form.locator('#story-slug').fill(slug);
  await form.locator('#story-script').fill('نص المذيع المحفوظ عبر محرر النشرة.');
  return form;
}

async function savedStories(page: Page, bulletinId: string): Promise<Array<EntityRow & { d: BulletinStory }>> {
  const { collections } = await (await page.request.get('/api/v1/data')).json();
  return collections.bulletinStories.filter((row: EntityRow) => row.d.bulletinId === bulletinId);
}

for (const multipleSteps of [false, true]) {
  test(`save and approve a new story with ${multipleSteps ? 'two approval steps' : 'one approval step'}`, async ({ browser }) => {
    const { page, close } = await signIn(browser, 'admin@akhbar.tv');
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const id = `bul-new-approval-${multipleSteps ? 'chain' : 'single'}`;
    const steps: ApprovalStep[] = [{ id: 'editor', kind: 'BULLETIN_EDITOR' }];
    if (multipleSteps) steps.push({ id: 'chief', kind: 'CHIEF' });
    const form = await openNewStory(page, id, 'قصة تُعتمد عند حفظها', steps);

    await form.getByRole('button', { name: /حفظ واعتماد للهواء|اعتمادي/ }).click();
    await expect(form).not.toBeVisible();
    const [story, ...duplicates] = await savedStories(page, id);
    expect(duplicates).toEqual([]);
    expect(story.d.status).toBe(multipleSteps ? 'READY' : 'APPROVED');
    expect(story.d.approvals).toEqual([expect.objectContaining({ stepId: 'editor', byId: user.id })]);
    await expect(page.getByText(multipleSteps ? 'سُجل اعتمادك؛ القصة بانتظار الخطوة التالية' : 'اعتُمدت القصة للهواء', { exact: true })).toBeVisible();
    await close();
  });
}

test('a rejected approval leaves the saved draft open and retries the same story', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  const id = 'bul-new-approval-retry';
  const form = await openNewStory(page, id, 'قصة يعاد اعتمادها', [{ id: 'editor', kind: 'BULLETIN_EDITOR' }]);
  const approve = form.getByRole('button', { name: 'حفظ واعتماد للهواء', exact: true });
  await page.route(syncUrl, async route => {
    const { ops } = route.request().postDataJSON() as { ops: SyncOp[] };
    if (!ops.some(op => op.c === 'bulletinStories' && op.d?.status === 'APPROVED' && op.baseV)) return route.continue();
    const { rev, dbId, collections } = await (await page.request.get('/api/v1/data')).json();
    const current = collections.bulletinStories.find((row: EntityRow) => row.d.bulletinId === id);
    await route.fulfill({ json: { rev, dbId, results: ops.map(op => ({ c: op.c, id: op.id, ok: false, code: 'FORBIDDEN', message: 'رفض الاعتماد للاختبار', current })) } });
  });

  await approve.click();
  await expect(form.getByRole('alert')).toContainText('حُفظت القصة كمسودة. رفض الاعتماد للاختبار');
  await expect(form.locator('#story-script')).toHaveValue('نص المذيع المحفوظ عبر محرر النشرة.');
  const draft = await savedStories(page, id);
  expect(draft.map(row => row.d.status)).toEqual(['DRAFT']);

  await page.unroute(syncUrl);
  await approve.click();
  await expect(form).not.toBeVisible();
  const after = await savedStories(page, id);
  expect(after.map(row => [row.id, row.d.status])).toEqual([[draft[0].id, 'APPROVED']]);
  expect(after[0].d.approvals).toHaveLength(1);
  await close();
});

test('a queued first save recovers the original story after closing and reloading', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  const id = 'bul-new-approval-queued-draft';
  const slug = 'قصة تأخر تأكيد حفظها';
  const form = await openNewStory(page, id, slug, [{ id: 'editor', kind: 'BULLETIN_EDITOR' }]);
  const approve = form.getByRole('button', { name: 'حفظ واعتماد للهواء', exact: true });
  let committed = false;
  await page.route(syncUrl, async route => {
    const { ops } = route.request().postDataJSON() as { ops: SyncOp[] };
    if (!ops.some(op => op.c === 'bulletinStories' && op.d?.bulletinId === id && op.d.status === 'DRAFT')) return route.continue();
    if (!committed) {
      await route.fetch(); // commit to the real server, then lose its first acknowledgment
      committed = true;
    }
    await route.abort();
  });
  await approve.click();
  await expect(form.getByRole('alert')).toContainText('محفوظ على جهازك');
  const draft = await savedStories(page, id);
  expect(draft.map(row => row.d.status)).toEqual(['DRAFT']);
  await form.getByRole('button', { name: 'إغلاق', exact: true }).click();
  await page.unroute(syncUrl);
  await page.reload();
  await showNewStory(page);
  await expect(form.locator('#story-slug')).toHaveValue(slug);
  await approve.click();
  await expect(form).not.toBeVisible();
  expect((await savedStories(page, id)).map(row => [row.id, row.d.status])).toEqual([[draft[0].id, 'APPROVED']]);
  await showNewStory(page);
  await expect(form.locator('#story-slug')).toHaveValue('');
  await form.getByRole('button', { name: 'إغلاق', exact: true }).click();
  await close();
});

test('a lost approval acknowledgment can be recovered for a confirmed remote guest', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  const id = 'bul-new-approval-remote-guest';
  const form = await openNewStory(page, id, 'قصة ضيف مؤكد', [
    { id: 'editor', kind: 'BULLETIN_EDITOR' }, { id: 'chief', kind: 'CHIEF' },
  ], /رسالة مباشرة/);
  const guest = form.getByRole('group', { name: 'ضيف النشرة عبر الإنترنت', exact: true }).getByRole('combobox');
  await guest.selectOption({ index: 1 }, { timeout: 8_000 });
  const guestId = await guest.inputValue();
  await form.getByRole('checkbox', { name: 'تأكيد مشاركته عبر الإنترنت' }).check();
  const approve = form.getByRole('button', { name: /اعتمادي/ });
  let lostAcknowledgment = false;
  let replayed = false;
  await page.route(syncUrl, async route => {
    const { ops } = route.request().postDataJSON() as { ops: SyncOp[] };
    if (!ops.some(op => op.c === 'bulletinStories' && op.d?.bulletinId === id && op.d.status === 'APPROVED')) return route.continue();
    const response = await route.fetch();
    if (!lostAcknowledgment) {
      lostAcknowledgment = true;
      await route.abort();
      return;
    }
    await route.fulfill({ response });
    replayed = true;
  });
  await approve.click();
  await expect(form.getByRole('alert')).toContainText('محفوظ على جهازك');
  await expect.poll(() => replayed).toBe(true);
  const [signed] = await savedStories(page, id);
  expect(signed.d.remoteGuest).toMatchObject({ guestId, confirmed: true, confirmedAt: expect.any(String) });
  await approve.click();
  await expect(form).not.toBeVisible();
  const [after] = await savedStories(page, id);
  expect(after.id).toBe(signed.id);
  expect(after.d.status).toBe('READY');
  expect(after.d.approvals).toEqual(signed.d.approvals);
  expect(after.d.remoteGuest).toEqual(signed.d.remoteGuest);
  await close();
});

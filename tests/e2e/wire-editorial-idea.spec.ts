import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const localId = 'wire-manual-ais03-local';
const foreignId = 'wire-manual-ais03-foreign';
const title = 'رصد انعقاد اجتماع المجلس';
const api = (id: string) => '/api/v1/wires/' + id + '/editorial-idea';
const web = { 'X-NRCS-Client': 'web' };

async function openIdea(page: Page, id: string) {
  const card = page.locator('#wire-' + id);
  await card.getByRole('button', { name: 'مراجعة فكرة متابعة', exact: true }).click();
  return page.getByRole('dialog', { name: 'فكرة متابعة', exact: true });
}

test('Arabic source review dismisses harmlessly and retries a lost confirmation with the same draft', async ({ browser }, testInfo) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const accounts: Awaited<ReturnType<typeof signIn>>[] = [admin];
  try {
    const snapshot = async () => (await (await admin.page.request.get('/api/v1/data')).json()).collections;
    const original = await snapshot();
    const { user: creator } = await (await admin.page.request.get('/api/v1/auth/me')).json();
    const sync = async (ops: object[]) => {
      const response = await admin.page.request.post('/api/v1/data/sync', { headers: web, data: { ops } });
      expect(response.ok(), await response.text()).toBe(true);
      for (const result of (await response.json()).results) expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    };
    const settings = original.settings[0];
    await sync([{ c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v, d: { ...settings.d, stations: [
      { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
      { id: 'istanbul', name: 'إسطنبول', linkedIds: [] },
    ] } }]);
    await sync([['usr-2', 'gaza'], ['usr-3', 'beirut']].map(([id, stationId]) => {
      const user = original.users.find((entry: { id: string }) => entry.id === id);
      return { c: 'users', id, op: 'upsert', baseV: user.v, d: { ...user.d, stationId } };
    }));
    const now = new Date().toISOString();
    await sync([localId, foreignId].map(id => ({
      c: 'wires', id, op: 'upsert', d: {
        id, sourceId: 'manual', sourceName: 'الرصد الميداني', title: id === localId ? title : 'رصد من المحطة الثانية',
        stationId: id === localId ? 'gaza' : 'beirut', manual: true, categories: [],
        summary: 'نص الرصد المسجّل للاختبار.', publishedAt: now, fetchedAt: now,
        createdById: creator.id, createdByName: creator.fullName,
      },
    })));
    const before = await snapshot();

    const local = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
    accounts.push(local);
    const foreign = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    accounts.push(foreign);
    expect((await foreign.page.request.get(api(localId))).status()).toBe(404);
    await foreign.page.goto('/wires/' + foreignId);
    const other = await openIdea(foreign.page, foreignId);
    await expect(other.getByText('متابعة: رصد من المحطة الثانية', { exact: true })).toBeVisible();
    await other.getByRole('button', { name: 'تأجيل الفكرة', exact: true }).click();
    await expect(other.getByText('أُجّلت الفكرة في هذه المراجعة.')).toBeVisible();

    const { page } = local;
    await page.goto('/wires/' + localId);
    const submissions: unknown[] = [];
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().endsWith('/editorial-idea')) submissions.push(request.postDataJSON());
    });
    let dialog = await openIdea(page, localId);
    await expect(dialog.getByRole('link', { name: title, exact: true })).toHaveAttribute('href', '/wires/' + localId);
    await expect(dialog.getByText('سبب الاقتراح', { exact: true })).toBeVisible();
    await expect(dialog.getByText('سؤال المتابعة', { exact: true })).toBeVisible();
    if (process.env.MADAR_WORKSPACE_SCREENSHOTS === 'true') {
      await dialog.screenshot({ path: testInfo.outputPath('wire-editorial-idea-review.png'), animations: 'disabled' });
    }
    await dialog.getByRole('button', { name: 'رفض الفكرة', exact: true }).click();
    await expect(dialog.getByText('رُفضت الفكرة في هذه المراجعة.')).toBeVisible();
    await page.keyboard.press('Escape');
    dialog = await openIdea(page, localId);
    const approve = dialog.getByRole('button', { name: 'اعتماد وإنشاء مسودة', exact: true });
    await expect(approve).toBeEnabled();
    expect(submissions).toEqual([]);
    expect((await snapshot()).news).toEqual(before.news);
    expect((await snapshot()).tasks).toEqual(before.tasks);

    // Let the application commit before dropping its response to this browser.
    let originalReceipt: { draftId: string; path: string } | undefined;
    await page.route('**' + api(localId), async request => {
      const response = await request.fetch();
      expect(response.ok(), await response.text()).toBe(true);
      originalReceipt = (await response.json()).data;
      await request.fulfill({ status: 503, json: { error: 'ردّ الاختبار المتأخر' } });
    }, { times: 1 });
    await approve.click();
    await expect(dialog.getByRole('alert')).toContainText('أعد محاولة الاعتماد لاسترجاع الإيصال');
    const retry = dialog.getByRole('button', { name: 'إعادة محاولة الاعتماد', exact: true });
    await retry.click();
    const receipt = dialog.getByRole('link', { name: 'فتح المسودة', exact: true });
    await expect(receipt).toHaveAttribute('href', originalReceipt!.path);
    expect(submissions).toHaveLength(2);
    expect(submissions[1]).toEqual(submissions[0]);

    const confirmed = await snapshot();
    const drafts = confirmed.news.filter((row: { d: { wireId?: string } }) => row.d.wireId === localId);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ id: originalReceipt!.draftId, d: { authorId: 'usr-2', stationId: 'gaza',
      wireId: localId, status: 'DRAFT', isBreaking: false, eventDate: '', summary: '', content: '' } });
    expect(drafts[0].d).not.toHaveProperty('publishDate');
    expect(drafts[0].d).not.toHaveProperty('scheduledDate');
    expect(confirmed.tasks).toEqual(before.tasks);
    expect(confirmed.onAir).toEqual(before.onAir);
    expect((await foreign.page.request.get(api(localId))).status()).toBe(404);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await page.keyboard.press('Escape');
    dialog = await openIdea(page, localId);
    const recoveredReceipt = dialog.getByRole('link', { name: 'فتح المسودة', exact: true });
    await expect(recoveredReceipt).toHaveAttribute('href', originalReceipt!.path);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (process.env.MADAR_WORKSPACE_SCREENSHOTS === 'true') {
      await dialog.screenshot({ path: testInfo.outputPath('wire-editorial-idea-receipt.png'), animations: 'disabled' });
    }
    await recoveredReceipt.click();
    await expect(page.locator('#news-headline-input')).toHaveValue('متابعة: ' + title);
    expect(local.errors).toEqual([]);
    expect(foreign.errors).toEqual([]);
  } finally {
    for (const account of accounts.reverse()) await account.close();
  }
});

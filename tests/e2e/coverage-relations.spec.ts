import { expect, test, type Page, type Route } from '@playwright/test';
import { signIn } from './helpers';

const original = { id: 'ais05-origin', title: 'تغطية المشاركة في الانتخابات المحلية', stationId: 'gaza' };
const local = { id: 'ais05-local', title: 'تغطية الانتخابات في المحافظة', stationId: 'gaza' };
const remote = { id: 'ais05-remote', title: 'عنوان خاص بمحطة بيروت', stationId: 'beirut' };
const weak = { id: 'ais05-weak', title: 'تغطية بقرينة واحدة', stationId: 'gaza' };
const terms = ['الانتخابات المحلية', 'المشاركة الشبابية'];
const route = (id: string) => '/api/v1/stories/' + id + '/relationships';
const web = { 'X-NRCS-Client': 'web' };

async function openRoom(page: Page, title: string) {
  await page.goto('/stories');
  await page.getByRole('button', { name: 'فتح ملف التغطية: ' + title, exact: true }).click();
  const phone = page.getByRole('combobox', { name: 'عرض التغطية', exact: true });
  if (await phone.isVisible()) await phone.selectOption('room');
  else await page.getByRole('tab', { name: 'غرفة العمليات', exact: true }).click();
}

test('an editor reviews evidence, dismisses without writing and confirms a scoped relationship', async ({ browser }, testInfo) => {
  const administrator = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const accounts: Awaited<ReturnType<typeof signIn>>[] = [administrator];
  try {
    const snapshot = async () => (await (await administrator.page.request.get('/api/v1/data')).json()).collections;
    const config = await snapshot();
    const headers = web;
    const sync = async (ops: object[]) => {
      const response = await administrator.page.request.post('/api/v1/data/sync', { headers, data: { ops } });
      expect(response.ok(), await response.text()).toBe(true);
      for (const result of (await response.json()).results) expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    };
    const settings = config.settings[0];
    await sync([{ c: 'settings', op: 'upsert', id: settings.id, baseV: settings.v, d: {
      ...settings.d, stations: [
        { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
        { id: 'istanbul', name: 'إسطنبول', linkedIds: [] },
      ],
    } }]);
    await sync([['usr-2', 'gaza'], ['usr-3', 'beirut']].map(([id, stationId]) => {
      const user = config.users.find((item: { id: string }) => item.id === id);
      return { c: 'users', op: 'upsert', id, baseV: user.v, d: { ...user.d, stationId } };
    }));
    const now = new Date().toISOString();
    await sync([original, local, remote, weak].map(story => ({
      c: 'stories', id: story.id, op: 'upsert', d: { ...story, description: 'ملف تغطية تجريبي',
        slug: story.id, keywords: story === weak ? terms.slice(0, 1) : terms,
        categoryId: 'cat-2', priority: 'NORMAL', status: 'ACTIVE', createdAt: now, startedAt: now, updatedAt: now, createdBy: 'usr-1',
      },
    })));
    const recorded = (await snapshot()).stories;
    const editor = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
    accounts.push(editor);
    const colleague = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    accounts.push(colleague);
    expect((await colleague.page.request.get(route(original.id))).status()).toBe(404);
    await openRoom(colleague.page, remote.title);
    const otherPanel = colleague.page.getByRole('region', { name: 'علاقات التغطية', exact: true });
    await otherPanel.getByRole('button', { name: 'فحص العلاقات', exact: true }).click();
    await expect(otherPanel.getByText('لا توجد أدلة كافية لاقتراح علاقة جديدة.')).toBeVisible();
    await expect(colleague.page.getByText(local.title, { exact: true })).toHaveCount(0);

    const { page } = editor;
    const posts: string[] = [];
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().endsWith('/relationships')) posts.push(request.url());
    });
    await openRoom(page, original.title);
    const panel = page.getByRole('region', { name: 'علاقات التغطية', exact: true });
    const inspect = panel.getByRole('button', { name: 'فحص العلاقات', exact: true });
    const accept = panel.getByRole('button', { name: 'اعتماد العلاقة', exact: true });
    await inspect.click();
    const suggestion = panel.getByRole('list', { name: 'اقتراحات العلاقات', exact: true });
    await expect(suggestion.getByRole('listitem')).toHaveCount(1);
    await expect(suggestion.getByText(local.title, { exact: true })).toBeVisible();
    await expect(suggestion.getByText('تشابه محتمل', { exact: true })).toBeVisible();
    await expect(suggestion.getByText(/الكلمات المفتاحية المشتركة: الانتخابات المحلية، المشاركة الشبابية/)).toBeVisible();
    await expect(panel.getByText(remote.title, { exact: true })).toHaveCount(0);
    if (process.env.MADAR_WORKSPACE_SCREENSHOTS === 'true') {
      await panel.screenshot({ path: testInfo.outputPath('coverage-relations-desktop.png'), animations: 'disabled' });
    }
    await suggestion.getByRole('button', { name: 'رفض الاقتراح', exact: true }).click();
    await expect(panel.getByText('رُفض الاقتراح في هذه المراجعة.')).toBeVisible();
    await expect(accept).toHaveCount(0);
    expect(posts).toEqual([]);
    expect((await (await administrator.page.request.get(route(original.id))).json()).data.saved).toEqual([]);

    let entered!: () => void;
    let release!: () => void;
    const reached = new Promise<void>(resolve => { entered = resolve; });
    const hold = new Promise<void>(resolve => { release = resolve; });
    const delayed = async (intercept: Route) => {
      const reply = await intercept.fetch();
      entered();
      await hold;
      await intercept.fulfill({ response: reply }).catch(() => undefined);
    };
    const matcher = '**' + route(original.id);
    await page.route(matcher, delayed);
    try {
      await inspect.click();
      await reached;
      await page.getByRole('tab', { name: 'ملف التغطية', exact: true }).click();
      await expect(panel).toHaveCount(0);
    } finally {
      release();
      await page.unroute(matcher, delayed);
    }
    await page.getByRole('tab', { name: 'غرفة العمليات', exact: true }).click();
    await expect(inspect).toBeVisible();
    await expect(accept).toHaveCount(0);
    expect(posts).toEqual([]);
    expect((await (await administrator.page.request.get(route(original.id))).json()).data.saved).toEqual([]);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await inspect.click();
    await accept.click();
    const saved = panel.getByRole('list', { name: 'علاقات معتمدة', exact: true });
    await expect(saved.getByRole('button', { name: local.title, exact: true })).toBeVisible();
    await expect(panel.getByText('اعتُمدت العلاقة بين التغطيتين.')).toBeVisible();
    expect(posts).toHaveLength(1);
    const linked = (await (await editor.page.request.get(route(local.id))).json()).data.saved;
    expect(linked).toMatchObject([{ storyId: original.id, kind: 'possible-similarity' }]);
    expect((await snapshot()).stories).toEqual(recorded);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (process.env.MADAR_WORKSPACE_SCREENSHOTS === 'true') {
      await panel.screenshot({ path: testInfo.outputPath('coverage-relations-phone.png'), animations: 'disabled' });
    }
    await saved.getByRole('button', { name: local.title, exact: true }).click();
    await expect(page.getByRole('heading', { name: 'ملف التغطية: ' + local.title, exact: true })).toBeVisible();
    expect(editor.errors).toEqual([]);
    expect(colleague.errors).toEqual([]);
  } finally {
    for (const account of accounts.reverse()) await account.close();
  }
});

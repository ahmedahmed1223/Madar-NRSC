import { expect, test, type Page } from '@playwright/test';
import { openNav, signIn } from './helpers';

async function episodeRows(page: Page) {
  const response = await page.request.get('/api/v1/data');
  expect(response.ok()).toBe(true);
  return (await response.json()).collections.episodes as {
    id: string;
    v: number;
    d: { title: string; description?: string; status: string };
  }[];
}

async function openEditableEpisode(page: Page) {
  const episode = (await episodeRows(page)).find(row => row.d.status === 'READY_FOR_BROADCAST');
  expect(episode).toBeDefined();
  await openNav(page, 'الحلقات');
  await page.getByRole('button', { name: `تعديل بيانات الحلقة: ${episode!.d.title}`, exact: true }).click();
  await expect(page.getByRole('button', { name: 'حفظ بيانات الحلقة', exact: true })).toBeEnabled();
  return episode!;
}

test('390px episode editor links inline validation to the input and keeps the draft', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const episode = await openEditableEpisode(page);
    const title = page.getByLabel(/عنوان موضوع الحلقة/);
    const desc = page.getByLabel('مقدمة ووصف الحلقة');
    const draft = 'يبقى هذا الوصف عند تصحيح عنوان الحلقة.';
    await desc.fill(draft);
    await title.fill(' ');
    await page.getByRole('button', { name: 'حفظ بيانات الحلقة', exact: true }).click();
    await expect(title).toHaveAttribute('aria-invalid', 'true');
    await expect(title).toHaveAccessibleDescription('اكتب عنوان الحلقة.');
    await expect(title).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(desc).toHaveValue(draft);
    expect((await episodeRows(page)).find(row => row.id === episode.id)?.v).toBe(episode.v);
    await title.fill(episode.d.title);
    await expect(title).not.toHaveAttribute('aria-invalid', 'true');
    await expect(desc).toHaveValue(draft);
  } finally {
    await close();
  }
});

test('desktop episode Ctrl+S confirms a server save without leaving or changing episode status', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    const episode = await openEditableEpisode(page);
    const desc = page.getByLabel('مقدمة ووصف الحلقة');
    const first = 'حفظ أول لوصف الحلقة ' + Date.now();
    const second = first + ' ثم تعديل ثانٍ';
    const path = new URL(page.url()).pathname;
    await desc.fill(first);
    await desc.press('Control+s');
    const saved = async () => (await episodeRows(page)).find(row => row.id === episode.id);
    await expect.poll(async () => (await saved())?.d.description).toBe(first);
    await expect(page.getByRole('heading', { name: 'تعديل بيانات الحلقة', exact: true })).toBeVisible();
    await expect(desc).toHaveValue(first);
    await expect(desc).toBeFocused();
    expect(await saved()).toMatchObject({ d: { status: episode.d.status } });
    expect(new URL(page.url()).pathname).toBe(path);
    await desc.fill(second);
    await desc.press('Control+s');
    await expect.poll(async () => (await saved())?.d.description).toBe(second);
    await expect(desc).toHaveValue(second);
    await expect(page.getByText('تغييرات غير محفوظة لدى الخادم؛ نسخة الاستعادة محفوظة على هذا الجهاز.', { exact: true })).toHaveCount(0);
    const unchanged = await saved();
    await desc.press('Control+s');
    await expect(desc).toBeFocused();
    expect(await saved()).toEqual(unchanged);
    await page.getByRole('button', { name: 'حفظ بيانات الحلقة', exact: true }).click();
    await expect(desc).toHaveCount(0);
  } finally {
    await close();
  }
});

test('episode workspace Ctrl+S does not write from an account with view-only permissions', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  let reader: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const episode = (await episodeRows(admin.page))[0];
    const data = await (await admin.page.request.get('/api/v1/data')).json();
    const producer = data.collections.users.find((row: { d: { email: string } }) => row.d.email === 'producer@akhbar.tv');
    const setup = await admin.page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'users', op: 'upsert', id: producer.id, baseV: producer.v, d: {
        ...producer.d, customPermissions: ['episodes.view', '!episodes.edit', '!rundown.edit', '!rundown.reorder', '!rundown.presenter_teleprompter'],
      } }] },
    });
    expect((await setup.json()).results).toMatchObject([{ ok: true }]);
    reader = await signIn(browser, 'producer@akhbar.tv');
    await reader.page.goto('/episodes/' + episode.id);
    await expect(reader.page.getByRole('heading', { name: episode.d.title, exact: true })).toBeVisible();
    await expect(reader.page.getByRole('button', { name: 'تعديل بيانات الحلقة', exact: true })).toHaveCount(0);
    const writes: string[] = [];
    reader.page.on('request', request => {
      if (!request.url().endsWith('/api/v1/data/sync')) return;
      const ops = request.postDataJSON()?.ops as { c: string }[] | undefined;
      if (ops?.some(op => op.c === 'episodes')) writes.push(request.url());
    });
    await reader.page.keyboard.press('Control+s');
    const saved = (await episodeRows(admin.page)).find(row => row.id === episode.id);
    expect(saved).toEqual(episode);
    expect(writes).toEqual([]);
  } finally {
    await reader?.close();
    await admin.close();
  }
});

test('episode recovery keeps a missing required date and unsaved description from 390px to 1440px', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const episode = await openEditableEpisode(page);
    const saved = async () => (await episodeRows(page)).find(row => row.id === episode.id);
    const form = page.getByRole('region', { name: 'تعديل بيانات الحلقة', exact: true });
    const date = form.getByLabel('تاريخ البث المقرر', { exact: true });
    const description = form.getByLabel('مقدمة ووصف الحلقة', { exact: true });
    const save = form.getByRole('button', { name: 'حفظ بيانات الحلقة', exact: true });
    const cancel = form.getByRole('button', { name: 'إلغاء', exact: true });
    const edit = page.getByRole('button', { name: `تعديل بيانات الحلقة: ${episode.d.title}`, exact: true });
    const restored = form.getByRole('status').filter({ hasText: 'استُعيدت مسودة محلية' });
    const originalDate = await date.inputValue();
    const localDescription = 'وصف تجريبي لاستعادة الحلقة ' + Date.now();
    expect(originalDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    await description.fill(localDescription);
    await date.fill('');
    await save.click();
    await expect(date).toHaveAccessibleDescription('اختر تاريخ البث.');
    await expect(date).toHaveAttribute('aria-invalid', 'true');
    await expect(date).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(description).toHaveValue(localDescription);
    expect(await saved()).toEqual(episode);
    await cancel.click();
    await expect(form).toHaveCount(0);
    await expect(edit).toBeVisible();

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload();
    await edit.click();
    await expect(save).toBeEnabled();
    await expect(restored).toBeVisible();
    await expect(date).toHaveValue('');
    await expect(description).toHaveValue(localDescription);
    await description.press('Control+s');
    await expect(date).toHaveAccessibleDescription('اختر تاريخ البث.');
    await expect(date).toBeFocused();
    expect(await saved()).toEqual(episode);

    await date.fill(originalDate);
    await expect(date).not.toHaveAttribute('aria-invalid', 'true');
    await description.press('Control+s');
    await expect.poll(async () => (await saved())?.d.description).toBe(localDescription);
    expect(await saved()).toMatchObject({ v: episode.v + 1,
      d: { title: episode.d.title, broadcastDate: originalDate, status: episode.d.status } });
    await expect(form).toBeVisible();
    await expect(restored).toHaveCount(0);

    await cancel.click();
    await expect(form).toHaveCount(0);
    await expect(edit).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await edit.click();
    await expect(save).toBeEnabled();
    await expect(description).toHaveValue(localDescription);
    await expect(date).toHaveValue(originalDate);
    await expect(restored).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

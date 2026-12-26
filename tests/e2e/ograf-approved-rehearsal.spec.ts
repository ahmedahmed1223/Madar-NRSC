import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('approved off-air rehearsal uses the pinned fields, updates on command, re-enters and falls back to the poster', async ({ browser }) => {
  // Rehearsal belongs to a station and department, including with a mocked library.
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const { collections } = await (await admin.page.request.get('/api/v1/data')).json();
  const user = collections.users.find((row: { id: string }) => row.id === 'usr-2');
  const update = await admin.page.request.post('/api/v1/data/sync', {
    headers: { 'X-NRCS-Client': 'web' },
    data: { ops: [{ c: 'users', id: user.id, op: 'upsert', baseV: user.v,
      d: { ...user.d, stationId: 'gaza', departmentId: 'newsroom', role: 'EDITOR',
        customPermissions: ['media.view', 'bulletins.view', 'bulletins.manage', 'bulletins.edit'] } }] },
  });
  expect((await update.json()).results).toMatchObject([{ ok: true }]);
  await admin.close();
  const { page, close, errors } = await signIn(browser, user.d.email, {
    serviceWorkers: 'block', viewport: { width: 390, height: 844 },
  });
  const native = '1822ba52-56fc-4954-883e-461a9507d013';
  const external = '19927df0-48cc-45a9-a201-a1c54661eff9';
  const fields = [{ key: 'guest', label: 'اسم ضيف البروفة', minLength: 2, maxLength: 80, required: true }];
  const document = { schemaVersion: 1, name: 'شارة الضيف', aspectRatio: '16:9',
    layers: [{ id: 'guest', kind: 'text', field: 'guest', value: 'اسم افتراضي', color: '#ffffff',
      alignment: 'right', direction: 'rtl', fontSize: 72, width: 1600, height: 100, x: 100, y: 820, startMs: 0, endMs: 500 }] };
  const requests: string[] = [];
  try {
    await page.route('**/api/v1/graphics-studio/drafts/**', route => {
      const request = route.request();
      const path = request.url().split('/drafts/')[1];
      requests.push(request.method() + ' ' + path);
      if (path === 'library') return route.fulfill({ json: { items: [
        { id: native, revision: 2, name: document.name }, { id: external, revision: 5, name: 'استوديو خارجي' },
      ] } });
      if (path === 'library/' + native + '/editorial-fields') return route.fulfill({ json: { revision: 2, fields, document } });
      if (path === 'library/' + native + '/rehearsal/2') return route.fulfill({ json: { studioUrl: '', source: JSON.stringify(document), fields } });
      if (path === 'library/' + external + '/editorial-fields') return route.fulfill({ json: { revision: 5, fields } });
      if (path === 'library/' + external + '/rehearsal/5') return route.fulfill({ status: 403,
        json: { error: 'البروفة متاحة لمصمّم القالب فقط.', code: 'OGRAF_REHEARSAL_POSTER_ONLY', fallback: 'poster' } });
      if (path === 'library/' + external + '/poster/5') return route.fulfill({ contentType: 'image/png',
        body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64') });
      return route.abort();
    });
    await page.goto('/bulletins');
    await page.getByRole('tab', { name: 'نشرات اليوم' }).click();
    await page.getByRole('button', { name: 'نشرة جديدة', exact: true }).click();
    const form = page.locator('#form-page-root');
    await form.getByRole('radio', { name: /نشرة فارغة/ }).click();
    await form.getByLabel('عنوان النشرة', { exact: true }).fill('اختبار بروفة القالب المعتمد');
    await form.getByRole('button', { name: 'إنشاء وفتح الرانداون' }).click();
    await page.getByRole('button', { name: 'قصة جديدة', exact: true }).click();
    await page.getByRole('menuitem', { name: /تقرير/ }).first().click();
    const editor = page.getByTestId('story-editor');
    const picker = editor.getByRole('combobox', { name: 'قالب من مكتبة الجرافيك المعتمدة' });
    const guest = editor.getByRole('textbox', { name: /اسم ضيف البروفة/ });
    const open = editor.getByRole('button', { name: 'بروفة خارج الهواء' });
    await expect(picker).toBeVisible();
    await picker.selectOption(native);
    await expect(guest).toBeVisible();
    expect(requests.some(path => path.includes('/rehearsal/'))).toBe(false);
    await open.click();
    const stage = editor.getByRole('region', { name: 'بروفة القالب خارج الهواء' });
    const enter = stage.getByRole('button', { name: 'دخول', exact: true });
    const update = stage.getByRole('button', { name: 'تحديث النص' });
    const exit = stage.getByRole('button', { name: 'خروج', exact: true });
    await expect(enter).toBeDisabled();
    await guest.fill('ليلى أحمد');
    await enter.click();
    await expect(stage.getByText('ليلى أحمد')).toBeVisible();
    await expect(enter).toBeDisabled();
    await guest.fill('مريم خليل');
    await expect(stage.getByText('ليلى أحمد')).toBeVisible();
    await update.click();
    await expect(stage.getByText('مريم خليل')).toBeVisible();
    await guest.fill('');
    await expect(update).toBeDisabled();
    await exit.click();
    await expect(stage.getByText('مريم خليل')).toHaveCount(0);
    await guest.fill('رامي يوسف');
    await enter.click();
    await expect(stage.getByText('رامي يوسف')).toBeVisible();
    expect(await stage.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    await picker.selectOption(external);
    await expect(stage).toHaveCount(0);
    await expect(guest).toHaveValue('');
    await guest.fill('ضيف آخر');
    await open.click();
    await expect(stage).toContainText('البروفة متاحة لمصمّم القالب فقط.');
    await expect(stage.locator('iframe')).toHaveCount(0);
    await editor.getByRole('button', { name: 'معاينة صورة القالب' }).click();
    await expect(editor.getByRole('img', { name: 'صورة القالب المعتمد' })).toBeVisible();
    await expect(guest).toHaveValue('ضيف آخر');
    expect(requests.filter(path => path.includes('/rehearsal/'))).toEqual([
      'GET library/' + native + '/rehearsal/2', 'GET library/' + external + '/rehearsal/5',
    ]);
    expect(requests.every(path => path.startsWith('GET library'))).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

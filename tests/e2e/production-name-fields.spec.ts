import { expect, test } from '@playwright/test';
import { signIn, openNav } from './helpers';
test.use({ actionTimeout: 10_000 });
test('production suggestions reach editorial forms without replacing historical/free-text names', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  const token = Date.now(); const name = `مذيع للقوائم ${token}`; const studioName = `استديو للقوائم ${token}`;
  const send = async (ops: any[]) => {
    const response = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops } });
    expect((await response.json()).results.every((r: any) => r.ok)).toBe(true);
  };
  try {
    await send([{ c: 'productionPeople', op: 'upsert', id: `field-person-${token}`, d: { id: `field-person-${token}`, name, roles: ['PRESENTER', 'DIRECTOR'], active: true } },
      { c: 'resources', op: 'upsert', id: `field-studio-${token}`, d: { id: `field-studio-${token}`, name: studioName, kind: 'STUDIO', isActive: true } }]);
    await openNav(page, 'البرامج');
    await page.getByRole('button', { name: 'إضافة برنامج جديد', exact: true }).click();
    await page.locator('#program-presenter-assignment').selectOption('ASSIGNED');
    const presenter = page.locator('#program-presenter-input');
    const studio = page.locator('#program-studio-input');
    await expect.poll(async () => page.locator(`datalist#${await presenter.getAttribute('list')} option`).allTextContents()).toContain(name);
    await expect(studio.locator('option', { hasText: studioName })).toHaveCount(1);
    await presenter.fill('مذيع تاريخي غير مسجل');
    const data = await (await page.request.get('/api/v1/data')).json();
    const person = data.collections.productionPeople.find((r: any) => r.id === `field-person-${token}`);
    await send([{ c: 'productionPeople', op: 'upsert', id: person.id, baseV: person.v, d: { ...person.d, active: false, name: 'اسم معدل' } }]);
    await expect(presenter).toHaveValue('مذيع تاريخي غير مسجل');
    await expect.poll(async () => page.locator(`datalist#${await presenter.getAttribute('list')} option`).allTextContents()).not.toContain(name);
    await page.keyboard.press('Escape');
    await openNav(page, 'النشرات');
    await page.getByRole('button', { name: 'نشرة جديدة', exact: true }).click();
    const anchors = page.getByLabel('المذيعون (افصل بفاصلة)', { exact: true });
    await anchors.fill('مذيع سابق، ');
    const options = page.locator(`datalist#${await anchors.getAttribute('list')} option`);
    await expect.poll(async () => options.count()).toBeGreaterThan(0);
    expect((await options.allTextContents()).every(option => option.startsWith('مذيع سابق، '))).toBe(true);
    await expect(anchors).toHaveValue('مذيع سابق، ');
  } finally { await close(); }
});

test('explicitly unassigned program survives reopening and does not assign the episode creator', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  const title = 'برنامج خيارات الإنتاج ' + Date.now();
  const episode = 'حلقة بلا طاقم أو استديو ' + Date.now();
  const data = async () => (await page.request.get('/api/v1/data')).json();
  try {
    const initial = await data();
    const bookings = initial.collections.bookings.map((row: { id: string }) => row.id).sort();
    const producer = initial.collections.users.find((row: { d: { role: string; isActive?: boolean } }) =>
      row.d.role === 'PRODUCER' && row.d.isActive !== false);
    await openNav(page, 'البرامج');
    await page.getByRole('button', { name: 'إضافة برنامج جديد', exact: true }).click();
    const presenterChoice = page.locator('#program-presenter-assignment');
    const producerChoice = page.locator('#program-producer-input');
    const studioChoice = page.locator('#program-studio-input');
    await expect(presenterChoice).toHaveValue('LATER');
    await expect(producerChoice).toHaveValue('LATER');
    await expect(studioChoice).toHaveValue('LATER');
    expect(producer).toBeTruthy();
    await expect(producerChoice.locator('option[value="user:' + producer.id + '"]')).toHaveCount(1);
    await page.locator('#program-name-input').fill(title);
    const manageTypes = page.getByRole('link', { name: 'إدارة أنواع البرامج (تبويب جديد)', exact: true });
    await expect(manageTypes).toHaveAttribute('href', '/settings/programme-types');
    await expect(manageTypes).toHaveAttribute('target', '_blank');
    const [settingsTab] = await Promise.all([page.waitForEvent('popup'), manageTypes.click()]);
    await expect(settingsTab.getByRole('heading', { name: 'أنواع البرامج', exact: true })).toBeVisible();
    await settingsTab.close();
    await expect(page.locator('#program-name-input')).toHaveValue(title);
    await presenterChoice.selectOption('NONE');
    await producerChoice.selectOption('NONE');
    await studioChoice.selectOption('NONE');
    await page.getByRole('button', { name: 'إنشاء البرنامج', exact: true }).click();
    const edit = page.getByRole('button', { name: 'تعديل بيانات البرنامج: ' + title, exact: true });
    await expect(edit).toBeVisible();
    await edit.click();
    await expect(presenterChoice).toHaveValue('NONE');
    await expect(producerChoice).toHaveValue('NONE');
    await expect(studioChoice).toHaveValue('NONE');
    const saved = (await data()).collections.programs.find((row: { d: { name: string } }) => row.d.name === title);
    expect(saved.d).toMatchObject({ presenterAssignment: 'NONE', producerAssignment: 'NONE', studioAssignment: 'NONE',
      presenterId: '', presenterName: '', producerId: '', producerName: '', studioName: '' });
    await page.keyboard.press('Escape');
    await openNav(page, 'الحلقات');
    await page.getByRole('button', { name: /حلقة جديدة/ }).first().click();
    await page.locator('#episode-program-select').selectOption(saved.id);
    await expect(page.getByLabel('مقدم الحلقة', { exact: true })).toHaveValue('');
    await page.getByLabel(/عنوان موضوع الحلقة/).fill(episode);
    await page.getByRole('button', { name: 'بدء إعداد الحلقة', exact: true }).click();
    await expect.poll(async () => (await data()).collections.episodes.find((row: { d: { title: string } }) => row.d.title === episode)?.d)
      .toMatchObject({ programId: saved.id, presenterId: '', presenterName: '', producerId: '', producerName: '', studioName: '' });
    expect((await data()).collections.bookings.map((row: { id: string }) => row.id).sort()).toEqual(bookings);
    await openNav(page, 'البرامج');
    await edit.click();
    await presenterChoice.selectOption('LATER');
    await producerChoice.selectOption('user:' + producer.id);
    await studioChoice.selectOption('LATER');
    await page.getByRole('button', { name: 'حفظ التعديلات', exact: true }).click();
    await expect(edit).toBeVisible();
    await edit.click();
    await expect(presenterChoice).toHaveValue('LATER');
    await expect(producerChoice).toHaveValue('user:' + producer.id);
    await expect(studioChoice).toHaveValue('LATER');
    const updated = (await data()).collections.programs.find((row: { id: string }) => row.id === saved.id);
    expect(updated.d).toMatchObject({ presenterAssignment: 'LATER', presenterId: '', presenterName: '',
      producerAssignment: 'ASSIGNED', producerId: producer.id, producerName: producer.d.fullName,
      studioAssignment: 'LATER', studioName: '' });
  } finally { await close(); }
});

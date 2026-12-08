import { expect, test } from '@playwright/test';
import { signIn, openNav } from './helpers';
test.use({ actionTimeout: 10_000 });
test('program uses staff and resources while bulletins keep production-list suggestions', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  const token = Date.now();
  const external = `مذيع للقوائم ${token}`;
  const sameName = `اسمان متطابقان ${token}`;
  const studioName = `استديو للقوائم ${token}`;
  const title = `برنامج من دليل الموظفين ${token}`;
  const resourceId = `field-studio-${token}`;
  const collect = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
  const send = async (ops: any[]) => {
    const response = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops } });
    expect((await response.json()).results).toMatchObject(ops.map(() => ({ ok: true })));
  };
  try {
    const initial = await collect();
    const one = initial.users.find((row: any) => row.id === 'usr-5');
    const two = initial.users.find((row: any) => row.id === 'usr-6');
    await send([
      { c: 'users', op: 'upsert', id: one.id, baseV: one.v, d: { ...one.d, fullName: sameName, stationId: 'gaza' } },
      { c: 'users', op: 'upsert', id: two.id, baseV: two.v, d: { ...two.d, fullName: sameName, stationId: 'beirut', role: 'PRESENTER', departmentId: 'presenters' } },
      { c: 'productionPeople', op: 'upsert', id: `field-person-${token}`, d: { id: `field-person-${token}`, name: external, roles: ['PRESENTER', 'DIRECTOR'], active: true } },
      { c: 'resources', op: 'upsert', id: resourceId, d: { id: resourceId, name: studioName, kind: 'STUDIO', isActive: true } },
    ]);
    await page.reload();
    await openNav(page, 'البرامج');
    await page.getByRole('button', { name: 'إضافة برنامج جديد', exact: true }).click();
    await page.locator('#program-name-input').fill(title);
    await page.locator('#program-presenter-assignment').selectOption('ASSIGNED');
    const presenter = page.locator('#program-presenter-input');
    const studio = page.locator('#program-studio-input');
    await expect(presenter.locator(`option[value="user:${one.id}"]`)).toContainText(/غزة/);
    await expect(presenter.locator(`option[value="user:${two.id}"]`)).toContainText(/بيروت/);
    await expect(presenter.locator('option', { hasText: external })).toHaveCount(0);
    const presenterSearch = page.getByRole('searchbox', { name: 'بحث: اسم مقدم البرنامج' });
    await presenterSearch.fill('بيروت');
    await expect(presenter.locator(`option[value="user:${one.id}"]`)).toHaveCount(0);
    await expect(presenter.locator(`option[value="user:${two.id}"]`)).toHaveCount(1);
    await presenterSearch.press('Enter');
    await expect(page.locator('#program-name-input')).toHaveValue(title);
    await presenter.selectOption('user:' + two.id);
    await presenterSearch.fill('لا اسم يطابق هذه الكلمات');
    await expect(presenter).toHaveValue('user:' + two.id);
    await expect(page.getByText('لا توجد خيارات مطابقة.')).toBeVisible();
    await page.getByRole('searchbox', { name: 'بحث: الاستوديو' }).fill(studioName);
    await expect(studio.locator('option[value="NONE"]')).toHaveCount(1);
    await studio.selectOption('studio:' + studioName);
    await page.getByRole('button', { name: 'إنشاء البرنامج', exact: true }).click();
    const edit = page.getByRole('button', { name: 'تعديل بيانات البرنامج: ' + title, exact: true });
    await expect(edit).toBeVisible();
    await edit.click();
    await expect(presenter).toHaveValue('user:' + two.id);
    await expect(studio).toHaveValue('studio:' + studioName);
    await page.keyboard.press('Escape');
    const current = await collect();
    const saved = current.programs.find((row: any) => row.d.name === title);
    expect(saved.d).toMatchObject({ presenterId: two.id, presenterName: sameName, studioName });
    const resource = current.resources.find((row: any) => row.id === resourceId);
    await send([{ c: 'resources', op: 'delete', id: resource.id, baseV: resource.v }]);
    await page.reload();
    await edit.click();
    await expect(studio.locator('option:checked')).toContainText('الاستديو المحفوظ');
    await page.locator('#program-desc-textarea').fill('وصف لا يمس الاستديو المحفوظ');
    await page.getByRole('button', { name: 'حفظ التعديلات', exact: true }).click();
    await expect(edit).toBeVisible();
    expect((await collect()).programs.find((row: any) => row.id === saved.id).d).toMatchObject({ studioName });
    await openNav(page, 'النشرات');
    await page.getByRole('button', { name: 'نشرة جديدة', exact: true }).click();
    const anchors = page.getByLabel('المذيعون (افصل بفاصلة)', { exact: true });
    await anchors.fill('مذيع سابق، ');
    const options = page.locator(`datalist#${await anchors.getAttribute('list')} option`);
    await expect.poll(async () => options.allTextContents()).toContain('مذيع سابق، ' + external);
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
    await page.getByRole('searchbox', { name: 'بحث: المنتج المنفذ' }).fill(producer.d.fullName);
    await expect(producerChoice.locator('option[value="LATER"]')).toHaveCount(1);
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

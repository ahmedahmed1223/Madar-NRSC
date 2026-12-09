import { expect, test } from '@playwright/test';
import { addDaysIso } from '../../src/shared/dates';
import { signIn, stationDay } from './helpers';

test('the template shortlist evaluates an overnight appointment without suggesting outside or revoked accounts', async ({ browser }, info) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, timezoneId: 'Asia/Gaza' });
  const { page } = admin;
  try {
    const data = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
    const initial = await data();
    const write = async (c: string, id: string, d: object, baseV?: number) => {
      const response = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' },
        data: { ops: [{ c, id, op: 'upsert', d, baseV }] } });
      const item = (await response.json()).results[0];
      expect(item.ok, item.message).toBe(true);
      return item.row;
    };
    const next = addDaysIso(await stationDay(page), 3);
    const rosterDate = addDaysIso(next, -1);
    const users = initial.users as { id: string; v: number; d: { id: string; departmentId: string } }[];
    const duplicate = 'اسم متطابق لاختبار نطاق الترشيح';
    const temp = 'موظف بتفويض مؤقت';
    for (const [id, name, station, roles, grants] of [
      ['usr-3', duplicate, 'gaza', { news: 'PREPARER' }, undefined],
      ['usr-4', duplicate, 'beirut', { news: 'PREPARER' }, undefined],
      ['usr-6', temp, 'gaza', {}, { news: { expiresAt: next + 'T18:00:00Z', permissions: ['skipOptionalSteps'] } }],
    ] as const) {
      const user = users.find(row => row.id === id)!;
      await write('users', id, { ...user.d, fullName: name, stationId: station, role: 'JOURNALIST', departmentId: 'newsroom',
        workflowRoles: roles, workflowDelegations: grants, bio: 'بيان خاص لا يدخل في الاقتراح', phone: '0500009999' }, user.v);
    }
    const rowId = [rosterDate, 'newsroom', 'NIGHT', 'usr-3'].join(':');
    await write('roster', rowId, { id: rowId, date: rosterDate, stationId: 'gaza', departmentId: 'newsroom', shift: 'NIGHT',
      userId: 'usr-3', userName: duplicate, notes: 'ملاحظة مناوبة لا تظهر في الترشيح' });
    const templateId = 'candidate-scope-overnight';
    await write('workflowTemplates', templateId, { id: templateId, kind: 'NEWS', track: 'news', priority: 'NORMAL', name: 'تغطية عبر نوبة ليلية',
      steps: [{ id: 'edit', type: 'edit', complexity: 1, rule: { kind: 'ROLE', role: 'JOURNALIST' } }] });

    await page.goto('/cards');
    await page.getByRole('button', { name: 'تكليف من قالب', exact: true }).click();
    await page.getByLabel('القالب', { exact: true }).selectOption(templateId);
    const station = page.getByLabel('محطة الاقتراح والإسناد المفتوح', { exact: true });
    await expect(station).toHaveAccessibleDescription(/اختيار موظف بالاسم يتبع محطته وصلاحيات الإسناد/);
    await station.selectOption({ label: 'دون محطة محددة' });
    const shortlist = page.getByRole('region', { name: 'اقتراحات منفّذ الخطوة' });
    await expect(shortlist).toContainText('حدّد محطة لعرض اقتراحات منها.');
    await expect(shortlist.getByRole('listitem')).toHaveCount(0);
    await station.selectOption('gaza');
    await page.getByLabel('عنوان التكليف *', { exact: true }).fill('مسودة ترشيح لا تُنشئ تكليفًا');
    await page.screenshot({ path: info.outputPath('picker-390-before-time.png'), animations: 'disabled' });
    const option = shortlist.getByRole('listitem').filter({ hasText: duplicate });
    await expect(shortlist).toBeVisible();
    await expect(option).toHaveCount(1);
    await expect(option).toContainText('غزة');
    await expect(shortlist).not.toContainText('بيروت');
    await expect(option).not.toContainText('على الدوام عند الموعد');
    const selected = await page.locator('#asg-pick-edit').inputValue();
    await page.getByLabel('موعد التسليم', { exact: true }).fill(next + 'T01:00');
    await expect(option).toContainText('على الدوام عند الموعد');
    await expect(shortlist).toContainText(temp);
    await expect(shortlist).not.toContainText(/0500009999|ملاحظة مناوبة|بيان خاص/);
    await expect(page.locator('#asg-pick-edit')).toHaveValue(selected);
    await page.getByLabel('موعد البث', { exact: true }).fill(next + 'T13:00');
    await expect(shortlist).toContainText('بحسب موعد البث');
    await expect(option).toContainText('خارج الدوام عند الموعد');
    await page.getByLabel('موعد البث', { exact: true }).fill('');
    await expect(option).toContainText('على الدوام عند الموعد');
    const revised = (await data()).users.find((row: { id: string }) => row.id === 'usr-6');
    await write('users', 'usr-6', { ...revised.d, workflowDelegations: {} }, revised.v);
    await expect(shortlist).not.toContainText(temp);
    await expect(option).toContainText('على الدوام عند الموعد');
    const secondUsers = (await data()).users as typeof users;
    expect(secondUsers.find(row => row.id === 'usr-6')).toBeTruthy();
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(option).toBeVisible();
      expect(await page.locator('#asg-station-help').evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
      expect(await shortlist.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
      expect(await shortlist.evaluate(node => getComputedStyle(node).direction)).toBe("rtl");
      await shortlist.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath('picker-' + width + '-with-recommendations.png'), animations: 'disabled' });
    }
    expect((await data()).productionCards.some((row: { d: { title: string } }) => row.d.title === 'مسودة ترشيح لا تُنشئ تكليفًا')).toBe(false);
    expect(admin.errors).toEqual([]);
  } finally { await page.context().close(); }
});

test('the station help distinguishes named work from explicit station and department pools', async ({ browser }) => {
  const { page } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    const id = 'copy-mixed-appointment';
    const title = 'توضيح نطاق ترشيح مختلط';
    const csrf = { 'X-NRCS-Client': 'web' };
    const data = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
    const candidate = (await data()).users.find((row: { id: string }) => row.id === 'usr-3');
    const template = {
      id, kind: 'NEWS', track: 'news', priority: 'NORMAL', name: title,
      steps: [
        { id: 'named', title: 'اختيار بالاسم', type: 'edit', complexity: 1, rule: { kind: 'ASK' } },
        { id: 'station', title: 'إتاحة لمحطة', type: 'edit', complexity: 1, rule: { kind: 'STATION', stationId: 'beirut' } },
        { id: 'desk', title: 'إتاحة لقسم', type: 'edit', complexity: 1, rule: { kind: 'DEPARTMENT', departmentId: 'newsroom' } },
      ],
    };
    const seeded = await page.request.post('/api/v1/data/sync', {
      headers: csrf, data: { ops: [{ c: 'workflowTemplates', id, op: 'upsert', d: template }] },
    });
    expect((await seeded.json()).results[0]).toMatchObject({ ok: true });
    await page.goto('/cards');
    await page.getByRole('button', { name: 'تكليف من قالب', exact: true }).click();
    await page.getByLabel('القالب', { exact: true }).selectOption(id);
    const station = page.getByLabel('محطة الاقتراح والإسناد المفتوح', { exact: true });
    await expect(station).toHaveAccessibleDescription(/إذا اخترت محطةً أو قسمًا داخل خطوة.*اختيار موظف بالاسم يتبع محطته وصلاحيات الإسناد/);
    await station.selectOption('gaza');
    await page.getByLabel('عنوان التكليف *', { exact: true }).fill(title);
    const preview = page.getByRole('region', { name: 'معاينة التكليف' }).getByRole('listitem');
    await expect(preview.nth(0)).toContainText('غير مسندة');
    await page.locator('#asg-pick-named').selectOption(candidate.id);
    await page.locator('#asg-pick-desk').selectOption('d:newsroom');
    await expect(preview.nth(0)).toContainText(candidate.d.fullName);
    await expect(preview.nth(1)).toContainText('متاحة لمحطة بيروت');
    await expect(preview.nth(2)).toContainText(/متاحة لقسم .+ في محطة غزة/);
    expect((await data()).productionCards.some((row: { d: { title: string } }) => row.d.title === title)).toBe(false);
  } finally { await page.context().close(); }
});

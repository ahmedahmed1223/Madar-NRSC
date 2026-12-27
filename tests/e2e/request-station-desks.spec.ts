import { expect, test } from '@playwright/test';
import { departmentsOf } from '../../src/shared/departments';
import { signIn } from './helpers';
import { sync } from './work-controls-helpers';
import { visitScreen } from './ux-navigation';

const sizes = [
  { width: 1366, height: 768 }, { width: 768, height: 1024 },
  { width: 390, height: 844 }, { width: 320, height: 720 },
];
const actors = [
  { id: 'usr-3', role: 'JOURNALIST', email: 'journalist@akhbar.tv' },
  { id: 'usr-2', role: 'EDITOR', email: 'editor@akhbar.tv' },
  { id: 'usr-4', role: 'STATION_MANAGER', email: 'producer@akhbar.tv' },
  { id: 'usr-8', role: 'GENERAL_MANAGER', email: 'director@akhbar.tv' },
  { id: 'usr-1', role: 'SUPER_ADMIN', email: 'admin@akhbar.tv' },
];
const crew = ['usr-6', 'usr-7', 'usr-10'];
const local = 'post-beirut';
const elsewhere = 'post-gaza';

test('five roles can route to the three active Beirut editors on desktop, tablet and phones', async ({ browser }, info) => {
  test.setTimeout(210_000);
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const snapshot = async () => (await (await admin.page.request.get('/api/v1/data')).json()).collections;
  const initial = await snapshot();
  const settings = initial.settings[0];
  const update = (id: string, patch: object) => {
    const row = initial.users.find((item: { id: string }) => item.id === id);
    return { c: 'users', op: 'upsert', id: row.id, baseV: row.v, d: { ...row.d, customRoleId: undefined, ...patch } };
  };
  await sync(admin.page, [
    { c: 'settings', op: 'upsert', id: settings.id, baseV: settings.v, d: {
      ...settings.d, departments: [
        ...departmentsOf(settings.d),
        { id: 'requesters', name: 'تحرير المناوبة', stationIds: ['beirut'], headUserId: 'usr-2' },
        { id: 'branch-beirut', name: 'المكتب', stationIds: ['beirut'] },
        { id: local, name: 'مونتاج بيروت', parentId: 'branch-beirut', workLogType: 'montage' },
        { id: elsewhere, name: 'مونتاج غزة', stationIds: ['gaza'], requestDeskId: 'montage' },
        { id: 'visual-team', name: 'التصميم المحلي', stationIds: ['beirut'], requestDeskId: 'graphics' },
      ],
    } },
    ...actors.filter(actor => actor.role !== 'SUPER_ADMIN').map(actor => update(actor.id, {
      role: actor.role, stationId: 'beirut', departmentId: 'requesters',
      ...(actor.role === 'STATION_MANAGER' ? { stationScopeIds: ['beirut'] } : {}),
      ...(actor.role === 'GENERAL_MANAGER' ? { managedStationIds: ['beirut', 'gaza'] } : {}),
    })),
    ...crew.map(id => update(id, { role: 'MEDIA', stationId: 'beirut', departmentId: local })),
    update('usr-5', { role: 'MEDIA', stationId: 'gaza', departmentId: elsewhere }),
    update('usr-9', { stationId: 'beirut', departmentId: local, role: 'VIEWER', isActive: true }),
  ]);
  try {
    for (const actor of actors) await test.step(actor.role, async () => {
      const { page, close, errors } = actor.role === 'SUPER_ADMIN' ? admin : await signIn(browser, actor.email, { serviceWorkers: 'block' });
      try {
        const { user } = await (await page.request.get('/api/v1/auth/me')).json();
        expect(user.role).toBe(actor.role);
        await visitScreen(page, '/requests');
        const form = page.getByRole('region', { name: 'طلب من قسم', exact: true });
        for (const size of sizes) await test.step(`${size.width}px`, async () => {
          await page.setViewportSize(size);
          await page.getByRole('button', { name: 'طلب جديد', exact: true }).click();
          const station = form.getByLabel('محطة التنفيذ', { exact: true });
          const recipient = form.getByLabel('المستلم', { exact: true });
          const choices = () => recipient.locator('option').evaluateAll(nodes =>
            nodes.map(node => (node as HTMLOptionElement).value).filter(Boolean).sort());
          if (actor.role === 'SUPER_ADMIN') await station.selectOption('beirut');
          await expect(station).toHaveValue('beirut');
          await expect(form.getByText('القسم المنفذ: مونتاج بيروت')).toBeVisible();
          expect(await choices()).toEqual([...crew].sort());
          await recipient.selectOption('usr-7');
          if (actor.role === 'STATION_MANAGER') await expect(station.locator('option[value="gaza"]')).toHaveCount(0);
          if (actor.role === 'GENERAL_MANAGER') {
            await station.selectOption('gaza');
            await expect(recipient).toHaveValue('');
            expect(await choices()).toEqual(['usr-5']);
            await station.selectOption('beirut');
          }
          await form.getByRole('radio', { name: 'جرافيك وشارات' }).click();
          await expect(form.getByText('القسم المنفذ: التصميم المحلي')).toBeVisible();
          await expect(recipient).toHaveValue('');
          expect(await choices()).toEqual([]);
          await form.getByRole('radio', { name: 'مونتاج' }).click();
          expect(await choices()).toEqual([...crew].sort());
          await recipient.selectOption('usr-7');
          const title = 'تنفيذ ' + actor.role + ' ' + size.width;
          await form.getByLabel('العنوان *', { exact: true }).fill(title);
          expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
          if (actor.role === 'EDITOR') await form.getByRole('group', { name: 'جهة التنفيذ' }).screenshot({ path: info.outputPath('beirut-' + size.width + '.png') });
          await form.getByRole('button', { name: 'إرسال الطلب', exact: true }).click();
          await expect(form).toHaveCount(0);
          const saved = (await snapshot()).requests.filter((row: { d: { title: string } }) => row.d.title === title);
          expect(saved).toHaveLength(1);
          expect(saved[0].d).toMatchObject({ type: 'MONTAGE', stationId: 'beirut', departmentId: local, addressedToId: 'usr-7', requesterId: actor.id });
        });
        expect(errors).toEqual([]);
      } finally { if (actor.role !== 'SUPER_ADMIN') await close(); }
    });
    const receiver = await signIn(browser, 'media@akhbar.tv', { serviceWorkers: 'block' });
    try {
      await visitScreen(receiver.page, '/requests');
      await receiver.page.getByRole('tab', { name: /تسليم الوسائط/ }).click();
      await expect(receiver.page.getByRole('article').filter({ hasText: 'تنفيذ JOURNALIST 1366' })).toBeVisible();
      expect(receiver.errors).toEqual([]);
    } finally { await receiver.close(); }
  } finally { await admin.close(); }
});

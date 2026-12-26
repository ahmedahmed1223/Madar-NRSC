import { expect, test, type Locator } from '@playwright/test';
import { addDaysIso } from '../../src/shared/dates';
import { rosterEntryId } from '../../src/shared/roster';
import { signIn, stationDay } from './helpers';

test.use({ actionTimeout: 12_000 });

const fits = async (panel: Locator) => {
  await expect(panel).toBeVisible();
  expect(await panel.evaluate(el => Math.max(el.scrollWidth - el.clientWidth,
    document.documentElement.scrollWidth - window.innerWidth))).toBeLessThanOrEqual(1);
};

test('night shift leave, replacement consent, draft preparation and cancellation preserve the published roster', async ({ browser }, info) => {
  test.setTimeout(135000);
  const [owner, manager, colleague] = await Promise.all(['journalist', 'admin', 'editor'].map(name =>
    signIn(browser, name + '@akhbar.tv', { serviceWorkers: 'block', viewport: { width: 320, height: 700 } })));
  const employee = owner.page, admin = manager.page, peer = colleague.page;
  try {
    const { user } = await (await employee.request.get('/api/v1/auth/me')).json();
    const { user: candidate } = await (await peer.request.get('/api/v1/auth/me')).json();
    const date = addDaysIso(await stationDay(admin), 7);
    const entry = { userId: user.id, userName: user.fullName, departmentId: user.departmentId,
      stationId: user.stationId, date, shift: 'NIGHT' as const };
    const id = rosterEntryId(entry);
    const seed = await admin.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' }, data: { ops: [{ c: 'roster', id, op: 'upsert', d: { id, ...entry } }] },
    });
    expect((await seed.json()).results[0].ok).toBe(true);
    const roster = async () => (await (await admin.request.get('/api/v1/data')).json()).collections.roster;
    const before = await roster();
    const secret = 'إجازة-خاصة-' + 'X'.repeat(190);
    await employee.goto('/my-roster');
    await employee.getByRole('button', { name: 'الفترة التالية' }).click();
    const shift = employee.getByRole('list', { name: 'وردياتي' }).locator('li').filter({ hasText: '22:00 – 06:00' });
    await shift.getByRole('button', { name: 'إجازة لهذه الوردية' }).click();
    const mine = employee.getByRole('region', { name: 'إجازاتي' });
    await expect(mine.getByLabel('تاريخ البداية')).toHaveValue(date);
    await expect(mine.getByLabel('من الساعة')).toHaveValue('22:00');
    await expect(mine.getByLabel('إلى الساعة')).toHaveValue('06:00');
    await expect(mine.getByText(/تنتهي في اليوم التالي/)).toBeVisible();
    await expect(mine.getByText('الورديات المتأثرة (1)')).toBeVisible();
    await mine.getByLabel('ملاحظة خاصة (اختياري)').fill(secret);
    await mine.getByRole('button', { name: 'إرسال طلب الإجازة' }).click();
    await expect(mine.getByText(secret, { exact: false })).toBeVisible();
    await fits(mine);

    await admin.goto('/roster');
    await admin.getByRole('combobox', { name: 'القسم', exact: true }).selectOption(user.departmentId);
    await admin.getByRole('button', { name: 'الأسبوع التالي', exact: true }).click();
    const team = admin.getByRole('region', { name: 'إدارة الإجازات' });
    const row = team.locator('li').filter({ hasText: secret });
    await admin.getByRole('button', { name: /طلبات الإجازة/ }).click();
    await fits(row);
    await fits(team);
    const approve = row.getByRole('button', { name: 'اعتماد', exact: true });
    await approve.click();
    await row.getByLabel('ملاحظة القرار (اختياري)').fill('يجب ألا يبقى هذا القرار');
    const state = team.getByRole('combobox', { name: 'الحالة', exact: true });
    await state.selectOption('REJECTED');
    await expect(row).toHaveCount(0);
    await state.selectOption('ALL');
    await expect(approve).toBeEnabled();
    await expect(row.getByRole('button', { name: 'تأكيد القرار' })).toHaveCount(0);
    if (await row.locator('details').getAttribute('open') === null) await row.locator('summary').click();
    await row.getByRole('combobox', { name: /^بديل/ }).selectOption(candidate.id);
    await row.getByRole('button', { name: 'طلب تغطية', exact: true }).click();
    await expect(approve).toBeDisabled();
    await expect(row.getByText(/بانتظار رد البديل/)).toBeVisible();
    await row.screenshot({ path: info.outputPath('pending-coverage-320.png') });

    await peer.goto('/my-roster');
    await peer.getByRole('button', { name: 'الفترة التالية' }).click();
    const inbox = peer.getByRole('region', { name: 'طلبات التغطية' });
    await fits(inbox);
    await expect(peer.getByText(secret, { exact: false })).toHaveCount(0);
    await inbox.getByRole('button', { name: 'قبول التغطية' }).click();
    await peer.getByRole('alertdialog').getByRole('button', { name: 'قبول التغطية' }).click();
    await expect(inbox.getByText(/وافقت على التغطية/)).toBeVisible();
    const refresh = (panel: Locator) => panel.getByRole('button', { name: 'تحديث', exact: true }).click();
    await refresh(team);
    await expect(row.getByText(/وافق على التغطية/)).toBeVisible();
    await approve.click();
    await expect(row.getByLabel('ملاحظة القرار (اختياري)')).toHaveValue('');
    await row.getByRole('button', { name: 'تأكيد القرار' }).click();
    await row.getByRole('button', { name: 'تجهيز مناوبة البديل' }).click();
    const custom = admin.getByRole('region', { name: 'مناوبة مخصصة' });
    await expect(custom.getByLabel('الموظف')).toHaveValue(candidate.id);
    await expect(custom.getByLabel('تاريخ المناوبة')).toHaveValue(date);
    await expect(custom.getByLabel('البدء')).toHaveValue('22:00');
    await expect(custom.getByLabel('الانتهاء')).toHaveValue('06:00');
    await fits(custom);
    expect(await roster()).toEqual(before);
    await custom.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await refresh(mine);
    await mine.getByRole('button', { name: 'طلب إلغاء الإجازة' }).click();
    await mine.getByRole('button', { name: 'تأكيد القرار' }).click();
    await expect(mine.getByText(/طلب إلغاء قيد المراجعة/)).toBeVisible();
    await refresh(team);
    await row.getByRole('button', { name: 'الموافقة على الإلغاء' }).click();
    await row.getByRole('button', { name: 'تأكيد القرار' }).click();
    await expect(row.getByText('ملغاة', { exact: true })).toBeVisible();
    await refresh(mine);
    await expect(mine.locator('li').filter({ hasText: secret }).getByText('ملغاة', { exact: true })).toBeVisible();
    expect(await roster()).toEqual(before);
    expect([...owner.errors, ...manager.errors, ...colleague.errors]).toEqual([]);
  } finally { await Promise.all([owner.close(), manager.close(), colleague.close()]); }
});

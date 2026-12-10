import { expect, test } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';
import type { Department } from '../../src/shared/departments';

test('admin persists, disables and clears a department escalation override; employee cannot save it', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const employee = await signIn(browser, 'producer@akhbar.tv');
  const { page } = admin;
  const read = async () => (await (await page.request.get('/api/v1/data')).json()).collections.settings[0];
  const department = async () => ((await read()).d.departments as Department[]).find(d => d.id === 'newsroom');
  try {
    await page.setViewportSize({ width: 1536, height: 900 });
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'الهيكل التنظيمي');
    await page.getByRole('group', { name: 'طرق عرض الهيكل التنظيمي' }).getByRole('button', { name: 'مخطط الأقسام', exact: true }).click();
    await page.getByRole('button', { name: 'تحرير مخطط الأقسام' }).click();
    const form = page.getByRole('form', { name: 'الأقسام الإدارية' });
    const field = form.getByRole('spinbutton', { name: 'مهلة تصعيد المهام العاجلة (بالدقائق)' });
    const openDesk = async () => {
      await form.getByRole('region', { name: 'مخطط الأقسام' }).getByRole('button', { name: /غرفة التحرير/ }).first().click();
      await expect(field).toHaveAttribute('id', 'dept-escalation-newsroom');
    };
    const save = async (value: string) => {
      await field.fill(value);
      await form.getByRole('button', { name: 'حفظ الأقسام' }).click();
      await expect(form.getByText('حُفظت الأقسام الإدارية')).toBeVisible();
    };
    await openDesk();
    await expect(field).toHaveValue('');
    await expect(field).toHaveAttribute('placeholder', 'الإعداد العام');
    await save('45');
    await expect.poll(async () => (await department())?.taskEscalationMinutes).toBe(45);

    await page.reload();
    await openDesk();
    await expect(field).toHaveValue('45');
    await expect(field).toHaveAccessibleDescription(/أدخل ٠ لإيقاف التصعيد في هذا القسم/);
    await save('0');
    await expect.poll(async () => (await department())?.taskEscalationMinutes).toBe(0);

    const recorded = await read();
    await employee.page.goto('/settings');
    await expect(employee.page.getByRole('button', { name: 'تحرير مخطط الأقسام' })).toHaveCount(0);
    await expect(employee.page.getByRole('spinbutton', { name: /مهلة تصعيد/ })).toHaveCount(0);
    const refused = await employee.page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'settings', id: recorded.id, op: 'upsert', baseV: recorded.v,
        d: { ...recorded.d, departments: (recorded.d.departments as Department[]).map(d => d.id === 'newsroom' ? { ...d, taskEscalationMinutes: 1 } : d) } }] },
    });
    expect(refused.status()).toBe(200);
    expect((await refused.json()).results[0]).toMatchObject({ ok: false });
    expect((await read()).v).toBe(recorded.v);
    expect((await department())?.taskEscalationMinutes).toBe(0);

    await page.reload();
    await openDesk();
    await expect(field).toHaveValue('0');
    await save('');
    await expect.poll(async () => (await department())?.taskEscalationMinutes).toBeUndefined();
    await page.reload();
    await openDesk();
    await expect(field).toHaveValue('');
    await expect(field).toHaveAttribute('placeholder', 'الإعداد العام');
  } finally {
    await employee.close();
    await admin.close();
  }
});

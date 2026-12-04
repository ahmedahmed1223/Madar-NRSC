import { expect, test } from '@playwright/test';
import { openSettingsSection, signIn } from './helpers';

test('adds a shared storage destination with station and role exceptions on a phone', async ({ browser }) => {
  const session = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 360, height: 800 }, serviceWorkers: 'block' });
  const { page } = session;
  const stations = [{ id: 'gaza', name: 'غزة' }, { id: 'beirut', name: 'بيروت' }];
  const roles = [{ id: 'role-media', name: 'مسؤول الوسائط' }];
  const destinations: Record<string, unknown>[] = [];
  try {
    await page.route('**/api/v1/storage/destinations/configuration', async route => {
      if (route.request().method() === 'POST') {
        const draft = route.request().postDataJSON();
        expect(draft).toMatchObject({ stationId: '*', excludedStationIds: ['beirut'], excludedRoleIds: ['role-media'], writable: false });
        destinations.push({ ...draft, id: 'shared-team', provider: 'gdrive', managed: true });
        await route.fulfill({ status: 201, json: { data: { id: 'shared-team' } } });
        return;
      }
      await route.fulfill({ json: { data: { destinations, stations, exclusionStations: stations, roles, allStations: true,
        accounts: [{ remote: 'drive-team', provider: 'gdrive', label: 'Drive الفريق' }] } } });
    });
    await page.goto('/settings');
    await openSettingsSection(page, 'التخزين');
    await page.getByText('حسابات التخزين والوجهات المتصلة', { exact: true }).click();
    await page.getByRole('textbox', { name: 'اسم الوجهة' }).fill('مكتبة مشتركة');
    await page.getByRole('combobox', { name: 'حساب التخزين', exact: true }).selectOption('drive-team');
    await page.getByRole('combobox', { name: 'المحطة', exact: true }).selectOption({ label: 'كل المحطات' });
    await page.getByText('ما عدا المحطات أو الأدوار التالية', { exact: true }).click();
    await page.getByRole('group', { name: 'المحطات المستثناة' }).getByRole('checkbox', { name: 'بيروت', exact: true }).check();
    await page.getByRole('group', { name: 'الأدوار المستثناة' }).getByRole('checkbox', { name: 'مسؤول الوسائط', exact: true }).check();
    await page.getByRole('button', { name: 'إضافة وجهة', exact: true }).click();
    const saved = page.getByRole('region', { name: 'الوجهات المحفوظة' });
    await expect(saved.getByText('ما عدا بيروت، مسؤول الوسائط')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  } finally { await session.close(); }
});

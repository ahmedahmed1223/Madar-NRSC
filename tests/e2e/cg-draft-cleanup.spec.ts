import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('cleans stored urgents and draft ticker rows while preserving live output', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const urgents = ['live', 'saved', 'old'];
  let urgentRevision = 8;
  let draft = ['أول', 'ثان', 'ثالث'];
  let tickerRevision = 1;
  const commands: string[] = [];
  try {
    await page.route(/\/api\/v1\/cg(?:\/|$)/, async route => {
      const path = new URL(route.request().url()).pathname;
      const body = route.request().postDataJSON();
      if (body) commands.push(body.action);
      if (path === '/api/v1/cg') return route.fulfill({ json: { canEdit: true, canAir: true, stations: [
        { id: 'gaza', name: 'غزة', configured: true, allowAir: true, modules: ['urgent', 'ticker'], identityMode: 'service' },
      ] } });
      if (path.endsWith('/urgent/manual')) return route.fulfill({ json: { live: { itemId: 'live', layer: 7, review: 'current' } } });
      if (path.endsWith('/urgent')) {
        if (body) {
          expect(body.action).toBe('remove');
          expect(body.revision).toBe(urgentRevision);
          expect(body.id).not.toBe('live');
          urgents.splice(urgents.indexOf(body.id), 1);
          return route.fulfill({ json: { id: body.id, revision: ++urgentRevision } });
        }
        return route.fulfill({ json: { page: 0, pageCount: 1, total: urgents.length, revision: urgentRevision,
          items: urgents.map(id => ({ id, title: id, state: 'ready' })) } });
      }
      if (path.endsWith('/ticker/published')) return route.fulfill({ json: { page: 0, pageCount: 1, total: 1, items: [{ title: 'الشريط المنشور الحالي' }] } });
      if (path.endsWith('/ticker')) {
        if (body) {
          expect(body.revision).toBe(String(tickerRevision));
          if (body.action === 'clear') draft = [];
          else { expect(body.action).toBe('remove'); draft.splice(body.index, 1); }
          tickerRevision++;
        }
        return route.fulfill({ json: { state: 'editing', draft: { items: draft, revision: String(tickerRevision), canManage: true, canClear: true, canRemove: true } } });
      }
      return route.fulfill({ json: {} });
    });
    await page.goto('/breaking');
    await page.getByRole('checkbox', { name: 'تحديد الصفحة' }).check();
    await page.getByRole('button', { name: 'حذف المحدد (2)' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'حذف 2' }).click();
    await expect.poll(() => urgents.slice()).toEqual(['live']);
    await page.getByRole('tab', { name: 'شريط الأخبار' }).click();
    await page.getByRole('checkbox', { name: 'تحديد خبر المسودة 1' }).check();
    await page.getByRole('checkbox', { name: 'تحديد خبر المسودة 3' }).check();
    await page.getByRole('button', { name: 'حذف المحدد (2)' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'حذف 2' }).click();
    await expect.poll(() => draft.slice()).toEqual(['ثان']);
    await page.getByRole('checkbox', { name: 'تحديد الصفحة' }).check();
    await page.getByRole('button', { name: 'حذف المحدد (1)' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'حذف 1' }).click();
    await expect(page.getByText('المسودة خالية من الأخبار.')).toBeVisible();
    await expect(page.getByText('الشريط المنشور الحالي')).toBeVisible();
    expect(commands.filter(action => action !== 'inspectExit')).toEqual(['remove', 'remove', 'remove', 'remove', 'clear']);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

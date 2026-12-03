import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('display filters preserve bridge positions, revision guards and the target on air', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const requests: Record<string, unknown>[] = [];
    const state = {
      revision: 5,
      order: ['first', 'outside', 'third'],
      titles: new Map([['first', 'نشرة ياء'], ['outside', 'خبر آخر'], ['third', 'نشرة ألف']]),
      live: { itemId: 'first', layer: 7, review: 'review-first' } as { itemId: string; layer: number; review: string } | undefined,
      run: undefined as { id: string; step: number; stepCount: number; state: string; current: string } | undefined,
    };
    let conflict = true;
    await page.route(/\/api\/v1\/cg(?:\/|$)/, async route => {
      const url = new URL(route.request().url());
      const body = route.request().postDataJSON() as Record<string, unknown> | null;
      if (body && body.action !== 'inspectExit') requests.push(body);
      if (url.pathname === '/api/v1/cg') return route.fulfill({ json: { canEdit: true, canAir: true, canCapture: true, canConfigure: true,
        stations: [{ id: 'gaza', name: 'غزة', configured: true, allowAir: true, modules: ['urgent'], identityMode: 'service', captureEnabled: true }],
      } });
      if (url.pathname.endsWith('/urgent')) {
        if (body?.action === 'up') {
          expect(body).toMatchObject({ revision: state.revision, id: 'third' });
          state.revision++;
          if (conflict) {
            conflict = false;
            return route.fulfill({ status: 409, json: { code: 'urgent_stale', error: 'نسخة قديمة' } });
          }
          state.order = ['first', 'third', 'outside'];
        }
        if (body?.action === 'update') {
          expect(body).toMatchObject({ revision: state.revision, id: 'third', row: { enabled: true, values: { Title: 'نشرة ألف معدلة', Subtitle: '' } } });
          state.titles.set('third', 'نشرة ألف معدلة');
          state.revision++;
        }
        const search = url.searchParams.get('search') ?? '';
        const items = state.order.map((id, index) => ({
          id, title: state.titles.get(id), state: id === 'outside' ? 'disabled' : 'ready', enabled: id !== 'outside',
          position: index + 1, values: { Title: state.titles.get(id), Subtitle: '' },
        })).filter(item => item.title?.includes(search));
        return route.fulfill({ json: { page: 0, pageCount: 1, items, total: items.length, collectionTotal: 3, revision: state.revision,
          fields: [{ name: 'Title', label: 'العنوان', required: true }, { name: 'Subtitle', label: 'العنوان الفرعي' }],
        } });
      }
      if (url.pathname.endsWith('/urgent/manual')) {
        if (body?.action === 'hide') {
          expect(body).toEqual({ action: 'hide', review: 'review-first' });
          state.live = undefined;
          state.run = { id: 'run-now', state: 'playing', step: 0, stepCount: 2, current: 'مقدمة الدورة' };
        }
        return route.fulfill({ json: { live: state.live } });
      }
      if (url.pathname.endsWith('/urgent/playback')) {
        if (body?.action === 'stop') {
          expect(body).toEqual({ action: 'stop', runId: 'run-now' });
          state.run = undefined;
        }
        return route.fulfill({ json: { run: state.run } });
      }
      if (url.pathname.endsWith('/exit-timer')) return route.fulfill({ json: { plan: { layer: 7, templateKey: 'urgent', choices: [15] } } });
      return route.fulfill({ json: {} });
    });

    await page.goto('/breaking');
    const air = page.getByRole('region', { name: 'حالة العواجل على الهواء' });
    await expect(page.getByRole('button', { name: /التقاط صورة من البث/ })).toHaveCount(1);
    await expect(page.getByRole('link', { name: /التقاط صورة من البث/ })).toHaveCount(0);

    const search = page.getByRole('searchbox', { name: 'بحث العواجل', exact: true });
    await search.fill('نشرة');
    await search.press('Enter');
    await expect(page.getByRole('heading', { name: 'خبر آخر', exact: true })).toHaveCount(0);
    await page.getByRole('combobox', { name: 'ترتيب عرض هذه الصفحة', exact: true }).selectOption('title-asc');
    await expect(page.getByRole('heading', { name: /^نشرة (ألف|ياء)$/ }).first()).toHaveText('نشرة ألف');
    const move = page.getByRole('button', { name: 'نقل نشرة ألف للأعلى', exact: true });
    await expect(move).toBeEnabled();
    await expect(page.getByRole('button', { name: 'نقل نشرة ألف للأسفل', exact: true })).toBeDisabled();
    await move.click();
    await expect(page.getByRole('alert')).toContainText('تغيّر جدول العواجل');
    await move.click();
    await expect(page.getByRole('button', { name: 'نقل نشرة ألف للأسفل', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'تحرير نشرة ألف', exact: true }).click();
    const editor = page.getByRole('table', { name: 'جدول العواجل' }).getByRole('form', { name: 'تعديل العاجل', exact: true });
    await expect(editor.getByRole('textbox', { name: 'العنوان', exact: true })).toBeFocused();
    expect((await editor.getByRole('textbox', { name: 'العنوان', exact: true }).boundingBox())?.height).toBeGreaterThanOrEqual(90);
    await expect(page.getByRole('dialog', { name: 'تعديل العاجل', exact: true })).toHaveCount(0);
    await editor.getByRole('textbox', { name: 'العنوان', exact: true }).fill('نشرة ألف معدلة');
    await editor.getByRole('button', { name: 'حفظ العاجل', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'نشرة ألف معدلة', exact: true })).toBeVisible();

    await page.getByRole('checkbox', { name: 'اختيار نشرة ألف معدلة', exact: true }).check();
    const table = page.getByRole('table', { name: 'جدول العواجل' });
    const selectedRow = table.getByRole('row').filter({ has: page.getByRole('heading', { name: 'نشرة ألف معدلة', exact: true }) });
    const liveRow = table.getByRole('row').filter({ has: page.getByRole('heading', { name: 'نشرة ياء', exact: true }) });
    await expect(selectedRow.getByText('محدّد للدورة', { exact: true })).toBeVisible();
    await expect(selectedRow.getByText('على الهواء', { exact: true })).toHaveCount(0);
    await expect(liveRow.getByText('على الهواء', { exact: true })).toBeVisible();
    const filter = page.getByRole('combobox', { name: 'حالة الصف في هذه الصفحة', exact: true });
    await filter.selectOption('SELECTED');
    await expect(page.getByRole('heading', { name: 'نشرة ياء', exact: true })).toHaveCount(0);
    await expect(air.getByText('نشرة ياء')).toBeVisible();
    await expect(page.getByRole('button', { name: /^إخفاء العاجل المعروض / })).toHaveCount(0);
    await filter.selectOption('ALL');
    await expect(page.getByRole('button', { name: /إخفاء العاجل المعروض نشرة ألف/ })).toHaveCount(0);
    await page.getByRole('button', { name: 'إخفاء العاجل المعروض نشرة ياء', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'تأكيد الإخفاء', exact: true }).click();
    await expect(air.getByRole('button', { name: 'إخفاء العاجل', exact: true })).toBeDisabled();
    await expect(air.getByText('مقدمة الدورة')).toBeVisible();
    await air.getByRole('button', { name: 'إيقاف الدورة', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'تأكيد', exact: true }).click();
    await expect.poll(() => requests.map(request => request.action)).toEqual(['up', 'up', 'update', 'hide', 'stop']);
    await expect(air.getByText('مقدمة الدورة')).toHaveCount(0);
    await expect(air.getByRole('button', { name: 'إيقاف الدورة', exact: true })).toBeDisabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

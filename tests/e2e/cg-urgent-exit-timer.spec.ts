import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

interface UrgentTimerState {
  item?: { itemId: string; layer: number; review: string };
  hideAt?: number;
  capAt?: number;
  rejectPreview?: string;
  delayedApply?: Promise<void>;
  manualReads: number;
  playbackReads: number;
  actions: { layer: number; action: string; seconds?: number; review?: string }[];
}

async function mockTimer(page: Page, state: UrgentTimerState) {
  await page.route(/\/api\/v1\/cg(?:\/|$)/, async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/cg') return route.fulfill({ json: { canConfigure: true, canEdit: true, canAir: true,
      stations: [{ id: 'gaza', name: 'غزة', configured: true, allowAir: true, modules: ['urgent'] }],
    } });
    if (path.endsWith('/urgent/manual')) {
      expect(route.request().method()).toBe('GET');
      state.manualReads++;
      return route.fulfill({ json: state.item ? { live: state.item } : {} });
    }
    if (path.endsWith('/urgent/playback')) {
      expect(route.request().method()).toBe('GET');
      state.playbackReads++;
      return route.fulfill({ json: {} });
    }
    const layer = Number(/\/layers\/(\d+)\/exit-timer$/.exec(path)?.[1]);
    if (layer) {
      const body = route.request().postDataJSON();
      state.actions.push({ layer, ...body });
      const plan = { layer, templateKey: 'urgent-template', choices: [15, 30, 60],
        currentHideAt: state.hideAt ?? null, maximumHideAt: state.capAt ?? null };
      if (body.action === 'inspectExit') return route.fulfill({ json: { plan } });
      if (body.action === 'previewExit') {
        if (state.rejectPreview) return route.fulfill({ status: 409, json: { code: state.rejectPreview, error: 'رفض الجسر المعاينة' } });
        return route.fulfill({ json: { plan: { ...plan, proposedHideAt: Date.now() + body.seconds * 1000, review: 'exit-' + body.seconds } } });
      }
      if (body.action === 'applyExit') {
        await state.delayedApply;
        state.hideAt = Date.now() + (body.seconds === 180 ? 180_000 : 8_000);
        return route.fulfill({ json: { hideAt: state.hideAt } });
      }
    }
    if (path.endsWith('/urgent')) return route.fulfill({ json: { revision: 1, total: 2, page: 0, pageCount: 1,
      items: [
        { id: 'urgent-A', title: 'عاجل أول', state: 'ready' },
        { id: 'urgent-B', title: 'عاجل بديل', state: 'ready' },
      ], fields: [{ name: 'title', label: 'العنوان' }],
    } });
    return route.fulfill({ json: {} });
  });
}

const state = (): UrgentTimerState => ({
  item: { itemId: 'urgent-A', layer: 7, review: 'manual-A' },
  manualReads: 0, playbackReads: 0, actions: [],
});

test('applies the reviewed exit deadline, recovers it on reload and verifies expiry without another write', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const bridge = state();
    bridge.capAt = Date.now() + 180_000;
    await mockTimer(page, bridge);
    await page.goto('/breaking');
    const air = page.getByRole('region', { name: 'حالة العواجل على الهواء' });
    await air.getByRole('button', { name: 'مؤقت خروج العاجل', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'مؤقت خروج العاجل', exact: true });
    await expect(dialog.getByText(/آخر موعد يسمح به الجسر/)).toBeVisible();
    await dialog.getByRole('button', { name: '15 ثانية', exact: true }).click();
    await dialog.getByRole('button', { name: 'مراجعة المؤقّت', exact: true }).click();
    await expect(air.getByRole('timer')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'تأكيد المؤقّت', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(air.getByRole('timer')).toBeVisible();
    expect(bridge.actions.filter(entry => entry.action === 'previewExit' || entry.action === 'applyExit')).toEqual([
      { layer: 7, action: 'previewExit', seconds: 15 },
      { layer: 7, action: 'applyExit', seconds: 15, review: 'exit-15' },
    ]);
    await expect(air.locator('time[datetime="' + new Date(bridge.hideAt!).toISOString() + '"]')).toBeVisible();
    const inspections = bridge.actions.filter(entry => entry.action === 'inspectExit').length;
    await page.reload();
    await expect(air.getByRole('timer')).toBeVisible();
    expect(bridge.actions.filter(entry => entry.action === 'inspectExit').length).toBeGreaterThan(inspections);
    const beforeExpiry = [bridge.manualReads, bridge.playbackReads];
    await expect(air.getByText('بانتظار التحقق من الخروج', { exact: true })).toBeVisible({ timeout: 12_000 });
    await expect.poll(() => bridge.manualReads).toBeGreaterThan(beforeExpiry[0]);
    await expect.poll(() => bridge.playbackReads).toBeGreaterThan(beforeExpiry[1]);
    const writes = bridge.actions.filter(entry => entry.action === 'applyExit');
    expect(writes).toHaveLength(1);
    bridge.item = undefined;
    await air.getByRole('button', { name: 'تحديث حالة العرض' }).click();
    await expect(air.getByText('بانتظار التحقق من الخروج', { exact: true })).toHaveCount(0);
  } finally { await close(); }
});

test('replacement after one minute cannot inherit a three-minute deadline on the same layer', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const bridge = state();
    await mockTimer(page, bridge);
    await page.clock.install();
    let acknowledge!: () => void;
    bridge.delayedApply = new Promise<void>(resolve => { acknowledge = resolve; });
    await page.goto('/breaking');
    const air = page.getByRole('region', { name: 'حالة العواجل على الهواء' });
    await air.getByRole('button', { name: 'مؤقت خروج العاجل', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'مؤقت خروج العاجل' });
    await dialog.getByRole('spinbutton').fill('180');
    await dialog.getByRole('button', { name: 'مراجعة المؤقّت' }).click();
    await dialog.getByRole('button', { name: 'تأكيد المؤقّت' }).click();
    await expect(dialog.getByText(/موعد الخروج قيد التحقق/)).toBeVisible();
    await expect(air.getByRole('timer')).toHaveCount(0);
    acknowledge();
    await expect(air.getByRole('timer')).toBeVisible();
    await page.clock.fastForward(60_000);
    bridge.item = { itemId: 'urgent-B', layer: 7, review: 'manual-B' };
    bridge.hideAt = undefined;
    await air.getByRole('button', { name: 'تحديث حالة العرض' }).click();
    await expect(air.getByRole('timer')).toHaveCount(0);
    await expect(air.getByText('عاجل بديل', { exact: true })).toBeVisible();
    await page.clock.fastForward(121_000);
    await expect(air.getByRole('timer')).toHaveCount(0);
    await expect(air.getByText('عاجل بديل', { exact: true })).toBeVisible();
    expect(bridge.actions.filter(entry => entry.action === 'applyExit')).toEqual([
      { layer: 7, action: 'applyExit', seconds: 180, review: 'exit-180' },
    ]);
  } finally { await close(); }
});

test('drops a review after the live identity changes and explains bridge timer rejection', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const bridge = state();
    bridge.hideAt = Date.now() + 90_000;
    bridge.rejectPreview = 'live_timer_exit_capped';
    await mockTimer(page, bridge);
    await page.goto('/breaking');
    const air = page.getByRole('region', { name: 'حالة العواجل على الهواء' });
    await expect(air.getByRole('timer')).toBeVisible();
    const open = air.getByRole('button', { name: 'مؤقت خروج العاجل', exact: true });
    await open.click();
    const dialog = page.getByRole('dialog', { name: 'مؤقت خروج العاجل', exact: true });
    const preview = dialog.getByRole('button', { name: 'مراجعة المؤقّت', exact: true });
    await preview.click();
    await expect(dialog.getByRole('alert')).toContainText('الموعد الأقصى');
    await expect(dialog.getByRole('button', { name: 'تأكيد المؤقّت', exact: true })).toHaveCount(0);
    bridge.rejectPreview = undefined;
    await preview.click();
    const apply = dialog.getByRole('button', { name: 'تأكيد المؤقّت', exact: true });
    await expect(apply).toBeEnabled();
    // Same row and layer but a new bridge-issued review identifies a different playout.
    bridge.item = { itemId: 'urgent-A', layer: 7, review: 'manual-A-new' };
    bridge.hideAt = undefined;
    await apply.click();
    await expect(dialog).toHaveCount(0);
    await expect(air.getByRole('timer')).toHaveCount(0);
    expect(bridge.actions.filter(entry => entry.action === 'applyExit')).toHaveLength(0);
    await expect(open).toBeEnabled();
  } finally { await close(); }
});

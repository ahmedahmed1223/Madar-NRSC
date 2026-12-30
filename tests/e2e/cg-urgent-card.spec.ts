import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

async function monitor(page: Page, edit: boolean) {
  const scene = { layer: 7, key: 'Urgent', name: 'طبقة العاجل', at: Date.now() - 3000, hideAt: 0, text: '' };
  const data = {
    scene, skew: 0, items: [{ id: 'other', title: 'خبر محفوظ فقط', state: 'ready' }],
    commands: [] as string[], forbidden: false, inspectCount: 0, monitored: false, running: false,
  };
  await page.route(/\/api\/v1\/cg(?:\/|$)/, route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const json = (value: unknown) => route.fulfill({ json: value });
    if (req.method() !== 'GET') {
      const action = req.postDataJSON().action;
      data.commands.push(action);
      if (action === 'inspect') {
        if (++data.inspectCount === 1) return route.fulfill({ status: 429, json: { error: 'مشغول' } });
        return json({ plan: { layer: 7, templateKey: 'Urgent', fields: [{ name: 'Title', lastKnownValue: 'عاد نص الطبقة' }] } });
      }
      return json({});
    }
    if (path === '/api/v1/cg') return json({ canAir: true, canEdit: true, stations: [
      { id: 'beirut', name: 'بيروت', configured: true, modules: ['urgent'], allowAir: true, identityMode: 'linked' },
      { id: 'gaza', name: 'غزة', configured: true, modules: ['urgent'], allowAir: true, identityMode: 'linked' },
    ] });
    if (path.endsWith('/identity')) return json({ permissions: { urgent: edit ? 'edit' : 'read' }, airEnabled: true });
    if (path.endsWith('/urgent/playback') && data.running) {
      return json({ run: { id: 'rotation', state: 'playing', step: 0, stepCount: 3 } });
    }
    if (path.endsWith('/urgent/on-air')) {
      if (data.forbidden) return route.fulfill({ status: 403, json: { error: 'رُفض الوصول' } });
      if (req.headers()['x-madar-monitor'] === 'urgent') data.monitored = true;
      const bridgeNowMs = Date.now() + data.skew;
      return json({ layer: 7, templateKey: 'Urgent', lastReadAt: bridgeNowMs, freshUntil: bridgeNowMs + 45000,
        ...(data.skew && { bridgeNowMs }),
        tracked: path.includes('/beirut/') ? scene : null });
    }
    if (path.endsWith('/urgent')) return json({ revision: 1, items: data.items, total: data.items.length, page: 0, pageCount: 1 });
    return json({});
  });
  const card = page.getByRole('region', { name: 'حالة العواجل على الهواء' });
  const openBeirut = async () => {
    await page.goto('/breaking');
    await page.getByRole('combobox', { name: /^(اختر محطة البث|المحطة)$/ }).selectOption('beirut');
  };
  return { data, card, openBeirut, refresh: card.getByRole('button', { name: 'تحديث حالة العرض' }) };
}

test('Beirut viewer sees the independent layer copy, corrections and no stale text after station switch or access loss', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const { data, card, openBeirut, refresh } = await monitor(page, false);
    data.scene.text = 'خبر من خارج الجدول';
    await openBeirut();
    await expect(card).toContainText(data.scene.text);
    await expect(card.getByText('بيروت', { exact: true })).toBeVisible();
    await expect(card).not.toContainText('خبر محفوظ فقط');
    await expect(card.getByRole('button', { name: 'تصحيح النص على الهواء' })).toBeDisabled();
    expect(data.monitored).toBe(true);
    data.scene.text = 'تصحيح على المشهد نفسه';
    await expect(card).toContainText(data.scene.text, { timeout: 8000 });
    await expect(card).not.toContainText('خبر من خارج الجدول');
    const station = page.getByRole('combobox', { name: 'المحطة', exact: true });
    await station.selectOption('gaza');
    await expect(card.getByText('غزة', { exact: true })).toBeVisible();
    await expect(card).toContainText('لا يوجد عاجل مرصود');
    await expect(card).not.toContainText(data.scene.text);
    await station.selectOption('beirut');
    await expect(card).toContainText(data.scene.text);
    data.scene.layer = 8;
    await refresh.click();
    await expect(card).toContainText('لا تتطابق الطبقة');
    await expect(card).not.toContainText(data.scene.text);
    data.scene.layer = 7;
    await refresh.click();
    await expect(card).toContainText(data.scene.text);
    data.forbidden = true;
    await refresh.click();
    await expect(card).toContainText('تعذّرت قراءة طبقة العاجل');
    await expect(card).not.toContainText(data.scene.text);
    expect(data.commands).toEqual([]);
  } finally { await close(); }
});

test('legacy bridge viewer only sees a unique live row as a labelled fallback and gets no controls', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { data, card, openBeirut } = await monitor(page, false);
    data.items.push({ id: 'air', title: 'عنوان الصف المعروض', state: 'on_air' });
    await openBeirut();
    await expect(card).toContainText('عنوان الصف المعروض');
    await expect(card).toContainText('من جدول الجسر');
    await expect(card).not.toContainText('خبر محفوظ فقط');
    await expect(card.getByRole('button', { name: 'إخفاء العاجل' })).toBeDisabled();
    data.items[0].state = 'on_air';
    await expect(card).toContainText('لم يُرجع الجسر نص العاجل', { timeout: 15000 });
    await expect(card).not.toContainText('عنوان الصف المعروض');
    expect(data.commands).toEqual([]);
  } finally { await close(); }
});

test('a transient inspect failure recovers on the same layer without a command or an operator refresh', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { data, card, openBeirut } = await monitor(page, true);
    await openBeirut();
    await expect(card).toContainText('عاد نص الطبقة', { timeout: 18000 });
    expect(data.inspectCount).toBe(2);
    expect(data.commands.filter(a => !['inspect', 'inspectExit'].includes(a))).toEqual([]);
    await expect(card.getByRole('button', { name: 'تصحيح النص على الهواء' })).toBeDisabled();
  } finally { await close(); }
});

test('a cycle with no current caption can show the matched public excerpt without enabling layer controls', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { data, card, openBeirut } = await monitor(page, false);
    data.scene.text = 'Ajel.center: نص من المشهد نفسه · Sensitive: •••';
    data.running = true;
    await openBeirut();
    await expect(card).toContainText('نص الطبقة من الجسر');
    await expect(card).toContainText(data.scene.text);
    await expect(card.getByRole('button', { name: 'إيقاف الدورة' })).toBeDisabled();
    await expect(card.getByRole('button', { name: 'إخفاء العاجل' })).toBeDisabled();
    expect(data.commands).toEqual([]);
  } finally { await close(); }
});

test('freshness and countdowns follow the station bridge even when the device is an hour ahead', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { data, card, openBeirut } = await monitor(page, false);
    data.skew = -3600000;
    data.scene.at = Date.now() + data.skew - 65000;
    data.scene.hideAt = data.scene.at + 30 * 60000;
    data.scene.text = 'اختبار التوقيت';
    await openBeirut();
    await expect(card).toContainText('قراءة مؤكّدة من الجسر');
    await expect(card.getByRole('timer', { name: 'مدة عرض العاجل' })).toContainText('1:');
    await expect(card.getByRole('timer', { name: 'الوقت المتبقي للعاجل' })).toContainText('28:');
    expect(data.commands).toEqual([]);
  } finally { await close(); }
});

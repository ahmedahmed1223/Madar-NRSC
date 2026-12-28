// Run with node tools/ograf-windows/layers.browser.mjs. Only the isolated
// launcher document and a stand-in for its Electron IPC boundary are loaded.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 600, height: 500 }, offline: true });
  page.setDefaultTimeout(3000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    let receive, complete;
    window.calls = [];
    const name = 'نشرة.zip';
    window.madar = {
      origin: async () => 'https://aqwork.tech',
      device: async (origin, date, kind) => {
        window.deviceQuery = { origin, date, kind };
        if (!window.paired) return { signedIn: false, error: 'لم يتم الربط.' };
        return window.madar.catalog(date, kind);
      },
      login: async (server, credentials) => {
        window.staffCredentials = { server, ...credentials };
        return { signedIn: true };
      },
      catalog: async (date, kind) => {
        window.query = { date, kind };
        return { signedIn: true, data: { timeZone: 'Asia/Hebron', items: [{ key: 'opaque', title: '<b>النشرة</b>', time: '12:30' }] } };
      },
      openMadar: async (key, review) => {
        window.requested = { key, review };
        return { signedIn: review, error: review ? 'أُلغي' : '' };
      },
      logout: async () => ({ signedIn: false }),
      choose: async () => ({ names: [name], maximum: 8 }),
      onLayers: handler => { receive = handler; },
      open: async (hashes, review) => {
        window.calls.push({ hashes, review });
        if (!review && !window.saved) return 'افتتحت الجلسة';
        return new Promise(resolve => {
          complete = resolve;
          receive('current', [{ name, designs: [
            { name: 'العنوان', original: [0, 2], count: 2, preferred: 0 },
            { name: '<b>المكان</b>', original: [8], count: 1, preferred: null },
            { name: 'المصدر', original: [8], count: 1, preferred: null },
          ] }], !window.locked);
        });
      },
      assign: async (token, values, remember) => {
        window.calls.push({ token, values, remember });
        if (values && values[0] === values[1] && values[0] != null) return 'التوقيت متعارض';
        complete(values === null ? 'أُلغي' : 'افتتحت الجلسة');
        return '';
      },
    };
  });
  await page.goto(new URL('./home.html', import.meta.url).href);
  await page.locator('#login').waitFor();
  assert.equal(await page.locator('#server').inputValue(), 'https://aqwork.tech');
  assert.equal(await page.locator('#local-form').isVisible(), false);
  await page.locator('#password').fill('forgotten');
  await page.locator('#device-account').click();
  assert.equal(await page.locator('#password').inputValue(), '');
  assert.equal(await page.locator('#password').isVisible(), false);
  assert.equal(await page.locator('#totp').isVisible(), false);
  assert.equal(await page.evaluate(() => window.deviceQuery), undefined);
  await page.locator('#sign-in').click();
  await page.getByText('لم يتم الربط.').waitFor();
  assert.equal(await page.evaluate(() => window.staffCredentials), undefined);
  await page.evaluate(() => { window.paired = true; });
  await page.locator('#sign-in').click();
  await page.locator('#items').waitFor();
  assert.equal(await page.evaluate(() => window.deviceQuery.origin), 'https://aqwork.tech');
  assert.equal(await page.evaluate(() => window.deviceQuery.kind), 'bulletin');
  assert.match(await page.locator('#logout').textContent(), /تبديل/);
  await page.locator('#logout').click();
  await page.locator('#staff-account').click();
  await page.locator('#settings summary').click();
  await page.locator('#server').fill('http://127.0.0.1:3000');
  await page.locator('#email').fill('tester@example.test');
  await page.locator('#password').fill('demo');
  await page.locator('#totp').fill('012345');
  await page.locator('#sign-in').click();
  await page.locator('#items').waitFor();
  assert.deepEqual(await page.evaluate(() => window.staffCredentials),
    { server: 'http://127.0.0.1:3000', email: 'tester@example.test', password: 'demo', totp: '012345' });
  assert.equal(await page.locator('#password').inputValue(), '');
  assert.equal(await page.locator('#totp').inputValue(), '');
  assert.equal((await page.evaluate(() => window.query.kind)), 'bulletin');
  assert.match(await page.locator('#items option').textContent(), /<b>النشرة<\/b>/);
  assert.equal(await page.evaluate(() => document.body.scrollWidth > innerWidth), false);
  await page.locator('#kind').selectOption('episode');
  await page.locator('#date').fill('2026-12-01');
  assert.equal(await page.locator('#remote-open').isDisabled(), true);
  await page.locator('#refresh').click();
  assert.deepEqual(await page.evaluate(() => window.query), { date: '2026-12-01', kind: 'episode' });
  await page.locator('#items').selectOption('opaque');
  await page.locator('#remote-layers').click();
  assert.deepEqual(await page.evaluate(() => window.requested), { key: 'opaque', review: true });
  await page.locator('#remote-open').click();
  await page.locator('#login').waitFor();
  assert.deepEqual(await page.evaluate(() => window.requested), { key: 'opaque', review: false });
  await page.locator('#choose').click();
  assert.equal(await page.locator('#layers').isDisabled(), true);
  await page.locator('#fingerprint').fill('A'.repeat(64));
  await page.locator('#open').click();
  await page.getByText('افتتحت الجلسة').waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls[0]), { hashes: ['a'.repeat(64)], review: false });
  await page.locator('#layers').click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  const fields = dialog.locator('input');
  assert.equal(await fields.first().inputValue(), '0');
  assert.equal(await fields.last().inputValue(), '');
  assert.equal(await dialog.getByText('<b>المكان</b>').count(), 1);
  assert.equal(await dialog.evaluate(el => el.scrollWidth > el.clientWidth), false);
  await fields.nth(1).fill('٠');
  await page.locator('#save-layers').click();
  await dialog.getByText('التوقيت متعارض').waitFor();
  await fields.nth(1).fill('٩٩');
  await page.locator('#save-layers').click();
  await dialog.waitFor({ state: 'hidden' });
  const last = () => page.evaluate(() => window.calls.at(-1));
  assert.deepEqual(await last(), { token: 'current', values: [0, 99, null], remember: true });
  await page.evaluate(() => { window.saved = window.locked = true; });
  await page.locator('#open').click();
  assert.equal(await page.locator('#save-layers').isDisabled(), true);
  await page.locator('#reset-layers').click();
  await page.locator('#apply-layers').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(await last(), { token: 'current', values: [null, null, null], remember: false });
  await page.locator('#open').click();
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal((await last()).values, null);
  await page.locator('#layers').click();
  await dialog.waitFor();
  await page.locator('#reset-layers').click();
  assert.deepEqual(await fields.evaluateAll(list => list.map(input => input.value)), ['', '', '']);
  await page.locator('#split-layers').click();
  assert.equal(await fields.first().inputValue(), '', 'Do not collapse a multi-layer design');
  assert.equal(await fields.nth(1).inputValue(), '', 'Preserve the first design on layer 8');
  assert.equal(await fields.last().inputValue(), '1', 'Use the first unclaimed layer');
  assert.equal((await last()).review, true, 'Splitting alone must not commit the new layout');
  await page.locator('#apply-layers').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(await last(), { token: 'current', values: [null, null, 1], remember: false });
  assert.deepEqual(errors, []);
  console.log('PASS local launcher, default opening, Arabic digits, review, retry, saved choices, cancel and session-only reset');
} finally {
  await browser.close();
}

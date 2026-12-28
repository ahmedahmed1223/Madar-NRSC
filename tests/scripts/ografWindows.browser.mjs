import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright';
import { certifyNativeTemplate } from '../../src/server/graphicsBuiltinCertification.ts';
import { buildRundownBundle } from '../../src/services/ografRundownBundle.ts';

const runtime = resolve(process.argv[2]);
const sample = await readFile(resolve(process.argv[3], 'out/news-lower-third/realtime/news-lower-third-realtime.ograf.zip'));
const sha = b => createHash('sha256').update(b).digest('hex');
const hash = sha(sample);
assert.equal(hash, '9bb2ffae20340dbb301bc8ffc0221475a32500de631387c175ad04eee5b9e956');
const native = { candidateId: randomUUID(), revision: 5 };
const source = JSON.stringify({ schemaVersion: 1, name: 'موقع المراسل', aspectRatio: '16:9', layers: [
  { id: 'bar', kind: 'shape', x: 50, y: 50, width: 650, height: 100, color: '#08677f', opacity: 50,
    startMs: 0, endMs: 60000 },
  { id: 'city', kind: 'text', x: 100, y: 50, width: 580, height: 100, color: '#ffffff', fontSize: 50,
    direction: 'rtl', alignment: 'right', value: 'الموقع', field: 'city', fieldLabel: 'الموقع',
    startMs: 0, endMs: 60000, entrance: 'fade', entranceMs: 120, exit: 'slideUp', exitMs: 150 },
] });
const { packageBytes } = await certifyNativeTemplate({ id: native.candidateId, revision: native.revision,
  source, sha256: sha(source) });
const data = await buildRundownBundle([{
  id: 'story', approvedOgraf: { candidateId: randomUUID(), revision: 2 }, approvedOgrafUsage: {
    mode: 'static', values: [{ key: 'liveTag', text: 'اختبار' }, { key: 'headline', text: 'أخبار المساء' }, { key: 'location', text: 'غزة' }],
  },
  ografInstances: [{ id: randomUUID(), layer: 7, hidden: false, reference: native, values: [{ key: 'city', text: 'القدس' }] }],
}], new AbortController().signal, async ref => ref.candidateId === native.candidateId
  ? { hash: sha(packageBytes), bytes: packageBytes } : { hash, bytes: sample });
const directory = await mkdtemp(join(tmpdir(), 'Madar-Portable-'));
const input = join(directory, 'synthetic.zip');
await writeFile(input, data);
const secondInput = join(directory, 'second.zip');
const second = await buildRundownBundle([{
  id: 'story', ografInstances: [{ id: randomUUID(), layer: 7, hidden: false, reference: native,
    values: [{ key: 'city', text: 'بيت لحم' }] }],
}], new AbortController().signal, async () => ({ hash: sha(packageBytes), bytes: packageBytes }));
await writeFile(secondInput, second);
let app;
const launch = () => electron.launch({ executablePath: join(runtime, 'OGraf/MadarStudio.exe'),
    args: ['--user-data-dir=' + join(directory, 'profile')], timeout: 20000 });
try {
  app = await launch();
  const start = await app.firstWindow({ timeout: 15000 });
  app.on('console', message => console.log('main', message.text()));
  app.process().stderr.on('data', bytes => console.log(String(bytes).slice(0, 300)));
  app.on('window', page => {
    page.on('pageerror', error => console.error('page error', error.message));
    page.on('console', message => { if (message.type() === 'error') console.error(message.text().slice(0, 200)); });
  });
  await app.evaluate(({ dialog, BrowserWindow, Tray }, path) => {
    const install = Tray.prototype.setContextMenu;
    Tray.prototype.setContextMenu = function(menu) {
      globalThis.operatorMenu = menu;
      return install.call(this, menu);
    };
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    for (const window of BrowserWindow.getAllWindows()) window.hide();
  }, input);
  await start.locator('#choose').click();
  await start.locator('#fingerprint').fill('0'.repeat(64));
  await start.locator('#open').click();
  await start.locator('#status').filter({ hasText: 'تعذّر' }).waitFor({ timeout: 5000 });
  assert.equal(app.windows().length, 1);
  await start.locator('#fingerprint').fill(sha(data));
  await start.locator('#open').click();
  for (let i = 0; i < 75 && app.windows().filter(p => p.url().startsWith('http://127.0.0.1:')).length < 2; i++) {
    await new Promise(done => setTimeout(done, 100));
  }
  const stage = app.windows().find(p => p.url().endsWith('/output.html'));
  let control = app.windows().find(p => p !== start && p !== stage);
  assert.ok(control && stage, await start.locator('#status').textContent());
  const savedRows = () => control.locator('#rows-save[data-state="saved"]').waitFor({ state: 'attached', timeout: 15000 });
  const selectedCell = key => control.locator('#fields tbody tr[aria-selected="true"] input[data-key="' + key + '"]');
  const cities = async (values, selected) => {
    assert.deepEqual(await control.locator('#fields tbody tr').evaluateAll(rows => rows.map(row => ({
      text: row.querySelector('input[data-key="city"]').value,
      selected: row.getAttribute('aria-selected') === 'true',
    }))), values.map((text, index) => ({ text, selected: index === selected })));
  };
  async function openSingleList(home, archive, bytes) {
    await app.evaluate(({ dialog, BrowserWindow }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
      dialog.showMessageBox = async () => ({ response: 1 });
      for (const window of BrowserWindow.getAllWindows()) window.hide();
    }, archive);
    await home.locator('#choose').click();
    await home.locator('#fingerprint').fill(sha(bytes));
    await home.locator('#open').click();
    for (let i = 0; i < 100 && app.windows().filter(p => p.url().startsWith('http://127.0.0.1:')).length < 2; i++) {
      await new Promise(done => setTimeout(done, 100));
    }
    const output = app.windows().find(p => p.url().endsWith('/output.html'));
    control = app.windows().find(p => p !== home && p !== output);
    assert.ok(control && output, await home.locator('#status').textContent());
    await output.locator('body[data-state=ready]').waitFor();
    await control.locator('#program-state').filter({ hasText: 'نافذة العرض فارغة' }).waitFor();
    await control.locator('#history summary').waitFor();
    assert.equal(await control.locator('#playlist').isHidden(), true);
    assert.equal(await control.locator('#cue').inputValue(), '0');
    return output;
  }
  const assertIdle = async output => {
    assert.equal(await control.locator('#history-events option').filter({ hasText: 'هذه الجلسة' }).count(), 0);
    assert.equal(await control.locator('#screen iframe, #fields tr.is-active').count(), 0);
    assert.equal(await control.locator('#program [data-action="play"]').isDisabled(), true);
    assert.equal(await output.locator('iframe').count(), 0);
    assert.equal(await output.locator('body').getAttribute('data-state'), 'ready');
  };
  control.setDefaultTimeout(15000);
  stage.setDefaultTimeout(15000);
  await stage.locator('body[data-state=ready]').waitFor();
  await app.evaluate(({ BrowserWindow }) => {
    const offscreen = BrowserWindow.getAllWindows().find(w => w.webContents.isOffscreen());
    offscreen.webContents.on('paint', (_e, _rect, image) => {
      const pixels = image.toBitmap();
      // Inside the native translucent bar, outside its text and the lower third.
      const { width, height } = image.getSize();
      globalThis.barAlpha = pixels[4 * (Math.floor(height * 90 / 1080) * width + Math.floor(width * 75 / 1920)) + 3];
      let visible = 0;
      for (let i = 3; i < pixels.length; i += 260) if (pixels[i]) visible++;
      globalThis.lastCoverage = visible / (pixels.length / 260);
    });
    offscreen.webContents.invalidate();
  });
  const coverage = () => app.evaluate(() => globalThis.lastCoverage);
  const expectBar = async alpha => {
    for (let i = 0; i < 30; i++) {
      if (Math.abs(await app.evaluate(() => globalThis.barAlpha) - alpha) <= 1) return;
      await new Promise(done => setTimeout(done, 100));
    }
    assert.fail('Expected native layer alpha ' + alpha + ', received ' + await app.evaluate(() => globalThis.barAlpha));
  };
  await control.locator('#preset').selectOption('editing');
  await control.locator('#arrange').click();
  await control.locator('#flip').check();
  assert.equal(await control.locator('#confirmTakes').isChecked(),false);
  await control.locator('#confirmTakes').check();
  await control.locator('#appearance').selectOption('dark');
  await control.locator('#split').press('ArrowRight');
  assert.equal(await control.locator('#split').getAttribute('aria-valuenow'), '47');
  await control.locator('#layout-save').filter({ hasText: 'حُفظ' }).waitFor();
  await control.locator('#arrange').click();
  if (process.env.MADAR_TEST_SCREEN) await control.screenshot({ path: process.env.MADAR_TEST_SCREEN });
  await control.locator('#play').click();
  const action = name => control.locator('#program [data-action="' + name + '"]').click();
  await action('play');
  assert.equal(await stage.locator('iframe').count(), 0);
  await action('confirm');
  await stage.locator('body[data-state=playing]').waitFor();
  await action('next');
  await stage.frameLocator('iframe').getByText('أخبار المساء', { exact: true }).waitFor();
  await new Promise(done => setTimeout(done, 600));
  const result = await coverage();
  assert.ok(result > 0.001 && result < 0.85, 'Expected a transparent composite, got ' + result);
  await control.waitForFunction(() => {
    const canvas = document.getElementById('monitor');
    const pixels = canvas.getContext('2d').getImageData(0, 0, 384, 216).data;
    return pixels.some((v, i) => i % 4 === 3 && v > 0);
  });
  assert.match(await control.locator('#queue .current').innerText(), /محاكاة الهواء/);
  assert.equal(await control.locator('#confidence').isVisible(), true);
  assert.deepEqual(await control.locator('.preview .playback button:visible').evaluateAll(buttons =>
    buttons.filter(button=>button.scrollWidth>button.clientWidth+1).map(button=>button.id)),
    [], 'preview transport controls do not clip when the list pane is wide');
  const controlUrl = control.url();
  if (process.env.MADAR_TEST_SCREEN) {
    await control.screenshot({ path: process.env.MADAR_TEST_SCREEN.replace(/\.png$/i, '-active.png') });
  }
  const closeController = () => app.evaluate(({ BrowserWindow }, target) => {
    const w = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === target);
    w.close();
    return w.isVisible();
  }, controlUrl);
  assert.equal(await closeController(), false, '× hides to tray by default');
  await stage.frameLocator('iframe').getByText('أخبار المساء', { exact: true }).waitFor();
  const dialog = await app.evaluate(async ({ dialog }) => {
    let received;
    dialog.showMessageBox = async (_owner, options) => { received = options; return { response: 0 }; };
    await globalThis.operatorMenu.items.find(item => item.label.startsWith('إنهاء')).click();
    return received;
  });
  assert.equal(dialog.defaultId, 0);
  assert.equal(dialog.cancelId, 0);
  assert.match(dialog.message, /يفصل المخرج/);
  await stage.frameLocator('iframe').getByText('أخبار المساء', { exact: true }).waitFor();
  assert.equal(await closeController(), false);
  assert.equal(await app.evaluate(({ app, BrowserWindow }, target) => {
    app.emit('second-instance');
    return BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === target).isVisible();
  }, controlUrl), true, 'opening a second instance restores the same operator window');
  await control.locator('#arrange').click();
  await control.locator('#tray').uncheck();
  await control.locator('#arrange').click();
  await control.getByLabel('Headline').fill('تصحيح تجريبي');
  await control.locator('#update').click();
  await control.frameLocator('iframe').getByText('تصحيح تجريبي', { exact: true }).waitFor();
  await action('update');
  await stage.frameLocator('iframe').getByText('تصحيح تجريبي', { exact: true }).waitFor();
  await savedRows();
  // Isolate the actual Windows controller. Freeze it beyond the standard
  // browser lease, then terminate its renderer in this disposable app.
  const original = await stage.evaluate(() => {
    window.firstScene = document.querySelector('iframe');
    return window.firstScene.src;
  });
  const guest = stage.frames().find(frame => frame.parentFrame() === stage.mainFrame());
  assert.ok(guest);
  assert.equal(await guest.evaluate(() => !!(window.madarLayout || window.madarHistory)), false);
  assert.equal(await control.evaluate(() => !!window.madarHistory), false);
  assert.equal(await stage.evaluate(() => !!window.madarLayout), false);
  const url = control.url();
  const cdp = await control.context().newCDPSession(control);
  await cdp.send('Emulation.setVirtualTimePolicy', { policy: 'pause' });
  await new Promise(done => setTimeout(done, 6800));
  assert.equal(await stage.locator('body').getAttribute('data-state'), 'playing');
  assert.ok(await coverage() > .001);
  const reconnect = app.waitForEvent('window', { timeout: 20000 });
  await app.evaluate(({ BrowserWindow }, target) => {
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === target);
    win.webContents.forcefullyCrashRenderer();
  }, url);
  control = await reconnect;
  control.setDefaultTimeout(15000);
  await control.waitForURL(url);
  await control.locator('#program [data-action="cut"]:enabled').waitFor();
  assert.match(await control.locator('#program-state').innerText(), /الخطوة 2 من/);
  assert.equal(await control.getByLabel('Headline').inputValue(), 'تصحيح تجريبي');
  assert.equal(await control.locator('#screen iframe').count(), 0);
  await app.evaluate(({ BrowserWindow, dialog }, target) => {
    dialog.showMessageBox = async () => ({ response: 0 });
    BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === target).close();
  }, url);
  assert.equal(await app.evaluate(({ BrowserWindow }, target) =>
    BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === target).isVisible(), url), true);
  assert.equal(await control.locator('#split').getAttribute('aria-valuenow'), '47');
  assert.equal(await control.locator('html').getAttribute('data-theme'), 'dark');
  assert.equal(await stage.evaluate(() => document.querySelector('iframe') === window.firstScene && window.firstScene.src), original);
  await stage.frameLocator('iframe').getByText('تصحيح تجريبي', { exact: true }).waitFor();
  assert.equal(await control.locator('#program [data-action="play"]').isDisabled(), true);
  await control.locator('#arrange').click();
  await control.locator('#reset-layout').click();
  assert.equal(await control.locator('#split').getAttribute('aria-valuenow'), '32');
  assert.equal(await control.locator('#tray').isChecked(), false);
  await control.locator('#arrange').click();
  for (const [width, height] of [[1024, 768], [1366, 768], [1920, 1080]]) {
    const actual = await app.evaluate(({ BrowserWindow }, [target, w, h]) => {
      const win = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === target);
      win.setContentSize(w, h);
      return win.getContentSize();
    }, [url, width, height]);
    await control.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, actual);
    const layout = await control.evaluate(() => {
      const { right, bottom } = document.querySelector('#program [data-action="cut"]').getBoundingClientRect();
      return { width: innerWidth, height: innerHeight, fits: document.documentElement.scrollWidth <= innerWidth &&
        right <= innerWidth && bottom <= innerHeight };
    });
    assert.ok(layout.fits, JSON.stringify(layout));
    console.log('Controller bounds', layout);
  }
  // The replacement controls should be able to add a native layer without replaying OGraf.
  const layer = number => stage.locator('.output-layer[data-layer="' + number + '"]');
  const text = (number, value) => layer(number).frameLocator('iframe').getByText(value, { exact: true });
  await expectBar(0);
  await control.locator('#cue').selectOption('1');
  await control.locator('#play').click();
  await control.frameLocator('iframe').getByText('القدس', { exact: true }).waitFor();
  await action('play');
  assert.equal(await layer(7).count(), 0, 'Native layer must wait for explicit confirmation');
  await action('confirm');
  await text(7, 'القدس').waitFor();
  await text(0, 'تصحيح تجريبي').waitFor();
  await expectBar(128);
  assert.equal(await stage.locator('iframe').count(), 2);
  assert.equal(await control.locator('#active-layer').inputValue(), '7');
  assert.equal(await control.locator('#program [data-action="next"]').isDisabled(), true);
  await control.getByLabel('الموقع').fill('يافا');
  await control.locator('#update').click();
  await control.frameLocator('iframe').getByText('يافا', { exact: true }).waitFor();
  await text(7, 'القدس').waitFor();
  await action('update');
  await text(7, 'يافا').waitFor();
  await action('stop');
  await layer(7).waitFor({ state: 'detached' });
  await expectBar(0);
  await text(0, 'تصحيح تجريبي').waitFor();
  assert.equal(await stage.evaluate(() => document.querySelector('iframe') === window.firstScene && window.firstScene.src), original);
  await action('cut');
  await stage.locator('body[data-state=stopped]').waitFor();
  for (let i = 0; i < 20 && await coverage() !== 0; i++) await new Promise(done => setTimeout(done, 100));
  assert.equal(await coverage(), 0);
  await control.locator('#history-events option').filter({ hasText: 'قطع' }).waitFor({ state: 'attached' });
  assert.equal(await control.locator('#history-events option').count(), 7, 'control recovery must not duplicate commands');
  const encrypted = await readFile(join(directory, 'profile', 'output-history-v1.bin'));
  assert.ok(encrypted.length > 0 && !encrypted.includes(Buffer.from('تصحيح تجريبي')) && !encrypted.includes(Buffer.from('يافا')));
  // Make the unsent local edit distinct from both the archive and the last on-screen version.
  // A local preview is still mounted, so use the queue to switch cues.
  await control.locator('#queue [data-index="0"]').click();
  await selectedCell('headline').fill('مسودة لم تُرسل');
  await savedRows();
  assert.equal(await stage.locator('iframe').count(), 0);
  const closed = control.waitForEvent('close');
  await app.evaluate(({ BrowserWindow, dialog }, target) => {
    dialog.showMessageBox = async () => ({ response: 1 });
    BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === target).close();
  }, url);
  await closed;
  await start.locator('#choose').waitFor();
  await app.close();
  app = await launch();
  const restarted = await app.firstWindow({ timeout: 15000 });
  const blank = await openSingleList(restarted, input, data);
  await control.locator('#history summary').click();
  const records = control.locator('#history-events');
  await records.locator('option').first().waitFor({ state: 'attached' });
  assert.equal(await records.locator('option').count(), 7);
  assert.equal(await records.locator('option').filter({ hasText: 'جلسة سابقة' }).count(), 7);
  assert.equal(await selectedCell('headline').inputValue(), 'مسودة لم تُرسل', 'restored draft must not be overwritten by output history');
  await assertIdle(blank);
  await control.locator('#history-restore').click();
  assert.equal(await selectedCell('headline').inputValue(), 'تصحيح تجريبي');
  const nativeUpdate = records.locator('option').filter({ hasText: /تحديث.*الطبقة 7/ });
  await records.selectOption({ label: await nativeUpdate.textContent() });
  await control.locator('#history-restore').click();
  assert.equal(await selectedCell('city').inputValue(), 'يافا');
  assert.equal(await control.locator('#screen iframe').count(), 0);
  assert.equal(await control.locator('[data-action="play"]').isDisabled(), true);
  assert.equal(await blank.locator('iframe').count(), 0);
  assert.equal(await blank.locator('body').getAttribute('data-state'), 'ready');
  // Lose the output process while a confirmed graphic is up. Reopening must still require an explicit play.
  await control.locator('#play').click();
  await action('play');
  await action('confirm');
  await blank.frameLocator('iframe').getByText('يافا', { exact: true }).waitFor();
  await records.locator('option').first().filter({ hasText: /هذه الجلسة.*دخول/ }).waitFor({ state: 'attached' });
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find(win => win.webContents.isOffscreen()).webContents.forcefullyCrashRenderer();
  });
  for (let i = 0; i < 100 && !blank.isClosed(); i++) await new Promise(done => setTimeout(done, 100));
  assert.ok(blank.isClosed());
  await restarted.locator('#open').click();
  for (let i = 0; i < 100 && app.windows().filter(p => p.url().startsWith('http://127.0.0.1:')).length < 2; i++) {
    await new Promise(done => setTimeout(done, 100));
  }
  const newStage = app.windows().find(p => p.url().endsWith('/output.html'));
  control = app.windows().find(p => p !== restarted && p !== newStage);
  assert.ok(newStage && control);
  await newStage.locator('body[data-state=ready]').waitFor();
  await control.locator('#history-events option').first().filter({ hasText: /جلسة سابقة.*دخول/ }).waitFor({ state: 'attached' });
  assert.equal(await newStage.locator('iframe').count(), 0);
  assert.equal(await control.locator('#screen iframe').count(), 0);
  console.log('PASS Windows, real OGraf, hash rejection, preview, manual send, advance, edit, controller freeze + crash, recovery, layout, native overlay + edit + selective stop, cut, alpha, encrypted history after restart without replay', result);
  // Add a second, independently pinned list to the same desktop session.
  await app.evaluate(({ dialog }, path) => {
    dialog.showMessageBox = async () => ({ response: 1 });
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, secondInput);
  await Promise.all([control.waitForEvent('close'), control.locator('#finish').click()]);
  await restarted.locator('#add').click();
  await restarted.locator('#fingerprint-1').fill(sha(data));
  await restarted.locator('#open').click();
  await restarted.locator('#status').filter({ hasText: 'مكررة' }).waitFor();
  await restarted.locator('#fingerprint-1').fill('0'.repeat(64));
  await restarted.locator('#open').click();
  await restarted.locator('#status').filter({ hasText: 'تعذّر' }).waitFor();
  assert.equal(app.windows().length, 1);
  await restarted.locator('#fingerprint-1').fill(sha(second));
  await restarted.locator('#open').click();
  for (let i = 0; i < 100 && app.windows().length < 3; i++) await new Promise(done => setTimeout(done, 100));
  const combined = app.windows().find(p => p.url().endsWith('/output.html'));
  control = app.windows().find(p => p !== restarted && p !== combined);
  assert.ok(control && combined, await restarted.locator('#status').textContent());
  await combined.locator('body[data-state=ready]').waitFor();
  await control.locator('#playlist').waitFor();
  assert.equal(await control.locator('#history-events option').count(), 0, 'a different group cannot read single-list history');
  await control.locator('#find-cue').fill('القدس');
  await control.locator('#queue [data-index="1"]').click();
  await cities(['يافا'], 0);
  await selectedCell('city').fill('الخليل');
  await savedRows();
  await control.locator('#play').click();
  await action('play');
  await control.locator('#playlist').selectOption({ index: 1 });
  assert.equal(await control.locator('#review').isVisible(), false, 'switching cancels a pending send');
  assert.equal(await combined.locator('iframe').count(), 0);
  assert.equal(await control.locator('#find-cue').inputValue(), '');
  await cities(['بيت لحم'], 0);
  await selectedCell('city').fill('نابلس');
  await savedRows();
  await control.locator('#play').click();
  await action('play');
  await action('confirm');
  await combined.frameLocator('iframe').getByText('نابلس', { exact: true }).waitFor();
  const uninterrupted = await combined.locator('iframe').elementHandle();
  await control.locator('#playlist').selectOption({ index: 0 });
  assert.equal(await control.locator('#find-cue').inputValue(), 'القدس');
  assert.equal(await control.locator('#cue').inputValue(), '1');
  await cities(['الخليل'], 0);
  await control.locator('#play').click();
  await control.frameLocator('iframe').getByText('الخليل', { exact: true }).waitFor();
  assert.equal(await control.locator('[data-action=play]').isDisabled(), true, 'same layer cannot be replaced');
  assert.equal(await control.locator('[data-action=update]').isDisabled(), true, 'draft in a different list cannot edit the active layer');
  await action('inspect');
  await cities(['نابلس'], 0);
  assert.equal(await uninterrupted.evaluate(frame => frame.isConnected), true);
  assert.equal(app.windows().length, 3, 'one shared output and operator, no window per playlist');
  await action('cut');
  await combined.locator('body[data-state=stopped]').waitFor();
  console.log('PASS Windows: two verified playlists, isolated session journal, active layer continuity, per-list searches, selection and drafts.');

  // Same story, template, field and layer in two lists. Pick a middle row so a
  // fallback to either the first or the last edited row cannot pass this test.
  await control.locator('#row-copy').click();
  await selectedCell('city').fill('طولكرم');
  await control.locator('#row-add').click();
  await selectedCell('city').fill('جنين');
  await savedRows();
  await control.locator('#fields tbody tr').nth(1).getByRole('button').click();
  await savedRows();
  await cities(['نابلس', 'طولكرم', 'جنين'], 1);
  await control.locator('#playlist').selectOption({ index: 0 });
  await cities(['الخليل'], 0);
  await control.locator('#row-add').click();
  await selectedCell('city').fill('رام الله');
  await savedRows();
  await cities(['الخليل', 'رام الله'], 1);
  await control.locator('#playlist').selectOption({ index: 1 });
  await cities(['نابلس', 'طولكرم', 'جنين'], 1);
  assert.equal(await combined.locator('iframe').count(), 0);
  assert.equal(await combined.locator('body').getAttribute('data-state'), 'stopped');
  await Promise.all([control.waitForEvent('close'), control.locator('#finish').click()]);
  await restarted.locator('#choose').waitFor();
  await app.close();
  for (const bundle of [data, second]) {
    const stored = await readFile(join(directory, 'profile', 'playlist-rows-v1', sha(bundle) + '.bin'));
    assert.ok(stored.length > 0);
    for (const city of ['الخليل', 'رام الله', 'نابلس', 'طولكرم', 'جنين']) {
      assert.ok(!stored.includes(Buffer.from(city)), 'row text must not be stored as plaintext');
    }
  }

  // Restart Electron, not just the renderer. The former group index 2 is now 0.
  app = await launch();
  const home = await app.firstWindow({ timeout: 15000 });
  const standalone = await openSingleList(home, secondInput, second);
  await cities(['نابلس', 'طولكرم', 'جنين'], 1);
  assert.equal(await control.locator('#history-events option').count(), 0, 'group output history stays separate');
  await assertIdle(standalone);
  await Promise.all([control.waitForEvent('close'), control.locator('#finish').click()]);
  await home.locator('#choose').waitFor();
  const firstOnly = await openSingleList(home, input, data);
  await control.locator('#cue').selectOption('1');
  await cities(['الخليل', 'رام الله'], 1);
  await assertIdle(firstOnly);
  assert.equal(sha(await readFile(input)), sha(data));
  assert.equal(sha(await readFile(secondInput)), sha(second));
  console.log('PASS Windows: encrypted per-playlist row edits and selection survive full exit, grouped to standalone, no automatic preview or output, original ZIPs unchanged.');
} finally {
  await app?.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 });
}

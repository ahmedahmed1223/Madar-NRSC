// node --import tsx tests/scripts/ografCoordinated.browser.mjs <pinned-studio-checkout>
// Exercise the controller and the official Studio coordinator in separate
// browser windows. No virtual device, NDI sender, account or server needed.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { startRehearsal } from '../../scripts/graphics-lab/rehearsal.ts';
import { newsPackage } from './ografCoordinatedFixture.mjs';

if (!process.argv[2]) throw Error('Supply the path to the pinned Studio checkout');
const studio = resolve(process.argv[2]);
const player = join(studio, 'packages/ograf-web-player/ograf-player.js');
const { hash, bytes, manifest } = await newsPackage(studio);
const dir = await mkdtemp(join(tmpdir(), 'Madar coordinated test '));
const archive = join(dir, 'news-coordinated.ograf.zip');
let server, auxiliary, browser, control, output;
const errors = [], blocked = [], lexerDenials = [];
try {
  await writeFile(archive, bytes);
  await assert.rejects(startRehearsal(archive, 'f'.repeat(64), player), /SHA-256/);
  server = await startRehearsal(archive, hash, player, { output: true, independentOutput: true });
  const { cues, designs } = await (await fetch(new URL('rundown.json', server.url))).json();
  assert.equal(cues.length, 1);
  assert.equal(cues[0].layer, 0);
  const catalog = designs[cues[0].file].catalog;
  assert.deepEqual(catalog.slots.map(s => s.id), ['lower-third', 'ticker']);
  assert.deepEqual(catalog.states.map(s => s.id), ['name', 'headline', 'breaking', 'ticker']);
  assert.equal(manifest.v_ografDiscovery.catalog.defaults.slots.ticker.stateId, 'ticker');
  const frameCsp = (await fetch(cues[0].frame)).headers.get('content-security-policy');
  assert.match(frameCsp, /sandbox allow-scripts;/);
  assert.doesNotMatch(frameCsp, /unsafe-eval|wasm-unsafe-eval|allow-same-origin/);
  const origins = new Set([new URL(server.url).origin, server.rendererOrigin]);
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined });
  const context = await browser.newContext({ serviceWorkers: 'block' });
  context.setDefaultTimeout(12_000);
  await context.route('**/*', route => {
    if (origins.has(new URL(route.request().url()).origin)) return route.continue();
    blocked.push(route.request().url());
    return route.abort();
  });
  control = await context.newPage();
  output = await context.newPage();
  // 0.50.0 eagerly initializes es-module-lexer for renderer plugins even
  // when no plugin is used. Require *that exact* CSP refusal in each frame,
  // including the per-run isolated URL. Do not allow arbitrary WASM or eval.
  const lexerDiagnostic = url => 'WebAssembly.compile(): Compiling or instantiating WebAssembly module violates the ' +
    "following Content Security policy directive because 'unsafe-eval' is not an allowed source of script in the " +
    'following Content Security Policy directive: "script-src ' + url + '".';
  let expected = lexerDiagnostic(cues[0].frame);
  for (const [id, page] of [['control', control], ['output', output]]) {
    page.on('pageerror', error => {
      if (error.message === expected) lexerDenials.push(id);
      else errors.push(error.message);
    });
  }
  await control.setViewportSize({ width: 1366, height: 768 });
  await output.setViewportSize({ width: 1920, height: 1080 });
  await control.goto(server.url);
  await output.goto(server.outputUrl);
  await output.locator('body[data-state=ready]').waitFor();
  const program = action => control.locator('#program [data-action="' + action + '"]');
  const iframe = output.frameLocator('iframe');
  const graphic = iframe.locator('.ograf-web-player-stage > *');
  const slot = control.locator('#slot-select');
  const state = control.locator('#state-select');
  const rows = control.locator('#fields tbody tr');
  const field = key => control.locator('#fields tr[aria-selected=true]').getByRole('textbox', { name: new RegExp('^' + key, 'i') });
  const live = (lane, id) => control.locator('#slot-status [data-slot="' + lane + '"][data-state="' + id + '"]');
  const text = (frame, value) => frame.getByText(value, { exact: true }).filter({ visible: true }).first();
  const held = async () => graphic.evaluate(el => Object.fromEntries(
    Object.entries(el.getPlayoutSnapshot().slots).map(([id, value]) => [id, value.current?.stateId ?? null]),
  ));
  async function choose(lane, id) {
    if (await slot.inputValue() !== lane) await slot.selectOption(lane);
    if (await state.inputValue() !== id) await state.selectOption(id);
  }
  async function preview(key, value, update = false) {
    await field(key).fill(value);
    await control.locator(update ? '#update' : '#play').click();
    await control.locator('#status[data-state=playing]').waitFor();
    await text(control.frameLocator('iframe'), value).waitFor();
  }
  async function take(lane, id, value) {
    await program('play').click();
    await live(lane, id).waitFor();
    await text(iframe, value).waitFor();
    assert.equal(await program('confirm').isVisible(), false);
  }
  await choose('lower-third', 'name');
  await preview('Name', 'مراسلة تجريبية');
  assert.equal(await output.locator('iframe').count(), 0, 'Preview must not start the output');
  await take('lower-third', 'name', 'مراسلة تجريبية');
  assert.deepEqual(await held(), { 'lower-third': 'name', ticker: null }, 'Do not take authored startup slots implicitly');
  // Observe actual Studio transition IDs. No synthetic acknowledgement or
  // replacement of any player method is involved.
  const transitions = await graphic.evaluateHandle(el => {
    const ids = new Set();
    el.subscribePlayout(snapshot => {
      for (const { transition } of Object.values(snapshot.slots)) if (transition) ids.add(transition.transitionId);
    });
    return ids;
  });
  await choose('ticker', 'ticker');
  await preview('Ticker', 'الشريط المستقل مستمر');
  await take('ticker', 'ticker', 'الشريط المستقل مستمر');
  const crawl = iframe.locator('[data-transition-layer-id="ticker-crawl-1"]').filter({ visible: true }).first();
  const ticker = await crawl.elementHandle();
  const position = () => ticker.evaluate(el => {
    if (!el.isConnected) throw Error('Secondary slot was remounted');
    return el.getBoundingClientRect().x;
  });
  const x = await position();
  assert.deepEqual(await held(), { 'lower-third': 'name', ticker: 'ticker' });
  await choose('lower-third', 'headline');
  await field('Name').fill('سلمى أحمد');
  await field('Role').fill('مراسلة');
  await field('Breaking').fill('خدمات');
  await field('Ticker').fill('موجز المدينة');
  await field('Detail').fill('تغطية تجريبية');
  await preview('Headline', 'افتتاح مركز الخدمات');
  await text(iframe, 'مراسلة تجريبية').waitFor();
  await take('lower-third', 'headline', 'افتتاح مركز الخدمات');
  assert.deepEqual(await held(), { 'lower-third': 'headline', ticker: 'ticker' });
  await preview('Headline', 'مركز الخدمات يفتح أبوابه', true);
  await text(iframe, 'افتتاح مركز الخدمات').waitFor();
  await take('lower-third', 'headline', 'مركز الخدمات يفتح أبوابه');
  await text(iframe, 'افتتاح مركز الخدمات').waitFor({ state: 'hidden' });
  assert.notEqual(await position(), x, 'Ticker must continue moving across another slot’s replacement and patch');
  async function paste(value) {
    await field('Name').evaluate((input, text) => {
      input.focus();
      const clipboardData=new DataTransfer();
      clipboardData.setData('text/plain',text);
      const event=new ClipboardEvent('paste',{clipboardData,cancelable:true,bubbles:true});
      input.dispatchEvent(event);
      if (!event.defaultPrevented) throw Error('paste was not handled by the data grid');
    }, value);
  }
  await paste('سلمى\tمراسلة\r\nعمر\tمحرر\r\n');
  assert.equal(await rows.count(),3);
  assert.equal(await field('Name').inputValue(),'سلمى');
  assert.equal(await field('Role').inputValue(),'مراسلة');
  assert.ok(await program('play').isDisabled());
  await paste('1\t2\t3\t4\t5\t6\t7');
  assert.equal(await rows.count(),3);
  assert.match(await control.locator('#paste-note').innerText(),/أعمدة/);
  await paste('اسم\n'.repeat(100));
  assert.equal(await rows.count(),3);
  assert.match(await control.locator('#paste-note').innerText(),/100/);
  await control.locator('#row-remove').click();
  await rows.nth(1).getByRole('button').click();
  assert.equal(await field('Name').inputValue(),'عمر');
  await control.locator('#row-remove').click();
  assert.equal(await rows.count(),1);
  assert.ok(await control.locator('#row-remove').isDisabled());
  await text(iframe, 'مركز الخدمات يفتح أبوابه').waitFor();
  await control.locator('#row-copy').click();
  assert.equal(await rows.count(), 2);
  assert.equal(await field('Headline').inputValue(), 'مركز الخدمات يفتح أبوابه');
  assert.equal(await program('play').isDisabled(), true, 'A copied row needs its own preview before activation');
  await field('Headline').fill('إطلاق مبادرة تعليمية');
  await field('Role').fill('محرّر');
  await field('Breaking').fill('التعليم');
  await field('Name').fill('عمر سليم');
  await control.locator('#row-remove').click();
  assert.equal(await rows.count(), 1);
  await control.locator('#row-undo').click();
  await choose('lower-third', 'name');
  assert.equal(await rows.count(), 1);
  assert.equal(await field('Name').inputValue(), 'مراسلة تجريبية');
  await choose('lower-third', 'headline');
  assert.equal(await rows.count(), 2);
  assert.equal(await field('Headline').inputValue(), 'إطلاق مبادرة تعليمية');
  await control.locator('#row-add').click();
  await field('Headline').fill('انطلاق معرض الكتاب');
  await field('Detail').fill('مباشر من المعرض');
  await field('Role').fill('معدّة برامج');
  await field('Breaking').fill('ثقافة');
  await field('Ticker').fill('نشرة المساء');
  await field('Name').fill('رنا حسن');
  assert.equal(await rows.count(), 3);
  await text(iframe, 'مركز الخدمات يفتح أبوابه').waitFor();
  await rows.first().getByRole('button').click();
  for (const width of [1366, 1024]) {
    await control.setViewportSize({ width, height: 768 });
    if (process.env.MADAR_COORD_SCREENSHOT) {
      const path = process.env.MADAR_COORD_SCREENSHOT.replace(/\.png$/, '-' + width + '.png');
      await control.screenshot({ path });
    }
    const previewWidth = await control.locator('iframe').evaluate(frame => frame.getBoundingClientRect().width);
    assert.equal(await control.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.ok(previewWidth >= 320, 'Insufficient preview width ' + previewWidth + ' at ' + width);
    const table = await control.locator('#fields').evaluate(grid => {
      const box = grid.getBoundingClientRect();
      const headers = [...grid.querySelectorAll('th')];
      const index = headers.shift().getBoundingClientRect();
      const cells = [...grid.querySelectorAll('tbody input')];
      const clipped = [...headers, ...cells].filter(el => {
        const rect = el.getBoundingClientRect();
        return !rect.width || !rect.height || rect.right > index.left + 1 || rect.left < box.left - 1 ||
          rect.top < box.top - 1 || rect.bottom > box.bottom + 1;
      });
      return { labels: headers.map(h => h.textContent), fields: cells.length,
        extraWidth: grid.scrollWidth - grid.clientWidth,
        clipped: clipped.map(el => el.getAttribute('aria-label') ?? el.textContent) };
    });
    assert.deepEqual(table, {
      labels: ['Name', 'Role', 'Headline', 'Breaking', 'Detail', 'Ticker'], fields: 18, extraWidth: 0, clipped: [],
    }, 'Check all three rows and the sticky RTL index at ' + width);
    console.log('PASS:', width, '× 768: all 18 fields, six headers, no horizontal scroll. Preview width:', previewWidth);
    assert.equal(await field('Headline').inputValue(), 'مركز الخدمات يفتح أبوابه');
    assert.equal(await live('lower-third', 'headline').isVisible(), true);
    assert.equal(await live('ticker', 'ticker').isVisible(), true);
  }
  await control.setViewportSize({ width: 1366, height: 768 });
  await control.locator('#slot-out').click();
  await live('lower-third', 'headline').waitFor({ state: 'hidden' });
  assert.deepEqual(await held(), { 'lower-third': null, ticker: 'ticker' });
  const routes = await transitions.evaluate(ids => [...ids]);
  for (const id of ['news-ticker-in', 'news-replace', 'news-out']) assert.ok(routes.includes(id), 'No authored ' + id);
  await transitions.evaluate(ids => ids.clear());
  await choose('lower-third', 'breaking');
  await preview('Breaking', 'خبر تجريبي');
  await take('lower-third', 'breaking', 'خبر تجريبي');
  await control.locator('#slot-clear').click();
  await live('lower-third', 'breaking').waitFor({ state: 'hidden' });
  assert.deepEqual(await held(), { 'lower-third': null, ticker: 'ticker' });
  assert.equal(await transitions.evaluate(ids => ids.has('news-out')), false, 'CLEAR must bypass OUT');
  await position();
  await text(iframe, 'الشريط المستقل مستمر').waitFor();

  // An authored rule can activate a different state between two operator
  // commands. Drive that race through the actual OGraf API, then click the
  // stale control. Even the new state in that same slot must remain intact.
  await choose('lower-third', 'name');
  await preview('Name', 'مراسلة ثانية');
  await take('lower-third', 'name', 'مراسلة ثانية');
  const identities = () => graphic.evaluate(el => ({
    count: el.getRecordedActions().length,
    slots: Object.values(el.getPlayoutSnapshot().slots).map(slot => slot.current?.requestId),
  }));
  assert.equal(await graphic.evaluate(async el => (await el.customAction({
    id: 'transition.take', skipAnimation: true,
    payload: { slotId: 'lower-third', stateId: 'headline', data: { headline: 'عنوان بديل' } },
  })).statusCode), 200);
  const before = await identities();
  assert.ok(before.slots.every(Boolean), 'Both live slots must have a request identity');
  assert.equal(await live('lower-third', 'name').isVisible(), true);
  await control.locator('#slot-clear').click();
  await live('lower-third', 'headline').waitFor();
  assert.deepEqual(await held(), { 'lower-third': 'headline', ticker: 'ticker' });
  assert.deepEqual(await identities(), before, 'Stale clear must never reach the player or mutate a lane');
  await text(iframe, 'عنوان بديل').waitFor();
  await position();
  assert.equal(await live('ticker', 'ticker').isVisible(), true);
  await program('cut').click();
  await output.locator('body[data-state=stopped]').waitFor();
  assert.equal(await output.locator('iframe').count(), 0);
  assert.deepEqual(lexerDenials.splice(0).sort(), ['control', 'output']);
  console.log('PASS: Studio coordinated ZIP, selective startup, two slots, replace, patch, drafts, OUT, CLEAR and stale refusal.', hash);

  // A second, independently verified authoring variant uses a retained timer
  // and a timed transport shared by both repeating ticker layers.
  const transport = await newsPackage(studio, { transports: true });
  const second = join(dir, 'news-transport.ograf.zip');
  await writeFile(second, transport.bytes);
  auxiliary = await startRehearsal(second, transport.hash, player, { output: true, independentOutput: true });
  const rundown = await (await fetch(new URL('rundown.json', auxiliary.url))).json();
  expected = lexerDiagnostic(rundown.cues[0].frame);
  origins.add(new URL(auxiliary.url).origin);
  origins.add(auxiliary.rendererOrigin);
  await control.goto(auxiliary.url);
  await output.goto(auxiliary.outputUrl);
  await output.locator('body[data-state=ready]').waitFor();
  await choose('lower-third', 'name');
  await preview('Name', 'تجربة المؤقت');
  await take('lower-third', 'name', 'تجربة المؤقت');
  const timer = iframe.locator('[data-transition-layer-id="news-clock"]').first();
  const clock = async () => (await timer.textContent()).slice(0, 8);
  const tool = async operation => {
    await control.locator('#tool-select').selectOption('clock:name-news-clock:' + operation);
    await control.locator('#tool-run').click();
    await control.locator('#tool-run:enabled').waitFor();
  };
  assert.equal(await clock(), '00:00:00');
  await tool('start');
  await timer.filter({ hasText: /^(?!00:00:00)\d\d:\d\d:\d\d/ }).waitFor({ state: 'attached' });
  await tool('pause');
  const stopped = await clock();
  assert.notEqual(stopped, '00:00:00');
  await choose('ticker', 'ticker');
  assert.equal(await control.locator('#tool-run').isVisible(), false, 'Timer cannot run on the wrong slot');
  await preview('Ticker', 'الشريط المتحرك');
  await take('ticker', 'ticker', 'الشريط المتحرك');
  await control.locator('#loop-pause').click();
  await control.locator('#loop-resume:enabled').waitFor();
  const loop = () => graphic.evaluate(el => el.getPlayoutSnapshot().loops.find(item =>
    item.slotId === 'ticker' && item.groupId === 'Headlines'));
  assert.equal((await loop()).paused, true);
  // Observe over a full clock second: both controls should be holding.
  const stationary = await crawl.evaluate(async el => {
    const left = el.getBoundingClientRect().x;
    await new Promise(resolve => setTimeout(resolve, 1150));
    return left === el.getBoundingClientRect().x;
  });
  assert.ok(stationary, 'Pause must stop ticker motion');
  assert.equal(await clock(), stopped);
  await control.locator('#loop-next').click();
  await control.locator('#loop-next:enabled').waitFor();
  await control.locator('#loop-resume').click();
  await control.locator('#loop-pause:enabled').waitFor();
  assert.equal((await loop()).paused, false);
  assert.ok(await crawl.evaluate(async el => {
    const x = el.getBoundingClientRect().x;
    await new Promise(resolve => setTimeout(resolve, 650));
    return el.getBoundingClientRect().x !== x;
  }), 'Resume must restore ticker motion');
  await choose('lower-third', 'name');
  await tool('reset');
  assert.equal(await clock(), '00:00:00');
  assert.deepEqual(await graphic.evaluate(el => el.getRecordedActions()
    .filter(row => row.action.type === 'customAction')
    .map(({ action: { params } }) => params.payload.actionId ?? params.id)), [
    'transition.take', 'clock:name-news-clock:start', 'clock:name-news-clock:pause', 'transition.take',
    'loop.pause', 'loop.next', 'loop.resume', 'clock:name-news-clock:reset',
  ]);
  if (process.env.MADAR_COORD_SCREENSHOT) await control.screenshot({
    path: process.env.MADAR_COORD_SCREENSHOT.replace(/\.png$/, '-transport.png'),
  });
  await program('cut').click();
  await output.locator('body[data-state=stopped]').waitFor();
  assert.deepEqual(blocked, []);
  assert.deepEqual(errors, []);
  assert.deepEqual(lexerDenials.sort(), ['control', 'output']);
  console.log('PASS: retained timer start/pause/reset and actual ticker group pause/next/resume.', transport.hash);
  console.log('CSP: blocked Studio 0.50 es-module-lexer WebAssembly in each frame. No other page errors or remote requests.');
} catch (error) {
  if (control && !control.isClosed()) {
    console.error(await control.locator('#status,#program-state,#slot-status').allTextContents());
  }
  console.error({ errors, blocked, lexerDenials });
  throw error;
} finally {
  await browser?.close();
  server?.close();
  auxiliary?.close();
  await rm(dir, { recursive: true, force: true });
}

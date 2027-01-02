// Load the deployed .exe's real classes, resources and WinForms handlers via
// HiddenHost.exe. Run the browser with a disposable profile and local origin only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { checkWebInterface } from './web-interface.mjs';
import { checkStudio } from './studio.mjs';

const out = resolve(process.argv[2]);
const source = fileURLToPath(new URL('../../../public/prompter/', import.meta.url));
process.env.TMP = process.env.TEMP = process.env.TMPDIR = out;
const { chromium } = await import('playwright');
const shell = join(process.env.USERPROFILE, 'AppData/Local/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-win64/chrome-headless-shell.exe');
const fixture = randomUUID();
const hosts = [];
async function startHost(profile = fixture) {
  // HiddenHost maps this ID to one disposable settings folder under the test output.
  const host = spawn(join(out, 'HiddenHost.exe'), [profile], { cwd: out, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const exit = once(host, 'exit');
  hosts.push(async () => {
    if (host.exitCode == null) host.stdin.end('exit\n');
    assert.equal((await exit)[0], 0);
  });
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  async function read() {
    const { value, done } = await lines.next();
    assert(!done, 'The local executable host stopped unexpectedly');
    return value;
  }
  const url = new URL(await read());
  assert.equal(url.protocol, 'http:');
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.search, '?portable=1');
  assert.match(url.pathname, /^\/[a-f0-9]{48}\/index\.html$/);
  return { url, key(name) {
    host.stdin.write(name + '\n');
    return read();
  }};
}
const numeric = { size:[24,180], marker:[20,65], width:[55,92], lineGap:[130,210], font:[0,2], guide:[0,2], ink:[0,2], wpm:[60,240] };
const flags = ['mirror', 'vertical', 'advance', 'manual', 'bold', 'focus'];
function validPrefs(prefs) {
  return prefs && Object.keys(prefs).length === flags.length + Object.keys(numeric).length + Number('layouts' in prefs) &&
    (!('layouts' in prefs) || (Array.isArray(prefs.layouts) && prefs.layouts.length<=8 &&
      prefs.layouts.every(row=>Object.keys(row).sort().join(',')==='name,prefs,startup' && typeof row.startup==='boolean' &&
        typeof row.name==='string' && !('layouts' in row.prefs) && validPrefs(row.prefs)))) &&
    flags.every(k => typeof prefs[k] === 'boolean') &&
    Object.entries(numeric).every(([k,[min,max]]) => Number.isInteger(prefs[k]) && prefs[k] >= min && prefs[k] <= max);
}
const errors = [];
async function isolatedContext(browser, url, allowSelection = false) {
  const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
  context.setDefaultTimeout(9000);
  const clients = new Set(), writes = [];
  const fault = { remaining:0 };
  const service = new URL('./control', url).href;
  const picker = new URL('./open-madar', url).href;
  const display = new URL('./display-prefs', url).href;
  context.on('page', page => page.on('pageerror', err => errors.push(err.message)));
  await context.route('**/*', route => {
    const request = route.request();
    const target = new URL(request.url());
    if (target.origin !== url.origin || !target.pathname.startsWith(new URL('./', url).pathname)) {
      errors.push('Unexpected network route');
      return route.abort();
    }
    if (request.method() === 'POST') {
      const state = request.postDataJSON();
      if (request.url() === service && 'studio' in state) {
        if (!['ready','offline','manual','script','story','waiting'].includes(state.studio)) errors.push('Invalid studio status');
        delete state.studio;
      }
      const keys = Object.keys(state).sort().join(',');
      if (request.url() === picker) {
        if (keys !== 'client' || !clients.has(state.client)) errors.push('Invalid picker request');
      } else if (request.url() === new URL('./language',url).href) {
        if (keys !== 'client,language' || !clients.has(state.client) || !['ar','en'].includes(state.language)) errors.push('Unexpected language data');
      } else if (request.url() === display) {
        if (keys !== 'client,prefs' || !clients.has(state.client) || !validPrefs(state.prefs)) errors.push('Unexpected display data');
        writes.push(state.prefs);
      } else if (request.url() === service &&
          (keys === 'ack,blank,client,manual,playing,title,wpm' ||
           (allowSelection && keys === 'ack,blank,client,manual,playing,selection,title,wpm' && /^[a-f0-9]{32}$/.test(state.selection))) &&
          typeof state.manual === 'boolean' && !request.postData().includes('عبارة خاصة')) {
        clients.add(state.client);
        if (fault.remaining>0) {
          fault.remaining--;
          return route.abort('failed');
        }
      } else errors.push('Unexpected controller data');
    }
    return route.continue();
  });
  return { context, clients, writes, service, picker, display, fault };
}
let browser;
try {
  const {url, key} = await startHost();
  browser = await chromium.launch({ executablePath: existsSync(shell) ? shell : undefined, headless: true,
    args: ['--disable-component-update', '--disable-background-networking', '--disable-sync', '--no-first-run',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--proxy-server=127.0.0.1:1', '--proxy-bypass-list=127.0.0.1'] });
  if (process.argv[3]) await checkStudio(browser,startHost,isolatedContext,out,resolve(process.argv[3]));
  const {context, clients, writes, service, picker, display, fault} = await isolatedContext(browser, url);
  const assets = new Map();
  const control = await context.newPage();
  control.on('response', response => {
    const target = new URL(response.url());
    if (response.request().method() === 'GET') assets.set(target.pathname.split('/').pop(), response.body());
  });
  const initial = control.waitForResponse(r => r.url() === display && r.request().method() === 'GET');
  await control.goto(url.href);
  assert.deepEqual(await (await initial).json(), {}, 'First launch must use a new test folder');
  for (const name of ['index.html', 'app.js', 'app.css']) {
    assert.deepEqual(await assets.get(name), await readFile(join(source, name)), 'Embedded ' + name + ' differs from web files');
  }
  await control.locator('#connection').filter({ hasText: 'كنترول ويندوز' }).waitFor();
  assert.equal(await control.locator('#motion').getAttribute('aria-pressed'), 'false');
  assert.equal(await control.locator('#speed').inputValue(), '130');
  assert.equal(writes.length, 0, 'Opening the controller must not overwrite preferences');
  async function requestPicker(selector) {
    const result = control.waitForResponse(r => r.url() === picker);
    await control.locator(selector).click();
    assert.equal((await result).status(), 200);
    assert.equal(await key('picker'), 'picker');
  }
  await requestPicker('#madar');
  const story = { version: 1, title: 'نشرة اختبار محلية', active: 0, items: [
    {id:'A', title:'العنوان الأول', text:'عبارة خاصة في نص الاختبار '.repeat(12)},
    {id:'B', title:'العنوان الثاني', text:'فقرة أخرى '.repeat(12)},
  ]};
  await control.locator('#open').click();
  await control.locator('#file').setInputFiles({ name:'synthetic.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify(story)) });
  await control.locator('#editor button[type=submit]').click();
  await control.locator('#title').filter({hasText:story.items[0].title}).waitFor();
  await control.waitForResponse(r => r.url() === service && r.request().postDataJSON().title === story.items[0].title);
  assert.equal(await key('online'), 'yes');
  const [screen] = await Promise.all([control.waitForEvent('popup'), control.locator('#display').click()]);
  await screen.locator('#paper').filter({hasText:'عبارة خاصة'}).waitFor();
  let id = 0;
  async function click(button, action, check) {
    const nextId = ++id;
    const ack = control.waitForResponse(response => {
      if (response.url() !== service || response.status() !== 200) return false;
      const data = response.request().postDataJSON();
      return data.ack === nextId && check(data);
    });
    assert.equal(await key(button), action);
    await ack;
  }
  await click('play', 'play', data => data.playing);
  assert.equal(await key('reviewFile'),'rejected','Never accept an Explorer file during playback');
  const languagePosted=control.waitForResponse(r=>r.url()===new URL('./language',url).href && r.ok());
  await control.locator('#language').selectOption('en');
  await languagePosted;
  await screen.locator('html[lang="en"][dir="ltr"]').waitFor();
  assert.equal(await key('language'),'Madar Prompter');
  assert.equal(await control.locator('#mode').textContent(),'Reading');
  assert.equal(await screen.locator('#paper').textContent(),story.items[0].text.trim());
  assert.equal(await screen.locator('#paper').evaluate(el=>getComputedStyle(el).direction),'rtl');
  assert.equal(await key('switch'),'ملقّن مدار');
  await control.locator('html[lang="ar"][dir="rtl"]').waitFor();
  assert.equal(await key('close'), 'tray');
  await control.waitForResponse(r => r.url() === service && r.request().postDataJSON().playing);
  await control.waitForFunction(() => Number(document.getElementById('seek').value) > 0);
  // A single lost loopback poll must not stop the presenter mid-sentence.
  fault.remaining = 1;
  await control.waitForEvent('requestfailed', r => r.url() === service);
  const recovered = await control.waitForResponse(r => r.url() === service && r.ok());
  assert.equal(recovered.request().postDataJSON().playing,true);
  assert.equal(recovered.request().postDataJSON().ack,id);
  fault.remaining = Infinity;
  await control.locator('#connection').filter({hasText:'انقطع'}).waitFor();
  assert.equal(await control.locator('#mode').textContent(),'متوقف');
  fault.remaining = 0;
  await control.locator('#notice').filter({hasText:'عاد الاتصال'}).waitFor();
  const stoppedPosition=await control.locator('#seek').inputValue();
  await control.waitForResponse(r=>r.url()===service && !r.request().postDataJSON().playing);
  assert.equal(await control.locator('#seek').inputValue(),stoppedPosition,'A confirmed outage must stay paused');
  await click('play','play',d=>d.playing);
  await click('play', 'pause', data => !data.playing);
  await click('restart', 'restart', data => !data.playing);
  assert.equal(await control.locator('#seek').inputValue(), '0');
  const cue = performance.now();
  const elapsed = () => Math.round(performance.now() - cue);
  const [timeToChange,nextAck] = await Promise.all([
    screen.waitForFunction(() => document.querySelector('#paper').textContent.includes('فقرة أخرى')).then(elapsed),
    click('next', 'next', data => data.title === story.items[1].title).then(elapsed),
  ]);
  const resting = await screen.locator('#paper').evaluate(el => el.style.transform);
  const [moving,playAck] = await Promise.all([
    // The display animates independently. Its hidden seek field only updates on heartbeats.
    screen.waitForFunction(value => document.querySelector('#paper').style.transform !== value, resting).then(elapsed),
    click('play', 'play', data => data.playing).then(elapsed),
  ]);
  await click('play', 'pause', data => !data.playing);
  const gaps = await control.evaluate(url => {
    const entries = performance.getEntriesByName(url);
    return entries.slice(1).map((row, i)=>Math.round(row.startTime-entries[i].responseEnd)).sort((a,b)=>a-b);
  },service);
  const median = gaps[Math.floor(gaps.length / 2)];
  assert.ok(median >= 80 && median < 250, 'Unexpected local control polling interval ' + median);
  assert.ok(gaps.some(delay=>delay>=290), 'A disconnect must retain the 300 ms delay');
  console.log('PASS loopback polling median '+median+' ms. Times from Next in ms: story '+timeToChange+', Next ACK '+nextAck+', presenter motion '+moving+', Play ACK '+playAck);
  await click('prev', 'prev', data => data.title === story.items[0].title);
  await click('faster', 'faster', data => data.wpm === 135);
  await click('slower', 'slower', data => data.wpm === 130);

  // The native mode switch must pause an already moving script. The glass
  // follows the same word offset even when its line breaks differ.
  await click('play', 'play', data => data.playing && !data.manual);
  const pausedManual = data => data.manual && !data.playing && data.wpm === 130;
  await click('mode', 'manual', pausedManual);
  assert.equal(await control.locator('#motion').getAttribute('aria-pressed'), 'true');
  await click('restart', 'restart', pausedManual);
  const position = () => control.locator('#seek').inputValue().then(Number);
  const follows = value => screen.waitForFunction(n => Number(document.querySelector('#seek').value) === n, value);
  assert.equal(await position(), 0);
  await follows(0);
  // Two independent local displays share a word position, not a pixel offset.
  // Use a second, narrower window to send a burst before a frame can return.
  const [narrow] = await Promise.all([control.waitForEvent('popup'), control.locator('#display').click()]);
  await narrow.setViewportSize({width:540,height:670});
  await narrow.locator('#paper').filter({hasText:story.items[0].text.trim()}).waitFor();
  const grant = async allowed => {
    await control.locator('#options').click();
    await control.locator('#presenterControl').setChecked(allowed);
    await control.locator('#settings .close.primary').click();
    await Promise.all([screen,narrow].map(page=>page.locator('body.canDrive').waitFor({state:allowed?'attached':'detached'})));
  };
  const burst = key => narrow.evaluate(key => {
    for(let i=0;i<2;i++) document.body.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));
  },key);
  const synced = value => Promise.all([control,screen,narrow].map(page=>
    page.waitForFunction(n=>Number(document.querySelector('#seek').value)===n,value)));
  await grant(true);
  const thirdLine = page => page.evaluate(()=>{
    const words = [...document.querySelectorAll('#paper [data-word]')];
    const y = [...new Set(words.map(w=>w.offsetTop))][2];
    return Math.round(1000*words.findIndex(w=>w.offsetTop===y)/words.length);
  });
  const expectedLine = await thirdLine(narrow);
  assert.ok(expectedLine>0 && expectedLine<await thirdLine(screen),'Displays must wrap differently');
  await burst('ArrowDown');
  await synced(expectedLine);
  await burst('ArrowUp');
  await synced(0);
  await grant(false);
  await burst('ArrowDown');
  await control.waitForResponse(r=>r.url()===service && r.ok() && r.request().postDataJSON().manual);
  await synced(0);
  await narrow.close();
  console.log('PASS two embedded presenter windows, independent wrapping, rapid line steps and revoked control');
  const top = await screen.locator('#paper').evaluate(paper => paper.style.transform);
  await click('play', 'lineDown', pausedManual);
  const oneLine = await position();
  assert.ok(oneLine > 0, 'Play in manual mode must advance exactly one line');
  await follows(oneLine);
  assert.notEqual(await screen.locator('#paper').evaluate(paper => paper.style.transform), top);
  await click('lineDown', 'lineDown', pausedManual);
  const twoLines = await position();
  assert.ok(twoLines > oneLine);
  await follows(twoLines);
  await click('lineUp', 'lineUp', pausedManual);
  assert.equal(await position(), oneLine);
  await follows(oneLine);
  const size = Number(await control.locator('#size').inputValue());
  const screenSize = value => screen.waitForFunction(n => parseFloat(getComputedStyle(document.querySelector('#paper')).fontSize) === n, value);
  await click('fontUp', 'fontUp', pausedManual);
  assert.equal(Number(await control.locator('#size').inputValue()), size + 4);
  await screenSize(size + 4);
  await click('fontDown', 'fontDown', pausedManual);
  assert.equal(Number(await control.locator('#size').inputValue()), size);
  await screenSize(size);
  assert.equal(await position(), oneLine, 'Changing type size must preserve the reading position');
  await click('mode', 'auto', data => !data.playing && !data.manual);
  assert.equal(await control.locator('#motion').getAttribute('aria-pressed'), 'false');
  await click('black', 'black', data => data.blank);
  await screen.locator('body.black').waitFor({state:'attached'});
  await requestPicker('#chooseMadar');
  await click('reviewFile','reviewFile', data=>data.blank && data.title===story.items[0].title);
  await control.locator('#files').waitFor();
  assert.equal(await control.locator('#file').evaluate(el=>el.files[0].name),'تجربة.txt');
  assert.equal(await screen.locator('#paper').textContent(),story.items[0].text.trim());
  await control.keyboard.press('Escape');
  await click('invalid', 'invalid', data => data.blank && data.title === story.items[0].title);
  await control.locator('#notice').filter({hasText:'تعذّر فتح النسخة'}).waitFor();
  await click('reviewFile','reviewFile', data=>data.blank && data.title===story.items[0].title);
  await control.locator('#editor button[type=submit]').click();
  await screen.waitForFunction(()=>document.querySelector('#paper').textContent==='نص تجريبي للمراجعة');
  assert.equal(await screen.locator('body.black').count(),1,'Import does not unblank the glass');
  await control.waitForResponse(r=>r.url()===service && r.request().postDataJSON().title==='نص تجريبي للمراجعة' &&
    !r.request().postDataJSON().playing && r.request().postDataJSON().blank);
  console.log('PASS Windows file drop, active playback rejected, review, cancel, explicit import with glass blank');
  await click('load', 'load', data => data.blank && !data.playing && data.title === 'نص من مدار');
  assert.equal(await screen.locator('body.black').count(), 1);
  await click('black', 'show', data => !data.blank);
  await screen.locator('body.black').waitFor({state:'detached'});
  await screen.locator('#paper').filter({hasText:'النسخة المصرح بها'}).waitFor();
  await control.screenshot({path: join(out, 'controller.png')});
  await screen.screenshot({path: join(out, 'screen.png')});
  assert.equal(clients.size, 1, 'The display must not poll commands');

  // Change real controls without waiting between adjacent range input events.
  // Only the last value from a fast drag should reach the local settings file.
  await click('faster', 'faster', data => data.wpm === 135 && !data.manual);
  await control.locator('#options').click();
  await control.locator('#presenterControl').check();
  await screen.locator('body.canDrive').waitFor({state:'attached'});
  await control.locator('#advance').check();
  await control.locator('#mirror').check();
  await control.locator('#ink').selectOption('1');
  await control.locator('#guideStyle').selectOption('1');
  const changed = control.waitForResponse(r => r.url() === display && r.request().method() === 'POST' &&
    r.request().postDataJSON().prefs.marker === 42);
  await control.locator('#marker').evaluate(input => {
    for (const value of [40, 41, 42]) {
      input.value = String(value);
      input.dispatchEvent(new Event('input', {bubbles:true}));
    }
  });
  assert.equal((await changed).status(), 200);
  assert.deepEqual(writes.filter(p => p.marker >= 40).map(p => p.marker), [42]);
  await control.locator('#settings .close.primary').click();
  const finalSave = control.waitForResponse(r => r.url() === display && r.request().method() === 'POST' &&
    r.request().postDataJSON().prefs.manual === true);
  await click('manual', 'manual', data => data.manual && data.wpm === 135 && !data.playing);
  const saved = await finalSave;
  assert.equal(saved.status(), 200);
  // Chromium may discard a keepalive POST response body the page never reads.
  // Check what the Windows host actually committed in this test's private folder.
  const directory = join(out, 'test-display-' + fixture.replaceAll('-', ''));
  const expected = JSON.parse(await readFile(join(directory, 'display-prefs.json'), 'utf8'));
  assert.deepEqual(expected, writes.at(-1));
  assert.ok(validPrefs(expected) && expected.advance && expected.manual && expected.mirror &&
    expected.marker === 42 && expected.wpm === 135 && expected.guide === 1 && expected.ink === 1);
  assert.equal(await control.evaluate(() => localStorage.getItem('madar.prompter.display.v1')), null);
  const fresh = await context.newPage();
  const stale = control.waitForResponse(r => r.url() === service && r.status() === 409);
  await fresh.goto(url.href);
  await stale;
  await control.locator('#connection').filter({hasText:'نافذة أخرى'}).waitFor();
  assert.equal(clients.size, 2);
  await fresh.close();
  await delay(2600);
  assert.equal(await key('online'), 'no', 'No old tab can reacquire the session');
  await context.close();

  // Keep the disconnected listener bound until the next one starts so Windows
  // must allocate a different port. The second browser has no storage in common.
  const next = await startHost();
  assert.notEqual(next.url.port, url.port);
  assert.notEqual(next.url.pathname, url.pathname);
  const second = await isolatedContext(browser, next.url, true);
  const reopened = await second.context.newPage();
  const restored = reopened.waitForResponse(r => r.url() === second.display && r.request().method() === 'GET');
  const report = reopened.waitForResponse(r => r.url() === second.service && r.status() === 200 &&
    r.request().postDataJSON().manual && r.request().postDataJSON().wpm === 135);
  await reopened.goto(next.url.href);
  assert.deepEqual(await (await restored).json(), expected, 'Portable settings must survive changing the port and origin');
  const state = (await report).request().postDataJSON();
  assert.equal(state.title, '');
  assert.equal(state.selection, undefined);
  assert.equal(state.playing || state.blank, false);
  assert.equal(await reopened.locator('#motion').getAttribute('aria-pressed'), 'true');
  assert.equal(await reopened.locator('#presenterControl').isChecked(), false, 'Presenter control must be granted again each session');
  assert.equal(await reopened.locator('#paper').textContent(), '');
  for (const name of flags.filter(k => k !== 'manual')) {
    assert.equal(await reopened.locator('#' + name).isChecked(), expected[name], name);
  }
  for (const name of Object.keys(numeric)) {
    const id = {guide:'guideStyle', wpm:'speed'}[name] || name;
    assert.equal(Number(await reopened.locator('#' + id).inputValue()), expected[name], name);
  }
  assert.equal(second.writes.length, 0, 'Restoring display preferences should not trigger another save');
  assert.equal(await next.key('online'), 'yes');

  // Use the real Windows controller's selection and ACK, without credentials or a server.
  const desktopAck = id => reopened.waitForResponse(r => r.url() === second.service && r.ok() &&
    r.request().postDataJSON().ack === id).then(r => r.request().postDataJSON());
  const loadAck = desktopAck(1);
  assert.equal(await next.key('linkedLoad'), 'linkedLoad');
  const { selection } = await loadAck;
  assert.match(selection, /^[a-f0-9]{32}$/, 'The browser must return the native selection with the load ACK');
  assert.equal(await reopened.locator('#paper').textContent(), 'فقرة ثابتة');
  assert.equal(await reopened.locator('#noteText').textContent(),'ملاحظة ثابتة');
  assert.equal(await reopened.locator('#list span').last().textContent(), 'التالي');
  const refreshAck = desktopAck(2);
  assert.equal(await next.key('linkedRefresh'), 'linkedRefresh');
  assert.equal((await refreshAck).selection, selection);
  assert.equal(await reopened.locator('#paper').textContent(), 'فقرة ثابتة');
  assert.equal(await reopened.locator('#list span').last().textContent(), 'التالي المعدل');
  await reopened.locator('#seek').fill('450');
  const noteAck=desktopAck(3);
  assert.equal(await next.key('linkedNote'),'linkedNote');
  assert.equal((await noteAck).selection,selection);
  assert.equal(await reopened.locator('#noteText').textContent(),'ملاحظة ثابتة');
  assert.equal(await reopened.locator('#seek').inputValue(),'450');
  await reopened.locator('#next').click();
  assert.equal(await reopened.locator('#paper').textContent(), 'تعديل جديد');
  assert.equal(await reopened.locator('#noteText').textContent(),'ملاحظة محدثة');
  console.log('PASS Windows presenter notes: refresh updates future cue only and preserves copy and position');
  assert.equal(await next.key('switch'),'Madar Prompter');
  await reopened.locator('html[lang="en"]').waitFor();
  await reopened.locator('#seek').fill('450');
  await reopened.locator('#options').click();
  await reopened.locator('#layouts summary').click();
  await reopened.locator('#focus').check();
  await reopened.locator('#layoutName').fill('Studio A');
  await reopened.locator('#saveLayout').click();
  const savedLayout=reopened.waitForResponse(r=>r.url()===second.display && r.request().method()==='POST' &&
    r.request().postDataJSON().prefs.layouts?.[0].startup && r.ok());
  await reopened.locator('#defaultLayout').click();
  await savedLayout;
  await reopened.locator('#focus').uncheck();
  await reopened.locator('#applyLayout').click();
  assert(await reopened.locator('#focus').isChecked());
  assert.equal(await reopened.locator('#seek').inputValue(),'450');
  assert.equal(await reopened.locator('#paper').textContent(),'تعديل جديد');
  await reopened.screenshot({path:join(out,'english-layouts.png')});
  await reopened.locator('#settings .close.primary').click();
  await reopened.screenshot({path:join(out,'english-controller.png')});
  await reopened.setViewportSize({width:360,height:740});
  await reopened.screenshot({path:join(out,'english-mobile.png')});
  assert(await reopened.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await reopened.locator('#options').click();
  const changedLayout=reopened.waitForResponse(r=>r.url()===second.display && r.request().method()==='POST' &&
    r.request().postDataJSON().prefs.focus===false && r.ok());
  await reopened.locator('#focus').uncheck();
  await changedLayout;
  await reopened.reload();
  await reopened.locator('html[lang="en"]').waitFor();
  await reopened.locator('body.focus').waitFor();
  assert.equal(await reopened.locator('#paper').textContent(),'');
  assert.equal(await reopened.locator('#presenterControl').isChecked(),false);

  // Stall only the initial preferences read. All control requests still reach the EXE.
  const file = join(directory,'display-prefs.json');
  const beforeEdit = JSON.parse(await readFile(file,'utf8'));
  let release, started;
  const gate = new Promise(resolve => { release = resolve; });
  const reading = new Promise(resolve => { started = resolve; });
  await reopened.route(second.display, async route => {
    if (route.request().method() === 'GET') { started(); await gate; }
    return route.fallback();
  });
  await reopened.reload({waitUntil:'domcontentloaded'});
  await reading;
  const countBefore = second.writes.length;
  const firstSave = reopened.waitForResponse(r=>r.url()===second.display && r.request().method()==='POST');
  try {
    assert(await reopened.locator('#saveLayout').isDisabled());
    assert(await reopened.locator('#resetLayout').isDisabled());
    await reopened.locator('#fontUp').click();
    assert.equal(await reopened.locator('#size').inputValue(),'80');
    await delay(260);
    assert.equal(second.writes.length,countBefore,'No write until the initial library is known');
  } finally { release(); }
  assert.equal((await firstSave).status(),200);
  await reopened.unroute(second.display);
  const afterEdit = {...beforeEdit,size:80};
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')),afterEdit,'Merge early edits without losing layouts, default or other settings');
  assert.equal(await reopened.locator('#layoutList option').first().textContent(),'★ Studio A');
  assert.equal(await reopened.locator('#size').inputValue(),'80','Do not reset the active preview on a late GET');
  assert.equal(await reopened.locator('#focus').isChecked(),false,'Do not apply a default layout over an edited preview');

  for (const fail of [route=>route.abort('failed'),route=>route.fulfill({status:503,json:{}}),
      route=>route.fulfill({json:{layouts:[{}]}}),route=>route.fulfill({status:200,body:'{'})]) {
    const written = second.writes.length;
    await reopened.route(second.display,route => route.request().method()==='GET' ? fail(route) : route.fallback());
    await reopened.reload();
    await reopened.locator('html[lang="en"]').waitFor();
    await reopened.locator('#layoutStatus').filter({hasText:'this session only'}).waitFor({state:'attached'});
    assert(await reopened.locator('#saveLayout').isDisabled());
    assert(await reopened.locator('#resetLayout').isDisabled());
    await reopened.locator('#fontUp').click();
    assert.equal(await reopened.locator('#size').inputValue(),'80','Local controls remain usable');
    await delay(270);
    await reopened.unroute(second.display);
    assert.equal(second.writes.length,written,'A failed or invalid GET prohibits writes');
    assert.deepEqual(JSON.parse(await readFile(file,'utf8')),afterEdit);
  }
  await reopened.reload();
  await reopened.locator('body.focus').waitFor();
  assert.equal(await reopened.locator('#size').inputValue(),'76','On recovery the original startup layout is restored');
  console.log('PASS delayed GET, retained startup layout, failed GET and corrupt settings stay read-only, recovery');
  await reopened.locator('#options').click();
  await reopened.locator('#resetLayout').click();
  assert.equal(await reopened.locator('#focus').isChecked(),false);
  assert.equal(await reopened.locator('#size').inputValue(),'76');
  assert.equal(await reopened.locator('#layoutList option').first().textContent(),'Studio A');
  const factory=reopened.waitForResponse(r=>r.url()===second.display && r.request().method()==='POST' &&
    r.request().postDataJSON().prefs.layouts?.[0].startup===false && r.ok());
  await factory;
  assert.equal(await next.key('switch'),'ملقّن مدار');
  await reopened.close();

  // A legacy host may send a hyphenated UUID. Echo it verbatim and reject malformed IDs.
  const legacy = await second.context.newPage();
  const uuid = randomUUID();
  const queued = [{ id:1, action:'load', selection:uuid, script:story }];
  await legacy.route(second.service, route => route.fulfill({json:{commands:queued.splice(0)}}));
  const legacyAck = id => legacy.waitForRequest(r => r.url() === second.service &&
    r.postDataJSON().ack === id).then(r => r.postDataJSON());
  const oldLoad = legacyAck(1);
  await legacy.goto(next.url.href);
  assert.equal((await oldLoad).selection, uuid);
  const malformed = legacyAck(2);
  queued.push({ id:2, action:'load', selection:'x'.repeat(32), script:story });
  assert.equal((await malformed).selection, undefined);
  await second.context.close();
  // Drop the portable flag to exercise the standalone web UI over the same isolated listener.
  const web = await isolatedContext(browser, url);
  await checkWebInterface(web.context, url, out);
  assert.equal(web.clients.size,0);
  await web.context.close();
  assert.deepEqual(errors, []);
  console.log('PASS portable EXE: local only, embedded assets, both Madar launchers, blank and rejected loads, Arabic file, X during reading, manual and automatic WinForms commands, line and font changes on the glass, tab handoff, display preferences across ports, native linked refresh, legacy and malformed selection IDs');
} finally {
  await browser?.close();
  await Promise.all(hosts.map(stop => stop()));
}

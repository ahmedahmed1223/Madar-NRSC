// Load the deployed .exe's real classes, resources and WinForms handlers via
// HiddenHost.exe. Run the browser with a disposable profile and local origin only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const out = resolve(process.argv[2]);
const source = fileURLToPath(new URL('../../../public/prompter/', import.meta.url));
process.env.TMP = process.env.TEMP = process.env.TMPDIR = out;
const { chromium } = await import('playwright');
const shell = join(process.env.USERPROFILE, 'AppData/Local/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-win64/chrome-headless-shell.exe');
const host = spawn(join(out, 'HiddenHost.exe'), [], { cwd: out, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
const exit = once(host, 'exit');
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
async function read() {
  const { value, done } = await lines.next();
  assert(!done, 'The local executable host stopped unexpectedly');
  return value;
}
async function key(name) {
  host.stdin.write(name + '\n');
  return read();
}
let browser;
try {
  const url = new URL(await read());
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.search, '?portable=1');
  const service = new URL('./control', url).href;
  const picker = new URL('./open-madar', url).href;
  browser = await chromium.launch({ executablePath: existsSync(shell) ? shell : undefined, headless: true,
    args: ['--disable-component-update', '--disable-background-networking', '--disable-sync', '--no-first-run',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--proxy-server=127.0.0.1:1', '--proxy-bypass-list=127.0.0.1'] });
  const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
  context.setDefaultTimeout(7000);
  const errors = [], clients = new Set();
  const assets = new Map();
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
      if (request.url() === picker) {
        if (Object.keys(state).join(',') !== 'client' || !clients.has(state.client)) errors.push('Invalid picker request');
        return route.continue();
      }
      if (request.url() !== service || Object.keys(state).sort().join(',') !== 'ack,blank,client,playing,title,wpm' ||
          request.postData().includes('عبارة خاصة')) errors.push('Unexpected controller data');
      clients.add(state.client);
    }
    return route.continue();
  });
  const control = await context.newPage();
  control.on('response', response => {
    const target = new URL(response.url());
    if (response.request().method() === 'GET') assets.set(target.pathname.split('/').pop(), response.body());
  });
  await control.goto(url.href);
  for (const name of ['index.html', 'app.js', 'app.css']) {
    assert.deepEqual(await assets.get(name), await readFile(join(source, name)), 'Embedded ' + name + ' differs from web files');
  }
  await control.locator('#connection').filter({ hasText: 'كنترول ويندوز' }).waitFor();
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
  assert.equal(await key('close'), 'tray');
  await control.waitForResponse(r => r.url() === service && r.request().postDataJSON().playing);
  await control.waitForFunction(() => Number(document.getElementById('seek').value) > 0);
  await click('play', 'pause', data => !data.playing);
  await click('restart', 'restart', data => !data.playing);
  assert.equal(await control.locator('#seek').inputValue(), '0');
  await click('next', 'next', data => data.title === story.items[1].title);
  await screen.locator('#paper').filter({hasText:'فقرة أخرى'}).waitFor();
  await click('prev', 'prev', data => data.title === story.items[0].title);
  await click('faster', 'faster', data => data.wpm === 135);
  await click('slower', 'slower', data => data.wpm === 130);
  await click('black', 'black', data => data.blank);
  await screen.locator('body.black').waitFor({state:'attached'});
  await requestPicker('#chooseMadar');
  await click('invalid', 'invalid', data => data.blank && data.title === story.items[0].title);
  await control.locator('#notice').filter({hasText:'تعذّر فتح النسخة'}).waitFor();
  await click('load', 'load', data => data.blank && !data.playing && data.title === 'نص من مدار');
  assert.equal(await screen.locator('body.black').count(), 1);
  await click('black', 'show', data => !data.blank);
  await screen.locator('body.black').waitFor({state:'detached'});
  await screen.locator('#paper').filter({hasText:'النسخة المصرح بها'}).waitFor();
  await control.screenshot({path: join(out, 'controller.png')});
  await screen.screenshot({path: join(out, 'screen.png')});
  assert.equal(clients.size, 1, 'The display must not poll commands');
  const fresh = await context.newPage();
  const stale = control.waitForResponse(r => r.url() === service && r.status() === 409);
  await fresh.goto(url.href);
  await stale;
  await control.locator('#connection').filter({hasText:'نافذة أخرى'}).waitFor();
  assert.equal(clients.size, 2);
  await fresh.close();
  await delay(2600);
  assert.equal(await key('online'), 'no', 'No old tab can reacquire the session');
  assert.deepEqual(errors, []);
  await context.close();
  console.log('PASS portable EXE: embedded assets, both Madar launchers, synthetic load while blank, rejected load, Arabic file, X during reading, 9 WinForms actions, display, tab handoff, local only');
} finally {
  await browser?.close();
  host.stdin.end('exit\n');
  const [code] = await exit;
  assert.equal(code, 0);
}

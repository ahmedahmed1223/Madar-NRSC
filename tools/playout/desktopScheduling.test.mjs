// node tools/playout/desktopHarness.test.mjs tools/playout/desktopScheduling.test.mjs
// The harness supplies one local silent WAV, no visible windows or external output.
import assert from 'node:assert/strict';
import {rename, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';

export default async function scheduling({desk, engine, dir, files}) {
  const js = expr => desk.webContents.executeJavaScript(expr, true);
  const click = selector => js('document.querySelector(' + JSON.stringify(selector) + ').click()');
  const set = (selector, value) => js(`{
    const el = document.querySelector(${JSON.stringify(selector)});
    el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event("change",{bubbles:true}));
  }`);
  async function until(expr, limit = 8000) {
    const deadline = Date.now() + limit;
    while (!await js(expr)) {
      if (Date.now() >= deadline) throw Error(expr + '\n' + await js('document.body.innerText.slice(-1000)'));
      await wait(70);
    }
  }
  async function capture(name) {
    await desk.webContents.capturePage();
    await wait(250);
    await writeFile(join(dir, name + '.png'), (await desk.webContents.capturePage()).toPNG());
  }
  assert.equal(desk.isVisible() || engine.isVisible(), false);
  assert.deepEqual(files, [join(dir, 'sample.wav')], 'Use only the harness-generated disposable silent fixture');
  desk.setContentSize(1366, 768);
  await until('document.getElementById("saveStatus").innerText !== "جارٍ استعادة القوائم"');
  await js('window.played=[];desk.onReport(s=>{window.last=s;if(s.state==="playing"&&played.at(-1)!==s.currentId)played.push(s.currentId)});void 0');
  await until('window.last?.state === "idle"');
  const row = n => '#rows tr:nth-child(' + n + ')';
  for (let i = 1; i <= 3; i++) {
    await click(i === 1 ? '#emptyLocal' : '#open');
    await until('document.querySelectorAll("#rows .status.ready").length === ' + i);
    await click(row(i) + ' [data-act=edit]');
    await set('#rowName', ['افتتاح', 'فاصل', 'خارج المجموعة'][i - 1]);
    await set('#outPoint', '1.6');
    await click('#editor .primary');
    await set(row(i) + ' select', i === 1 ? 'loop' : 'next');
  }
  const [first, second, outside] = await js('Array.from(document.querySelectorAll("#rows tr"), r => r.dataset.id)');
  const add = async (scope, from, to, snap = '') => {
    await click('[data-view=plan]');
    await click('#addEvent');
    assert.equal(await js('document.querySelector("#policy").value'), 'protect');
    assert.equal(await js('document.querySelector("#scope").value'), 'playlist');
    await set('#first', from);
    await set('#scope', scope);
    if (to) await set('#last', to);
    assert.equal(await js('document.querySelector("#lastLabel").hidden'), scope !== 'range');
    if (snap) await capture(snap);
  };
  const arm = async () => {
    await js(`{
      const d = new Date(Date.now()+3200);
      document.querySelector("#when").value=new Date(d-d.getTimezoneOffset()*60000).toISOString().slice(0,19);
    }`);
    await click('#eventForm .primary');
    await click('#arm');
    await until('document.querySelector("#armed").textContent.includes("●")');
    assert.equal(await js('document.querySelector("#addEvent").disabled'), true);
  };
  await add('range', outside);
  assert.equal(await js('document.querySelector("#eventForm .primary").disabled'), true);
  await set('#first', first);
  await set('#last', second);
  assert.match(await js('document.querySelector("#planSummary").textContent'), /افتتاح.*فاصل.*00:03\.2/);
  await capture('range-ar');
  await click('#eventForm .primary');
  await click('[data-view=list]');
  await click(row(2) + ' [data-act=down]');
  await click('[data-view=plan]');
  assert.equal(await js('document.querySelector("#arm").disabled'), true);
  assert.match(await js('document.querySelector("#events").textContent'), /تغيّر ترتيب/);
  assert.equal((await js('desk.schedule()')).armed, false);
  await click('#events button');
  await click('[data-view=list]');
  await click(row(3) + ' [data-act=up]');
  // Simulate disappearance after import, without touching any operator file.
  await add('single', first);
  await click('#eventForm .primary');
  await rename(files[0], files[0] + '.offline');
  try {
    await click('#arm');
    await until('document.querySelector("#message").textContent.includes("ملف مجدول")');
    assert.equal((await js('desk.schedule()')).armed, false);
  } finally { await rename(files[0] + '.offline', files[0]); }
  await click('#arm');
  await until('document.querySelector("#armed").textContent.includes("●")');
  await click('#arm');
  await until('document.querySelector("#armed").textContent === "" && !document.querySelector("#addEvent").disabled');
  await click('#events button');
  await add('range', first, second);
  await arm();
  await capture('armed-ar');
  await until('last.state==="playing" && last.scheduledTail && last.cueState==="ready"');
  await click('[data-view=list]');
  // Regular edits after dispatch and even an already queued refresh cannot
  // extend the scheduled run or replace its prepared second clip.
  await set(row(3) + ' select', 'hold');
  const saved = await js('desk.load()');
  assert.deepEqual(saved.events[0].rowIds, [first, second]);
  assert.deepEqual(saved.lists[0].rows.slice(0,2).map(r=>r.end), ['loop', 'next']);
  assert.equal(await js('desk.command(' + JSON.stringify({type:'following',rows:[saved.lists[0].rows[2]]}) + ')'), true);
  await until('last.state==="held"');
  assert.deepEqual(await js('played'), [first, second]);
  assert.equal(await js('!!last.cueId'), false);
  await click('#stop');
  await until('last.state==="idle"');
  await click('#language');
  await until('document.documentElement.lang==="en"');
  await add('single', first, undefined, 'single-en');
  assert.match(await js('document.querySelector("#planSummary").textContent'), /Holding last frame/);
  await arm();
  await until('last.state==="held" && last.scheduledTail');
  assert.deepEqual(await js('played'), [first, second, first]);
  assert.equal(await js('!!last.cueId'), false);
  await capture('schedule-en');
  await click('#stop');
  await until('last.state==="idle"');
  await add('range', first, second);
  await click('#eventForm .primary');
  await click('[data-view=list]');
  await click(row(1) + ' [data-act=edit]');
  await click('#deleteRow');
  await click('[data-view=plan]');
  assert.equal(await js('document.querySelector("#arm").disabled'), true);
  assert.match(await js('document.querySelector("#events .planIssue").textContent'), /order, file or trim changed/);
  assert.equal((await js('desk.schedule()')).armed, false);
  assert.equal((await js('desk.transport({action:"status"})')).state, 'off');
  assert.equal(desk.isVisible() || engine.isVisible(), false);
}

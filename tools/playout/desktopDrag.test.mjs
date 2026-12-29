// node tools/playout/desktopHarness.test.mjs tools/playout/desktopDrag.test.mjs
// The package's own demo files cross the real File -> preload -> Electron boundary.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

export default async function exercise({ desk, engine, dir }) {
  assert(!desk.isVisible() && !engine.isVisible());
  const js = code => desk.webContents.executeJavaScript(code, true);
  const click = selector => js('document.querySelector(' + JSON.stringify(selector) + ').click()');
  const until = async code => {
    const at = Date.now();
    while (!(await js(code))) {
      if (Date.now() - at > 10000) throw Error(code + ' ' + await js('document.body.innerText.slice(-600)'));
      await wait(60);
    }
  };
  const rows = () => js('Array.from(document.querySelectorAll("#rows tr"),tr=>tr.dataset.id)');
  const media = (files, selector = '#list', side = 'after') => js('(()=>{const node=document.querySelector(' +
    JSON.stringify(selector) + ');node.scrollIntoView({block:"nearest"});const b=node.getBoundingClientRect();return {x:b.x+60,y:b.y+b.height*' +
    (side === 'before' ? '.2' : '.8') + '}})()').then(async ({x, y}) => {
    const data = { items: [], files: files.map(name => join(dir, 'windows', 'Demo', name)), dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop'])
      await desk.webContents.debugger.sendCommand('Input.dispatchDragEvent', {type, x, y, data});
  });
  const drag = (from, onto, side) => js('(' + internal.toString() + ')(' + [from, onto, JSON.stringify(side)].join(',') + ')');
  function internal(from, onto, side) {
    const list = document.querySelectorAll('#rows tr');
    const dataTransfer = new DataTransfer();
    const send = (target, type, clientY) => target.dispatchEvent(new DragEvent(type, {
      bubbles: true, cancelable: true, dataTransfer, clientY,
    }));
    const origin = list[from];
    send(origin, 'dragstart', 0);
    const target = list[onto];
    const b = target.getBoundingClientRect(), y = b.top + b.height * (side === 'before' ? .2 : .8);
    send(target.cells[1], 'dragover', y);
    const mark = target.dataset.insert;
    send(target.cells[1], 'drop', y);
    send(origin, 'dragend', y);
    return mark;
  }
  desk.setContentSize(1366, 900);
  await until('document.querySelector("#saveStatus").textContent==="قائمة محلية"');
  await js('desk.onReport(s=>window.last=s);void 0');
  desk.webContents.debugger.attach();
  try {
    await media(['opening.mp4', 'silence.wav']);
    await until('document.querySelectorAll("#rows tr.ready").length===2');
    const [video, audio] = await rows();
    await media(['background.png'], '#rows tr:last-child', 'before');
    await until('document.querySelectorAll("#rows tr.ready").length===3');
    const [first, image, third] = await rows();
    assert.equal(first, video);
    assert.equal(third, audio);
    assert.equal(await drag(0, 1, 'after'), 'after');
    assert.deepEqual(await rows(), [image, video, audio]);
    assert.equal(await drag(2, 0, 'before'), 'before');
    assert.deepEqual(await rows(), [audio, image, video]);
    assert(await js('!document.querySelector("#rows [data-insert],#rows .moving")'));
    await click('#rows tr:first-child [data-act=down]');
    assert.deepEqual(await rows(), [image, audio, video]);
    const search = value => js('(()=>{const input=document.querySelector("#query");input.value=' +
      JSON.stringify(value) + ';input.dispatchEvent(new Event("input"))})()');
    await search('.');
    assert(await js('!document.querySelector("#rows tr[draggable=true], #rows [data-act=down]:enabled")'));
    await drag(2, 0, 'before');
    await search('');
    assert.deepEqual(await rows(), [image, audio, video]);
    // A drag payload from another application cannot impersonate a local playlist row.
    await js('(()=>{const dataTransfer=new DataTransfer();dataTransfer.setData("application/x-madar-row",' +
      JSON.stringify(video) + ');document.querySelector("#rows td").dispatchEvent(new DragEvent("drop",{bubbles:true,dataTransfer}))})()');
    assert.deepEqual(await rows(), [image, audio, video]);
    await click('#rows tr:first-child [data-act=cue]');
    await until('last?.cueState==="ready"');
    const token = await js('last.cueToken');
    assert.equal(await js('document.querySelector("#rows tr").draggable'), false);
    assert.equal(await drag(2, 0, 'before'), undefined);
    assert.deepEqual(await rows(), [image, audio, video]);
    assert.equal(await drag(2, 1, 'before'), 'before');
    await until('document.querySelector("#saveStatus").textContent==="محفوظ محليًا"');
    assert.deepEqual(await rows(), [image, video, audio]);
    assert.equal(await js('last.cueToken'), token);
    assert.equal(await js('last.currentId'), null);
    await click('#take');
    await until('last.currentId===' + JSON.stringify(image) + '&&last.cueId===' + JSON.stringify(video) + '&&last.cueState==="ready"');
    const automatic = await js('last.cueToken');
    await drag(2, 1, 'before');
    await click('#rows tr:last-child [data-act=up]');
    assert.deepEqual(await rows(), [image, video, audio]);
    assert.equal(await js('last.cueToken'), automatic);
    await click('#stop');
    await until('last.state==="idle"');
    await click('[data-view=plan]');
    await click('#addEvent');
    await click('#eventForm .primary');
    await click('#arm');
    await until('document.querySelector("#armed").textContent.includes("●")');
    await click('[data-view=list]');
    assert(await js('!document.querySelector("#rows tr[draggable=true], #rows [data-act=up]:enabled")'));
    await drag(0, 2, 'after');
    await media(['background.png'], '#rows tr:last-child');
    await click('[data-view=plan]');
    await click('#arm');
    await until('document.querySelector("#armed").textContent===""');
    await click('[data-view=list]');
    assert.deepEqual(await rows(), [image, video, audio]);
    await click('#language');
    await until('document.documentElement.lang==="en"');
    assert.match(await js('document.querySelector("#rows tr td").title'), /Drag/);
    await media(['studio.madar.json']);
    await until('document.querySelector("#localReview")?.hidden===false');
    await click('#close');
    assert.deepEqual(await rows(), [image, video, audio]);
    const saved = await js('desk.load()');
    assert.equal(saved.lists.length, 1);
    assert.deepEqual(saved.lists[0].rows.map(r=>r.id), [image, video, audio]);
    assert(saved.lists[0].rows.every(r=>r.src.startsWith('madar-playout://app/media/')));
    assert.equal((await js('desk.schedule()')).armed, false);
    assert.equal(await js('desk.transport({action:"status"}).then(s=>s.state)'), 'off');
  } finally {
    desk.webContents.debugger.detach();
  }
}

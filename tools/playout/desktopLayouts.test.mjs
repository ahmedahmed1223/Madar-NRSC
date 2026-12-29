// node tools/playout/desktopHarness.test.mjs tools/playout/desktopLayouts.test.mjs
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

export default async function ({desktop,engine,dir}) {
  const js=code=>desktop.desk.webContents.executeJavaScript(code,true);
  const click=sel=>js('document.querySelector('+JSON.stringify(sel)+').click()');
  const until=async condition=>{
    const start=Date.now();
    while(!await js(condition)){
      if(Date.now()-start>7000)throw Error(condition+' '+await js('document.body.innerText.slice(-350)'));
      await wait(80);
    }
  };
  async function monitors(dir,side) {
    const actual=await js(`(() => {
      const root=document.documentElement;
      const pgm=document.getElementById('pgm').getBoundingClientRect();
      const pvw=document.getElementById('pvw').getBoundingClientRect();
      return [root.dir,root.dataset.pgm,pgm.width>0 && pvw.width>0,
        pgm.right<=pvw.left?'left':pvw.right<=pgm.left?'right':'overlap'];
    })()`);
    assert.deepEqual(actual,[dir,side,true,side]);
  }
  const choices=()=>js('Array.from(document.querySelector("#pgmSide").options, o=>[o.value,o.textContent])');
  async function screen(width,height,id) {
    const win=desktop.desk;
    win.setContentSize(width,height);
    await wait(150);
    await win.webContents.capturePage();
    await wait(120);
    await writeFile(join(dir,id+'.png'),(await win.webContents.capturePage()).toPNG());
    const over=await js('Array.from(document.querySelectorAll("header,.toolbar,footer,.monitors,.controls, .toolbar button,header button, .controls button")).filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+2).map(el=>[el.id||el.tagName,el.clientWidth,el.scrollWidth])');
    assert.deepEqual(over,[],id+' '+JSON.stringify(over));
  }
  await until('document.querySelector("#saveStatus").textContent==="قائمة محلية"');
  assert.equal(await js('desk.language("de")'),false);
  const themeFile=join(dir,'profile','operator-theme.txt');
  assert.equal(await js('desk.theme("custom")'),false);
  assert.equal(await js('document.documentElement.dataset.theme'),'night');
  assert.equal(await js('desk.layouts({custom:[],preferred:"unknown"})'),false);
  await screen(1024,700,'ar');
  await monitors('rtl','left');
  await click('#theme');
  assert.equal(await js('desk.theme()'),'day');
  assert.equal(await readFile(themeFile,'utf8'),'day');
  await click('#layouts');
  assert.deepEqual(await choices(),[['left','المعاينة يمينًا · على الهواء يسارًا'],['right','المعاينة يسارًا · على الهواء يمينًا']]);
  await js('document.querySelector("#modal").close()');
  await click('#open');
  await until('!!document.querySelector("#rows .ready")');
  await click('[data-act=edit]');
  await js('document.querySelector("#rowName").value="تثبيت"');
  await click('#editor .primary');
  await click('[data-act=cue]');
  await until('!document.querySelector("#take").disabled');
  await click('#language');
  await until('document.documentElement.lang==="en"&&!document.querySelector("#language").disabled');
  assert.equal(await js('document.documentElement.dir'),'ltr');
  assert(await js('document.querySelector("#rows").textContent.includes("تثبيت")'));
  assert(await js('!document.querySelector("#take").disabled'));
  await screen(1024,700,'en');
  await monitors('ltr','left');
  await click('#layouts');
  assert.deepEqual(await choices(),[['left','On Air left · Preview right'],['right','Preview left · On Air right']]);
  await js('document.querySelector("#layoutName").value="Studio A";document.querySelector("#pgmSide").value="right";document.querySelector("#rowSize").value="compact";document.querySelector("#homeView").value="mix";document.querySelector("#screenHeight").value=46;document.querySelector("#makeDefault").checked=true;document.querySelector("#layoutForm").dispatchEvent(new Event("input"))');
  await screen(1366,768,'preset');
  await click('#useLayout');
  await until('!document.querySelector("#modal").open && document.documentElement.dataset.density==="compact"');
  await screen(1024,700,'mix');
  await monitors('ltr','right');
  assert.equal(await js('desk.layouts().then(s=>s.preferred)'),'Studio A');
  await click('#take');
  await until('document.querySelector("#current").textContent==="تثبيت"');
  await click('#language');
  await until('document.documentElement.lang==="ar"');
  await monitors('rtl','right');
  assert.equal(await js('document.querySelector("#current").textContent'),'تثبيت');
  assert.equal(desktop.engine,engine);
  await click('#stop');
  await click('#language');
  await until('document.documentElement.lang==="en"');
  await until('desk.load().then(s=>s.lists[0].rows.length===1)');
  // Discard the renderer cache so restoration must use the saved desktop preference.
  await js('localStorage.removeItem("madar.playout.theme")');
  desktop.desk.destroy();
  await wait(200);
  desktop.restore();
  await wait(450);
  await until('document.documentElement.lang==="en" && !document.querySelector("#mix").hidden');
  assert.equal(await js('desk.initialTheme'),'day');
  assert.equal(await js('document.documentElement.dataset.theme'),'day');
  await click('#theme');
  assert.equal(await js('desk.theme()'),'night');
  assert.equal(await readFile(themeFile,'utf8'),'night');
  await monitors('ltr','right');
  await click('#layouts');
  await click('#factory');
  await js('document.querySelector("#makeDefault").checked=true');
  await click('#useLayout');
  await until('!document.querySelector("#modal").open && document.documentElement.dataset.pgm==="left"');
  await monitors('ltr','left');
  assert.equal(await js('desk.layouts().then(s=>s.preferred)'),'factory');
  assert.equal(await js('desk.layouts().then(s=>s.custom.length)'),1);
  await click('#layouts');
  await js('document.querySelector("#preset").value="Studio A";document.querySelector("#preset").dispatchEvent(new Event("change"))');
  assert.equal(await js('document.querySelector("#pgmSide").value'),'right');
  await click('#eraseLayout');
  await until('!document.querySelector("#modal").open');
  assert.equal(await js('desk.layouts().then(s=>s.custom.length)'),0);
  await click('[data-view=plan]');
  await screen(1366,768,'schedule');
  // Only a synthetic sender report. No transport action or hardware.
  desktop.desk.webContents.send('transport-state',{mode:'ndiTest',state:'sending',frames:5});
  await until('document.querySelector("#wire").textContent.includes("Check return")');
  assert.equal(await js('desk.transport({action:"status"}).then(s=>s.state)'),'off');
  await screen(1024,700,'pre-roll');
  desktop.desk.webContents.send('transport-state',{mode:'ndiTest',state:'sending',frames:160});
  await until('document.querySelector("#wire").textContent.includes("160")');
  assert(await js('document.querySelector("#routes").title.includes("receiver")'));
  // Another process has just restored a different profile from backup.
  const profile=join(dir,'profile','operator-layouts.json');
  const restored=JSON.stringify({preferred:'Restored',custom:[
    {name:'Restored',density:'compact',height:41,home:'mix',position:'left'},
  ]});
  await writeFile(profile,restored);
  assert.equal(await js('desk.layouts({preferred:"factory",custom:[]})'),false);
  assert.equal(await readFile(profile,'utf8'),restored);
}

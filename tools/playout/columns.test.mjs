// Local renderer only. No output window, transport, or filesystem profile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { freshState } from './model.mjs';
import { validateLayouts } from './layouts.mjs';

async function openDesk(t,seconds=10) {
  const browser=await chromium.launch({headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:900,height:580},hasTouch:true,offline:true});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(3500);
  await page.route('**/*',async route=>{
    const path=new URL(route.request().url()).pathname.slice(1);
    if (!/^[\w-]+\.(css|html|mjs)$/.test(path)) return route.abort();
    await route.fulfill({body:await readFile(new URL(path,import.meta.url)),contentType:
      path.endsWith('.mjs')?'text/javascript':path.endsWith('.css')?'text/css':'text/html'});
  });
  const state=freshState();
  state.lists[0].rows=['red','yellow','green'].map(id=>({
    id,title:id,kind:'image',src:'/synthetic.png',inSec:0,outSec:seconds,duration:seconds,end:'next',group:'Test',
  }));
  await page.addInitScript(data=>{
    window.sent=[];
    window.desk={
      training:()=>{window.initialTheme=document.documentElement.dataset.theme;return false;},
      language:lang=>lang || 'ar',load:()=>data,
      layouts:async next=>{
        if (!next) return JSON.parse(sessionStorage.layouts || '{"preferred":"factory","custom":[]}');
        sessionStorage.layouts=JSON.stringify(next);
        return true;
      },
      onReport(){},onTransport(){},onOutput(){},onSchedule(){},onCache(){},
      command:async cmd=>{window.sent.push(cmd);return true;},
    };
  },state);
  await page.goto('https://madar.test/index.html');
  const ready=()=>page.waitForSelector('html[data-ready="true"]');
  await ready();
  return {page,ready,errors};
}

test('a wide monospace fallback fits full precision in the minimum time columns at every row density', async t=>{
  const {page,errors}=await openDesk(t,7215);
  const checks=await page.evaluate(()=>{
    const result=[];
    const times=document.querySelectorAll('#grid tr:first-child td.digits.hours');
    for (const cell of times) {
      cell.style.fontFamily='"Courier New", monospace';
      document.querySelector('#grid th[data-field="'+cell.dataset.field+'"]').style.width='71px';
    }
    for (const density of ['studio','compact','normal','large']) {
      document.documentElement.dataset.density=density;
      for (const cell of times)
        result.push([density,cell.textContent,cell.clientWidth,cell.scrollWidth]);
    }
    return result;
  });
  assert.equal(checks.length,8);
  for (const [density,text,width,scroll] of checks) {
    assert.equal(text,'02:00:15.0');
    assert.ok(width<=72 && scroll<=width+1,`${density} ${scroll}px in ${width}px`);
  }
  await page.addStyleTag({content:'#clock {font-family:"Courier New",monospace}'});
  for (const width of [900,1366,1920]) {
    await page.setViewportSize({width,height:768});
    const fits=await page.locator('#deviceClock').evaluate(el=>el.scrollWidth<=el.clientWidth+1);
    assert.ok(fits,'device time overflow at '+width);
  }
  assert.deepEqual(errors,[]);
});

test('day theme restores before startup, survives language switches and works without storage',async t=>{
  const {page,ready,errors}=await openDesk(t);
  const button=page.locator('#theme');
  const initial=()=>page.evaluate(()=>window.initialTheme);
  const theme=()=>page.locator('html').getAttribute('data-theme');
  assert.equal(await initial(),'night');
  assert.equal(await button.getAttribute('aria-pressed'),'false');
  assert.equal(await button.getAttribute('title'),'التبديل إلى المظهر النهاري');
  assert(await button.locator('#themeSun').isVisible());
  assert.equal(await button.locator('#themeMoon').isVisible(),false);
  await button.tap();
  assert.equal(await theme(),'day');
  assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).colorScheme),'light');
  assert.equal(await button.locator('#themeMoon').evaluate(el=>el.getBoundingClientRect().width),17);
  assert.equal(await button.getAttribute('aria-pressed'),'true');
  assert.equal(await page.evaluate(()=>localStorage.getItem('madar.playout.theme')),'day');
  await page.reload();
  await ready();
  assert.equal(await initial(),'day');
  await page.locator('#language').click();
  await page.waitForSelector('html[dir=ltr]');
  assert.equal(await theme(),'day');
  assert.equal(await button.getAttribute('aria-label'),'Day mode');
  assert.equal(await button.getAttribute('title'),'Switch to night mode');
  assert.equal(await button.locator('svg:visible').count(),1);
  await button.press('Enter');
  assert.equal(await theme(),'night');
  assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).colorScheme),'dark');
  assert.equal(await page.evaluate(()=>localStorage.getItem('madar.playout.theme')),'night');
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  await page.addInitScript(()=>Object.defineProperty(window,'localStorage',{
    get(){throw new DOMException('Blocked','SecurityError');}
  }));
  await page.reload();
  await ready();
  assert.equal(await initial(),'night');
  await button.click();
  assert.equal(await theme(),'day');
  await page.locator('#language').click();
  await page.waitForSelector('html[dir=ltr]');
  assert.equal(await theme(),'day');
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  assert.deepEqual(errors,[]);
});

test('playlist columns resize, reorder, filter, persist and reset in RTL and LTR',async t=>{
  const {page,ready,errors}=await openDesk(t);
  const q=s=>page.locator(s),click=s=>q(s).click();
  const field=k=>'th[data-field="'+k+'"]';
  const grip=k=>q(field(k)+' .columnGrip');
  const width=key=>q(field(key)).evaluate(el=>el.style.width);
  const times=()=>q('html').getAttribute('data-times');
  const density=()=>q('html').getAttribute('data-density');
  const height=selector=>q(selector).evaluate(el=>el.offsetHeight);
  const ids=()=>q('#rows tr').evaluateAll(rows=>rows.map(r=>r.dataset.id));
  const fits=async()=>{
    assert(await q('#modal').evaluate(m=>m.scrollWidth<=m.clientWidth && m.scrollHeight<=m.clientHeight+1));
  };
  const toolbarFits=async()=>{
    assert(await q('.toolbar').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert(await q('footer').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    for (const id of ['columns','itemFilter','query']) assert(await q('#'+id).isVisible());
  };
  const drag=async(dx)=>{
    const b=await grip('status').boundingBox();
    await page.mouse.move(b.x+5,b.y+10);
    await page.mouse.down();
    await page.mouse.move(b.x+5+dx,b.y+10,{steps:5});
    await page.mouse.up();
  };
  assert.equal(await times(),'auto');
  await toolbarFits();
  assert.equal(await density(),'studio');
  assert.equal(await q('#rowPixels').innerText(),'24 بكسل');
  assert.equal(await height('#rows tr:first-child'),24);
  const monitorHeight=await height('#pgm');
  assert(await q('#smallerRows').isDisabled());
  for (const [size,px] of [['compact',30],['normal',40],['large',48]]) {
    await click('#largerRows');
    assert.equal(await density(),size);
    assert.equal(await height('#rows tr:first-child'),px);
    assert.equal(await height('#pgm'),monitorHeight);
  }
  assert(await q('#largerRows').isDisabled());
  await q('#smallerRows').tap();
  assert.equal(await density(),'normal');
  assert.equal(await q('#rowPixels').innerText(),'40 بكسل');
  assert.equal(await page.evaluate(()=>sessionStorage.layouts),undefined);
  assert.equal(await q('#rows tr:first-child td[data-field=title] .inline span').first().innerText(),'red');
  assert.deepEqual(await ids(),['red','yellow','green']);
  const initial=await q(field('status')).evaluate(el=>el.offsetWidth);
  await drag(-40);
  assert.equal(await width('status'),initial+40+'px');
  await grip('status').click({modifiers:['Control']});
  assert.equal(await width('status'),'');
  await grip('status').press('ArrowLeft');
  assert.equal(await width('status'),initial+8+'px');
  await grip('status').press('Home');
  assert.equal(await width('status'),'');
  await q('#columns').tap();
  await fits();
  const row=key=>'.columnRow[data-key="'+key+'"]';
  const checkbox=key=>q(row(key)+' input[type=checkbox]');
  for (const key of ['title','actions']) assert(await checkbox(key).isDisabled());
  await checkbox('index').uncheck();
  await checkbox('out').uncheck();
  await q(row('status')+' input[type=number]').fill('160');
  await q(row('status')+' [data-step="-1"]').tap();
  await click('#storeColumns');
  await fits();
  assert.equal(await q('#rowSize').inputValue(),'normal');
  assert.equal(await q('#rowSize option:checked').innerText(),'عادي · 40 بكسل');
  assert.deepEqual(await q('#timeColumns option').allTextContents(),['تلقائي','عمودان','عمود موحّد','مخفية']);
  assert.equal(await q('#timeColumns').inputValue(),'auto');
  await q('#timeColumns').selectOption('split');
  await q('#layoutName').fill('Studio');
  await q('#makeDefault').check();
  await click('#useLayout');
  await page.waitForSelector('#modal',{state:'hidden'});
  const saved=validateLayouts(await page.evaluate(()=>JSON.parse(sessionStorage.layouts)));
  assert.equal(saved.preferred,'Studio');
  assert.equal(saved.custom[0].density,'normal');
  assert.equal(saved.custom[0].times,'split');
  assert.equal(saved.custom[0].columns.widths.status,160);
  assert.equal(await times(),'split');
  await page.reload();
  await ready();
  assert.equal(await density(),'normal');
  assert.equal(await times(),'split');
  assert.equal(await width('status'),'160px');
  await q('#query').fill('green');
  assert.deepEqual(await ids(),['green']);
  assert.equal(await q('#rows td[data-field=title] .inline span').first().innerText(),'green');
  assert.deepEqual(await q('#grid tr').evaluateAll(rows=>rows.map(r=>
    [...r.cells].filter(c=>!c.hidden).map(c=>c.dataset.field))),
    Array(2).fill(['status','title','in','duration','end','times','actions']));
  await q('#query').fill('');
  await click('#language');
  await page.waitForSelector('html[dir=ltr]');
  await toolbarFits();
  assert.equal(await q('#rowPixels').innerText(),'40 px');
  await drag(26);
  assert.equal(await width('status'),'186px');
  await click('#smallerRows');
  assert.equal(await density(),'compact');
  assert.equal(await width('status'),'186px');
  await click('#layouts');
  assert.equal(await q('#rowSize').inputValue(),'compact');
  await click('#close');
  assert.equal(await page.evaluate(()=>JSON.parse(sessionStorage.layouts).custom[0].density),'normal');
  await grip('status').dblclick();
  assert.equal(await width('status'),'');
  await click('#columns');
  await fits();
  await q(row('title')+' input[type=number]').fill('10');
  await click('#storeColumns');
  assert(await q('#columnForm').isVisible());
  await q(row('title')+' input[type=number]').fill('');
  await checkbox('times').uncheck();
  await click('#useColumns');
  assert.equal(await times(),'hidden');
  assert.equal(await q(field('times')).isVisible(),false);
  await click('#columns');
  await click('#resetColumns');
  await click('#useColumns');
  assert.equal(await times(),'auto');
  assert.equal(await q('#grid th:visible').count(),9);
  await click('#layouts');
  await fits();
  assert.deepEqual(await q('#timeColumns option').allTextContents(),['Auto','Two columns','One column','Hidden']);
  await click('#factory');
  assert.equal(await q('#rowSize').inputValue(),'studio');
  assert.equal(await q('#rowSize option:checked').innerText(),'Studio · 24 px');
  await click('#useLayout');
  await page.waitForSelector('#modal',{state:'hidden'});
  assert.equal(await times(),'auto');
  assert.equal(await density(),'studio');
  assert.equal(await q('#rowPixels').innerText(),'24 px');
  await page.setViewportSize({width:1680,height:960});
  await click('#largerRows');
  await click('#largerRows');
  await page.waitForFunction(()=>document.querySelector('th[data-field=times]').offsetWidth>=180);
  const before=await q(field('status')).evaluate(el=>el.offsetWidth);
  await drag(32);
  assert.equal(await q(field('status')).evaluate(el=>el.offsetWidth),before+32);
  assert.deepEqual(await ids(),['red','yellow','green']);
  assert.deepEqual(await page.evaluate(()=>window.sent),[]);
  assert.deepEqual(errors,[]);
});

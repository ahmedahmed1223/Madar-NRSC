// Runs offline using generated solids, no device inputs or output transport.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';

test('preview and projection on the isolated mixer surface',async t=>{
  const browser=await chromium.launch({headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1050,height:360}});
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.route('**/*',async route=>{
    const name=new URL(route.request().url()).pathname;
    if (name==='/')return route.fulfill({contentType:'text/html',body:`<!doctype html>
      <html lang="ar" dir="rtl"><meta charset=utf-8><link rel="stylesheet" href="/desk.css">
      <link rel="stylesheet" href="/mixScene.css">
      <body style="display:block;min-height:0">
      <section id="mix"><section id="host" style="grid-column:1 / -1"></section></section></html>`});
    if(!['/mixScene.mjs','/mixScenePanel.mjs','/mixScene.css','/desk.css','/icons.mjs'].includes(name))return route.abort();
    const body=await readFile(new URL('.'+name,import.meta.url));
    return route.fulfill({contentType:name.endsWith('.css')?'text/css':'text/javascript',body});
  });
  await page.goto('https://mixer.test/');
  const result=await page.evaluate(async()=>{
    const {createSceneRenderer,makeScene}=await import('./mixScene.mjs');
    window.source=(color)=>{
      const c=document.createElement('canvas');
      c.width=160;c.height=90;
      const ctx=c.getContext('2d');
      ctx.fillStyle=color;ctx.fillRect(0,0,c.width,c.height);
      return c;
    };
    const inputs={program:source('#ff0000'),camera:source('#00ff00')};
    const ctx=source('black').getContext('2d',{willReadFrequently:true});
    const pix=(x,y)=>[...ctx.getImageData(x,y,1,1).data].slice(0,3);
    const values=[];
    for(const gpu of [false,true]){
      const renderer=createSceneRenderer({gpu});
      const s=makeScene('duo',['program','camera']);
      s.layers[1].ry=45;
      s.layers[0].mask='ellipse';
      s.layers[1].border=12;
      const ok=renderer.draw(ctx,s,id=>inputs[id]);
      const halves=[pix(39,45),pix(121,45),pix(7,12)];
      const full=makeScene('single',['camera']);
      full.layers[0].in={...full.layers[0],x:0};
      renderer.draw(ctx,full,id=>inputs[id],0);
      const entering=[pix(50,45),pix(110,45)];
      renderer.draw(ctx,full,id=>inputs[id],400);
      const settled=pix(110,45);
      const available=renderer.draw(ctx,full,()=>null);
      values.push({ok,halves,entering,settled,available});
      renderer.dispose();
    }
    return values;
  });
  for(const frame of result){
    assert.equal(frame.ok,true);
    assert.deepEqual(frame.halves,[[255,0,0],[0,255,0],[13,23,37]]);
    assert.deepEqual(frame.entering,[[0,255,0],[13,23,37]]);
    assert.deepEqual(frame.settled,[0,255,0]);
    assert.equal(frame.available,false);
  }
  await page.evaluate(async()=>{
    const {mountScenePanel}=await import('./mixScenePanel.mjs');
    window.snapshots=[];
    window.panel=mountScenePanel(document.querySelector('#host'),{onChange:s=>snapshots.push(s)});
    panel.setSources([{id:'program',label:'قائمة البث',thumbnail:source('#175574')},{id:'live-camera',label:'كاميرا ١',thumbnail:source('#938249')}]);
  });
  assert.equal(await page.evaluate(()=>snapshots.length),0);
  await page.selectOption('[data-dve="layout"]','duo');
  assert.deepEqual(await page.evaluate(()=>snapshots.at(-1).layers.map(l=>l.source)),['program','live-camera']);
  await page.click('[data-phase=in]');
  await page.fill('[data-field=x]','180');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(()=>panel.getScene().layers[0].in.x),180);
  assert.equal(await page.evaluate(()=>snapshots[0].layers[0].in),undefined);
  await page.click('[data-phase=hold]');
  await page.fill('[data-dve=name]','Morning');
  await page.click('[data-dve=save]');
  await page.selectOption('[data-dve=layout]','single');
  await page.selectOption('[data-dve=bank]','Morning');
  assert.equal(await page.evaluate(()=>panel.getScene().layers[0].in.x),180);
  await page.evaluate(()=>{document.documentElement.lang='en';document.documentElement.dir='ltr';document.documentElement.dataset.theme='day';panel.refresh()});
  assert.equal(await page.getByRole('button',{name:'Save',exact:true}).count(),1);
  for(const width of [1920,1280,1024,900]){
    await page.setViewportSize({width,height:480});
    const size=await page.locator('#host').evaluate(el=>[el.offsetHeight,el.scrollWidth-el.clientWidth]);
    assert.equal(size[1],0);
    if(width>=1024)assert.ok(size[0]<=300,'Mixer height '+size[0]);
  }
  await page.evaluate(()=>panel.dispose());
  assert.deepEqual(errors,[]);
});

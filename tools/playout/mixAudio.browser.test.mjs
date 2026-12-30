import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';

// Synthetic source signals, never acquire a real mic, speaker or external feed.
async function fixture(t) {
  const local=new Map([['/', ['text/html','<!doctype html><html lang="ar" dir="rtl"><link rel="stylesheet" href="desk.css"><link rel="stylesheet" href="mixAudio.css"><body style="display:block;min-width:0;padding:8px"><section id="mix"><section id="panel"></section></section></body></html>']]]);
  for(const f of ['mixAudio.mjs','mixAudioPanel.mjs','desk.css','mixAudio.css']) {
    local.set('/'+f,[f.endsWith('css')?'text/css':'text/javascript',await readFile(new URL(f,import.meta.url))]);
  }
  for(const w of [400,600]) local.set('/assets/ibm-'+w+'.woff2',['font/woff2',await readFile(new URL('../../node_modules/@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-arabic-'+w+'-normal.woff2',import.meta.url))]);
  const server=createServer((req,res)=>{
    const item=local.get(req.url);
    if(!item){res.writeHead(404);res.end();return;}
    res.writeHead(200,{'Content-Type':item[0],'Content-Security-Policy':"default-src 'self'; style-src 'self' 'unsafe-inline'"});res.end(item[1]);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const browser=await chromium.launch({headless:true,args:['--mute-audio','--autoplay-policy=no-user-gesture-required']});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1024,height:580}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  t.after(()=>assert.deepEqual(errors,[]));
  await page.goto('http://127.0.0.1:'+server.address().port);
  return page;
}
const closeTo=(actual,expected,tolerance=.002)=>{
  assert.equal(actual.length,expected.length);
  actual.forEach((v,i)=>assert.ok(Math.abs(v-expected[i])<tolerance,JSON.stringify({actual,expected})));
};

test('the decoded PGM, headphones, guest minus and AUX have isolated submixes',async t=>{
  const page=await fixture(t);
  const results=await page.evaluate(async()=>{
    const {createAudioDesk}=await import('./mixAudio.mjs');
    async function run({mute=false,pfl=false,monitor=false,mode='afv',scene=1,remove=false,dsp=false,fade=0}) {
      const context=new OfflineAudioContext(8,6144,48000);
      context.destination.channelInterpretation='discrete';
      const signal=value=>{
        const source=context.createConstantSource();
        source.offset.value=value;source.start();return source;
      };
      const master=context.createGain();master.gain.value=mute?0:1;
      const desk=createAudioDesk(context,{main:signal(.1),bed:signal(.05),master});
      const command=(op,args)=>desk.command({type:'audioDesk',op,...args});
      const guest='live-1', node=signal(.2);
      desk.attach(guest,node,'Guest 1');
      desk.attach(guest,node,'Guest 1');
      const merge=context.createChannelMerger(8);
      function tap(source,offset) {
        const split=context.createChannelSplitter(2);
        source.connect(split);
        split.connect(merge,0,offset);split.connect(merge,1,offset+1);
      }
      tap(master,2);tap(desk.returnBus(guest),4);tap(desk.returnBus('aux'),6);
      merge.connect(context.destination);
      await command('channel',{id:guest,key:'mode',value:mode});
      await command('channel',{id:guest,key:'aux',value:true});
      if(pfl) await command('pfl',{id:guest});
      if(monitor) await command('master',{key:'monitorMute',value:true});
      if(dsp) await command('master',{key:'preset',value:'news'});
      desk.scene({main:1,[guest]:scene},fade);
      if(remove) desk.detach(guest);
      const out=await context.startRendering();
      const frames=sample=>[0,2,4,6].map(i=>out.getChannelData(i)[sample]);
      const result={mix:frames(5900),early:frames(1998),state:desk.report()};
      desk.dispose();
      return result;
    }
    return {
      active:await run({}),pfl:await run({pfl:true,scene:0}),monitor:await run({monitor:true}),
      mute:await run({mute:true}),fixed:await run({scene:0,mode:'on'}),
      remove:await run({remove:true,pfl:true}),fade:await run({fade:100}),dsp:await run({dsp:true}),
    };
  });
  closeTo(results.active.mix,[.35,.35,.15,.2]);
  closeTo(results.pfl.mix,[.2,.15,.15,0]);
  closeTo(results.monitor.mix,[0,.35,.15,.2]);
  closeTo(results.mute.mix,[0,0,.15,.2]);
  closeTo(results.fixed.mix,[.35,.35,.15,.2]);
  closeTo(results.remove.mix,[.15,.15,0,0]);
  closeTo(results.fade.early,[.233,.233,.15,.083]);
  assert.ok(results.dsp.state.dsp,results.dsp.state.alert);
  assert.ok(results.dsp.mix[1]>.1&&results.dsp.mix[1]<.35);
  assert.equal(results.dsp.state.latencyMs,0);
  assert.equal(results.remove.state.pfl,'');
});

test('operator controls work in Arabic and English, with no implicit commands or live capture',async t=>{
  const page=await fixture(t);
  await page.evaluate(async()=>{
    const {createAudioDesk}=await import('./mixAudio.mjs');
    const {createAudioPanel}=await import('./mixAudioPanel.mjs');
    const engine=new OfflineAudioContext(2,512,48000);
    const desk=createAudioDesk(engine,{main:engine.createGain(),bed:engine.createGain(),master:engine.createGain()});
    desk.attach('live-sample',engine.createGain(),'غزّة / Gaza');
    const mix=document.querySelector('#mix');mix.style.display='block';
    const root=document.getElementById('panel');root.style.height='260px';
    window.sent=[];
    const panel=createAudioPanel({root,send:async cmd=>{
      sent.push(cmd);
      const ok=await desk.command(cmd);
      panel.update(desk.report());
      return ok;
    }});
    window.refreshDesk=()=>panel.update(desk.report());
    refreshDesk();
  });
  assert.equal(await page.locator('#panel img').count(),0);
  assert.deepEqual(await page.evaluate(()=>sent),[]);
  await page.locator('.ma-pfl').last().click();
  assert.equal((await page.evaluate(()=>sent.at(-1))).id,'live-sample');
  await page.locator('.ma-cut').last().click();
  assert.equal((await page.evaluate(()=>sent.at(-1))).key,'mute');
  await page.locator('.ma-row input[type=range]').first().press('ArrowLeft');
  await page.waitForFunction(()=>sent.at(-1)?.key==='db');
  assert.equal((await page.evaluate(()=>sent.at(-1))).value,-.5);
  for (const [lang,theme,width] of [['ar','night',900],['en','day',1280]]) {
    await page.setViewportSize({width,height:600});
    await page.evaluate(({lang,theme})=>{
      Object.assign(document.documentElement,{lang,dir:lang==='en'?'ltr':'rtl'});
      document.documentElement.dataset.theme=theme;refreshDesk();
    },{lang,theme});
    for(let i=0;i<4;i++) {
      await page.locator('.ma-view').nth(i).click();
      const overflow=await page.locator('#panel').evaluate(el=>[el,...el.querySelectorAll('.ma-body,.ma-head')].some(n=>n.scrollWidth>n.clientWidth+1));
      if(overflow) console.log(await page.locator('#panel').evaluate(el=>[el,...el.querySelectorAll('.ma-body,.ma-head,.ma-control')].map(n=>[n.className,n.scrollWidth,n.clientWidth])));
      assert.equal(overflow,false,lang+' '+i);
      if(process.env.MIX_AUDIO_CAPTURE && !i)
        await page.locator('#panel').screenshot({path:'mixAudio-'+lang+'.png'});
    }
  }
  assert.equal(await page.evaluate(()=>sent.some(c=>c.op==='mic')),false);
});

test('the engine reports the active sink clock independently of channel delay and DSP',async t=>{
  const page=await fixture(t);
  const result=await page.evaluate(async()=>{
    const {createAudioDesk}=await import('./mixAudio.mjs');
    const context=new AudioContext({sampleRate:48000});
    const desk=createAudioDesk(context,{main:context.createGain(),bed:context.createGain(),master:context.createGain()});
    try {
      let seconds=.013;
      Object.defineProperty(context,'outputLatency',{get:()=>seconds});
      await context.resume();
      for(let i=0;i<40 && !context.currentTime;i++) await new Promise(r=>setTimeout(r,10));
      const first=desk.report().outputLatencyMs;
      await desk.command({type:'audioDesk',op:'channel',id:'main',key:'delay',value:110});
      seconds=.029;
      const second=desk.report();
      await context.suspend();
      return [first,second.outputLatencyMs,second.latencyMs,desk.report().outputLatencyMs==null];
    } finally { desk.dispose();await context.close(); }
  });
  assert.deepEqual(result,[13,29,0,true]);
});

test('repeat guest join/leave and delayed mic consent cannot leak an input after STOP',async t=>{
  const page=await fixture(t);
  const result=await page.evaluate(async()=>{
    const {createAudioDesk}=await import('./mixAudio.mjs');
    const context=new AudioContext({sampleRate:48000});
    const desk=createAudioDesk(context,{main:context.createGain(),bed:context.createGain(),master:context.createGain()});
    const send=(op,opts)=>desk.command({type:'audioDesk',op,...opts});
    const main=context.createGain();
    for(let i=0;i<120;i++) {
      desk.attach('live-test',main);
      await send('channel',{id:'live-test',key:'mode',value:'on'});
      await send('channel',{id:'live-test',key:'aux',value:true});
      await send('channel',{id:'live-test',key:'hp',value:95});
      await send('channel',{id:'live-test',key:'delay',value:41});
      desk.returnBus('live-test');
      desk.returnBus('aux');
      await send('pfl',{id:'live-test'});
      desk.detach('live-test');
    }
    let resolve, requests=0;
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:opts=>{
      if(opts.video!==false) throw new Error('Video not permitted');
      requests++;
      return new Promise(done=>{resolve=done;});
    }});
    const stream1=context.createMediaStreamDestination().stream;
    const first=send('mic',{enabled:true});
    await send('mic',{enabled:true});
    desk.stop();
    resolve(stream1);await first;
    const stopped=desk.report();
    const stream2=context.createMediaStreamDestination().stream;
    const second=send('mic',{enabled:true});
    resolve(stream2);await second;
    const state=desk.report();
    desk.stop();
    const ended=stream=>stream.getTracks().every(track=>track.readyState==='ended');
    const checked={requests,canceled:ended(stream1),ended:ended(stream2),mic:state.channels.find(c=>c.id==='mic'),
      after:stopped.channels.map(c=>c.id),pfl:stopped.pfl,remaining:desk.report().channels.length};
    desk.dispose();await context.close();
    return checked;
  });
  assert.equal(result.requests,2);
  assert.equal(result.canceled,true);
  assert.equal(result.ended,true);
  assert.equal(result.mic.mode,'off');
  assert.equal(result.mic.active,false);
  assert.deepEqual(result.after,['main','bed']);
  assert.equal(result.pfl,'');
  assert.equal(result.remaining,2);
});

test('desktop preset survives panel recreation without ever restoring routes or enabling a mic',async t=>{
  const page=await fixture(t);
  const result=await page.evaluate(async()=>{
    const {createAudioDesk}=await import('./mixAudio.mjs');
    const {createAudioPanel}=await import('./mixAudioPanel.mjs');
    const context=new OfflineAudioContext(2,512,48000);
    const engine=createAudioDesk(context,{main:context.createGain(),bed:context.createGain(),master:context.createGain()});
    await engine.command({type:'audioDesk',op:'master',key:'preset',value:'news'});
    await engine.command({type:'audioDesk',op:'master',key:'monitorMute',value:true});
    const root=document.querySelector('#panel');
    const state=new Map(), sent=[];
    const store={getItem:key=>state.get(key),setItem:(key,value)=>state.set(key,value)};
    const open=()=>{
      const panel=createAudioPanel({root,store,send:cmd=>sent.push(cmd)});
      panel.update(engine.report());root.querySelectorAll('.ma-view')[3].click();
      return panel;
    };
    const panel=open();
    root.querySelector('.ma-sub button').click();
    const key='playout.audio.settings.v1',contents=JSON.parse(state.get(key));
    panel.dispose();
    store.setItem(key,JSON.stringify({...contents,monitorMute:true,mic:true}));
    open();
    const count=sent.length;
    root.querySelector('.ma-sub button:last-child').click();
    engine.dispose();
    return {count,contents,keys:sent.map(cmd=>cmd.op+':'+cmd.key)};
  });
  assert.equal(result.count,0);
  assert.deepEqual(result.contents,{preset:'news',autoLevel:false,target:-23,ceiling:-2});
  assert.deepEqual(result.keys,['master:preset','master:autoLevel','master:target','master:ceiling']);
});

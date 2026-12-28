// No player, device or real output. Provide snapshots from a simulated channel
// while exercising the actual controller, editable table and row-store contract.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const origin='http://127.0.0.1:8484';
const source=name=>readFile(new URL('../../scripts/graphics-lab/'+name,import.meta.url),'utf8');
const field={key:'name',label:'الضيف',required:true,minLength:1,maxLength:80};
const fields=[field,{...field,key:'role',label:'الصفة',required:false,minLength:0}];
const catalog={
  slots:[{id:'left',name:'اليسار',stateIds:['guest']},{id:'right',name:'اليمين',stateIds:['guest']}],
  states:['left','right'].map(slotId=>({id:'guest',slotId,name:'الضيف',fields,values:[]})),
};
const data={output:true,playlists:[{name:'برنامج',first:0,count:2}],designs:{
  simple:{name:'اسم المتصل',fields,stepCount:1}, scene:{name:'ضيفان',catalog,fields:[],stepCount:1},
},cues:['simple','scene'].map((file,i)=>({file,layer:i+3,storyId:'P0'+i,revision:1,frame:'/frame',
  values:[{key:'name',text:'الاسم الأصلي'}]}))};
const resources=new Map([
  ['/',await source('rehearsal.html')],
  ...await Promise.all(['rehearsal.mjs','operatorTable.mjs','operatorStates.mjs'].map(async name=>['/'+name,await source(name)])),
  ['/layout.mjs',''],['/preview.css',''],['/rehearsal.css',''],['/rundown.json',JSON.stringify(data)],
  ['/rehearsalChannel.mjs',`
    export function openChannel(cues,designs,restore,mark,after,prepare) {
      window.channel={mark,prepare};
      return {cancelReview(){window.cancelled=true;},preview(value){window.preview=value;}};
    }`],
  ['/frame',`<script>onmessage=event=>{
    const port=event.ports[0];
    port.onmessage=({data})=>port.postMessage({...data,ok:true});
  };</script>`],
]);
const browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM||undefined,
  args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND','--proxy-server=127.0.0.1:1']});
try {
  const page=await browser.newPage({serviceWorkers:'block'});
  page.setDefaultTimeout(4000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
    const {origin:target,pathname}=new URL(route.request().url());
    if (target!==origin || !resources.has(pathname) || route.request().method()!=='GET') {
      errors.push('Unexpected request '+pathname);
      return route.abort();
    }
    const contentType=pathname.endsWith('.mjs')?'text/javascript':pathname.endsWith('.css')?'text/css':
      pathname.endsWith('.json')?'application/json':'text/html';
    return route.fulfill({contentType,body:resources.get(pathname)});
  });
  await page.addInitScript(()=>{
    window.saved=[];
    window.madarLayout={
      async readRows(){return [{ok:true,tables:[{cue:0,selected:0,rows:[{id:'original',values:['سلمى','مراسلة']}]}]}];},
      async saveRows(list,record){window.saved.push(structuredClone({list,record}));return true;}
    };
  });
  await page.goto(origin);
  await page.waitForFunction(()=>window.channel);
  const prepare=page.locator('#row-prepare'),rows=page.locator('#fields tbody tr');
  const current=page.locator('#fields tr[aria-selected=true]');
  const selected=()=>current.locator('input').evaluateAll(nodes=>nodes.map(node=>node.value));
  const mark=(layers,waiting=false)=>page.evaluate(([layers,waiting])=>window.channel.mark(layers,waiting),[layers,waiting]);
  const shortcut=layer=>page.evaluate(layer=>window.channel.prepare(layer),layer);
  assert.ok(await prepare.isDisabled());
  const layer={index:0,layer:3,rowId:'original',revision:'first',values:{name:'سلمى',role:'مراسلة'}};
  await mark([layer],true);
  assert.ok(await prepare.isDisabled());
  assert.equal(await shortcut(layer),false,'waiting for a confirmed output');
  await mark([{...layer,values:{role:'مراسلة'}}]);
  assert.ok(await prepare.isDisabled(),'cannot stage unverified data missing a required field');
  await mark([layer]);
  assert.ok(await prepare.isEnabled());
  await page.locator('#play').click();
  await page.waitForFunction(()=>window.preview?.rowId==='original');
  await current.locator('input').first().fill('مسودة محلية');
  await prepare.click();
  assert.equal(await rows.count(),2);
  assert.deepEqual(await selected(),['سلمى','مراسلة'],'copy confirmed text, not a changed draft');
  assert.equal(await page.locator('#fields tr.is-active input').first().inputValue(),'مسودة محلية');
  assert.equal(await current.evaluate(row=>row.classList.contains('is-prepared')&&row.contains(document.activeElement)),true);
  assert.match(await page.locator('#row-count').innerText(),/1.*2/);
  assert.equal(await page.locator('#screen iframe').count(),0);
  assert.ok(await page.evaluate(()=>window.cancelled && !window.preview));
  const saved=await page.evaluate(()=>window.saved.at(-1));
  assert.equal(saved.record.selected,1);
  assert.notEqual(saved.record.rows[1].id,'original');
  await current.locator('input').first().fill('عمر');
  assert.deepEqual(await selected(),['عمر','مراسلة']);
  await page.locator('#play').click();
  await page.waitForFunction(()=>window.preview?.values.name==='عمر');
  assert.equal(await page.evaluate(()=>window.preview.rowId),saved.record.rows[1].id);
  assert.equal(await page.locator('#fields tr.is-active').count(),1,'preview never changes the active row');
  const next={...layer,revision:'second',rowId:saved.record.rows[1].id,values:{name:'عمر',role:'مراسل'}};
  await mark([next]);
  assert.ok(await page.locator('#row-remove').isDisabled());
  assert.equal(await shortcut(layer),false,'cannot use a stale layer revision');
  await page.locator('#queue [data-index="1"]').click();
  assert.ok(await prepare.isDisabled());
  assert.ok(await shortcut(next));
  assert.deepEqual(await selected(),['عمر','مراسل']);
  assert.equal(await rows.count(),3);
  const pair={index:1,layer:4,revision:'third',slots:{
    left:{stateId:'guest',rowId:'L',data:{name:'الضيف الأول'}},
    right:{stateId:'guest',rowId:'R',data:{name:'الضيف الثاني',role:'ضيف'}}
  }};
  await mark([next,pair]);
  assert.equal(await shortcut(pair),false,'multiple slots need an unambiguous target');
  assert.ok(await shortcut({...pair,slotId:'right'}));
  assert.deepEqual(await selected(),['الضيف الثاني','ضيف']);
  assert.equal(await page.locator('#slot-select').inputValue(),'right');
  assert.equal(await page.evaluate(()=>window.saved.at(-1).record.slotId),'right');
  await mark([{...pair,uncertain:true}]);
  assert.ok(await prepare.isDisabled());
  assert.equal(await shortcut({...pair,slotId:'right'}),false);
  await mark([]);
  assert.ok(await prepare.isDisabled());
  assert.equal(await page.locator('#fields tr.is-active').count(),0);
  await mark([pair]);
  await current.locator('input').first().evaluate(input=>{
    const clipboardData=new DataTransfer();
    clipboardData.setData('text/plain','اسم تجريبي\n'.repeat(98));
    input.dispatchEvent(new ClipboardEvent('paste',{clipboardData,cancelable:true,bubbles:true}));
  });
  assert.equal(await rows.count(),100);
  assert.ok(await prepare.isDisabled());
  assert.match(await prepare.getAttribute('title'),/100/);
  assert.equal(await shortcut({...pair,slotId:'right'}),false,'respect the existing per-table limit');
  await prepare.evaluate(button=>button.remove());
  await mark([next]);
  assert.ok(await shortcut(next),'legacy toolbar without a prepare button');
  assert.deepEqual(await selected(),['عمر','مراسل']);
  assert.equal(await page.locator('#screen iframe').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS confirmed layer copy, isolated edits, manual preview, persisted selection, stale and ambiguous slots, no output');
} finally { await browser.close(); }

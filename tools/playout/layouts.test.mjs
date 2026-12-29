import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { factory, initialLayouts, resolveLayout, validateLayouts } from './layouts.mjs';
import { setLanguage, t } from './language.mjs';

test('layouts default to factory and save only view properties',()=>{
  assert.deepEqual(resolveLayout(initialLayouts()),factory);
  assert.equal(factory.position,'left');
  const station = { name:'Desk A', ...factory, height:47, home:'mix', position:'right' };
  const record = { preferred:station.name, custom:[{...station,armed:true,output:'ndi',schedule:[{}]}] };
  const safe = validateLayouts(JSON.parse(JSON.stringify(record)));
  assert.deepEqual(resolveLayout(safe),station);
  assert.deepEqual(resolveLayout(safe,'factory'),factory);
  assert.deepEqual(resolveLayout(validateLayouts({...safe,preferred:'factory'}),station.name),station);
  assert.equal(validateLayouts({...record,preferred:'missing'}),null);
  assert.equal(validateLayouts({...record,custom:[station,{...station,name:'desk a'}]}),null);
  for (const x of [{name:'  '},{name:'<script>'},{name:'factory'},{density:'hidden'},{height:100},{position:'middle'},{home:'air'}])
    assert.equal(validateLayouts({preferred:'factory',custom:[{...station,...x}]}),null);
});

test('factory uses studio rows, while each legacy density retains its saved value',()=>{
  assert.equal(resolveLayout(initialLayouts()).density,'studio');
  for (const density of ['compact','normal','large','studio']) {
    const item={name:'A',height:39,position:'right',home:'list',density};
    assert.equal(resolveLayout(validateLayouts({preferred:'A',custom:[item]})).density,density);
  }
});

test('table times default to auto on legacy presets and persist independently per layout',()=>{
  const old={name:'Existing',height:47,home:'mix',position:'right',density:'compact'};
  const load=custom=>validateLayouts(JSON.parse(JSON.stringify({preferred:old.name,custom})));
  assert.equal(factory.times,'auto');
  assert.deepEqual(resolveLayout(load([old])),{...old,times:'auto',columns:factory.columns});
  const custom=[old,...['auto','split','compact','hidden'].map(times=>({...old,name:times,times,columns:factory.columns}))];
  const saved=load(custom);
  for (const item of custom.slice(1)) assert.deepEqual(resolveLayout(saved,item.name),item);
  for (const times of [null,'',false,'combined']) assert.equal(load([{...old,times}]),null);
});

test('columns persist only known fields, safe widths and an accessible set',()=>{
  const layout={...factory,name:'Studio'};
  const load=columns=>validateLayouts({preferred:layout.name,custom:[{...layout,columns}]});
  const order=['title','status','index','in','out','duration','end','times','actions'];
  const config={order,hidden:['index','out'],widths:{status:136,actions:220}};
  assert.deepEqual(resolveLayout(load(config)).columns,config);
  for(const invalid of [null,{}, {...config,order:[...order,'index']}, {...config,order:order.slice(1)},
    {...config,order:order.map(x=>x==='out'?'in':x)}, {...config,order:order.map(x=>x==='out'?'evil':x)},
    ...[['title'],['actions'],['times'],['in','in'],['unknown']].map(hidden=>({...config,hidden})),
    ...[{unknown:120},{actions:70},{status:2e9},{title:180.5},{title:'240'},null].map(widths=>({...config,widths}))])
    assert.equal(load(invalid),null);
});

test('Arabic and English operator messages and labels cover workspace and native actions',async()=>{
  assert.equal(setLanguage('invalid'),'ar');
  assert.equal(t('تثبيت'),'تثبيت');
  setLanguage('en');
  assert.equal(t('تثبيت'),'Hold');
  assert.equal(t('المعاينة يمينًا · على الهواء يسارًا'),'On Air left · Preview right');
  assert.equal(t('المعاينة يسارًا · على الهواء يمينًا'),'Preview left · On Air right');
  const missing=[];
  for (const file of ['desk.mjs','columns.mjs','rangeControls.mjs','trim.mjs','framing.mjs','itemNotes.mjs','previewWindow.mjs','desktopWindow.mjs','index.html']) {
    const src=await readFile(new URL(file,import.meta.url),'utf8');
    const strings=file.endsWith('.html')
      ? [...src.matchAll(/>([^<>]+)</g), ...src.matchAll(/(?:title|alt|aria-label|placeholder)="([^"]+)"/g)]
      : [...src.matchAll(/\bt\('((?:\\.|[^'\\])*)'\)/g)];
    for(const [,key] of strings){
      const value=key.trim().replaceAll('\\n','\n').replaceAll('\\\\','\\');
      if(/[\u0600-\u06ff]/.test(t(value)))missing.push([file,value]);
    }
  }
  assert.deepEqual(missing,[]);
});

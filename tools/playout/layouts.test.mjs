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

test('Arabic and English operator messages and labels cover workspace and native actions',async()=>{
  assert.equal(setLanguage('invalid'),'ar');
  assert.equal(t('تثبيت'),'تثبيت');
  setLanguage('en');
  assert.equal(t('تثبيت'),'Hold');
  assert.equal(t('المعاينة يمينًا · على الهواء يسارًا'),'On Air left · Preview right');
  assert.equal(t('المعاينة يسارًا · على الهواء يمينًا'),'Preview left · On Air right');
  const missing=[];
  for (const file of ['desk.mjs','desktopWindow.mjs','index.html']) {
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

import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { aggregateGzipLimit, approved1010, baseline109, evaluateBundleComparison, measureBundleClosure } from '../../scripts/bundle-static-closure.mjs';

const dirs:string[]=[];
afterEach(()=>{for(const root of dirs.splice(0))rmSync(root,{recursive:true,force:true});});
function fixture(){
 const root=mkdtempSync(path.join(tmpdir(),'madar-static-budget-'));dirs.push(root);mkdirSync(path.join(root,'assets'));
 const files={
  'assets/index-test.js':"import './shared-test.js';",
  'assets/shared-test.js':'export const n=1',
  'assets/App-test.js':"export {n} from './shared-test.js';",
  'assets/DashboardView-test.js':"import './App-test.js';",
  'assets/offlineAir-test.js':"import './shared-test.js';",
  'assets/theme-test.css':'body {color:#111}',
  'assets/ibm-test.woff2':'synthetic font test',
  'offline-air.html':'<!DOCTYPE html>',
  'index.html':'<script type="module" src="/assets/index-test.js"></script>',
 };
 for(const [name,contents] of Object.entries(files))writeFileSync(path.join(root,name),contents);
 const assets=Object.keys(files).filter(n=>n.startsWith('assets/')).map(n=>'/'+n);
 const air=['/assets/offlineAir-test.js','/assets/shared-test.js','/offline-air.html'];
 writeFileSync(path.join(root,'app-assets.json'),JSON.stringify({assets}));
 writeFileSync(path.join(root,'offline-air-assets.json'),JSON.stringify({assets:air}));
 return {root,files,assets,air};
}
describe('10.10 approved static closure guard',()=>{
 it('counts the complete static import and export closure, deduplicating shared modules',()=>{
  const {root,files,assets,air}=fixture(),result=measureBundleClosure(root);
  const sum=(names:string[])=>names.reduce((n,k)=>n+gzipSync(files[k as keyof typeof files]).length,0);
  expect(result.entry.gzip).toBe(sum(['assets/index-test.js','assets/shared-test.js']));
  expect(result.dashboard.gzip).toBe(sum(['assets/index-test.js','assets/shared-test.js','assets/App-test.js','assets/DashboardView-test.js']));
  expect(result.precache.gzip).toBe(sum(assets.map(n=>n.slice(1))));
  expect(result.offlineAir.gzip).toBe(sum(air.map(n=>n.slice(1))));
 });
 it('fails closed when an actual JS, CSS or air static dependency is missing from its manifest',()=>{
  const {root,assets,air}=fixture();
  writeFileSync(path.join(root,'app-assets.json'),JSON.stringify({assets:assets.filter(n=>!n.endsWith('.css'))}));
  expect(()=>measureBundleClosure(root)).toThrow(/Asset missing from app precache/);
  writeFileSync(path.join(root,'app-assets.json'),JSON.stringify({assets}));
  writeFileSync(path.join(root,'offline-air-assets.json'),JSON.stringify({assets:air.filter(n=>!n.includes('shared'))}));
  expect(()=>measureBundleClosure(root)).toThrow(/JS missing from offline-air/);
 });
 it('retains aggregate ceiling for every version other than the exact 10.10 release',()=>{
  expect(aggregateGzipLimit('10.10.0')).toBe(2550000);
  for(const version of ['10.9.0','10.10.1','10.11.0','10.11.1'])expect(aggregateGzipLimit(version)).toBe(2500000);
 });
 it('allows the exact approved byte boundary but rejects one extra byte for each metric',()=>{
  const names=['entry','shell','dashboard','offlineAir','precache'] as const;
  const candidate=Object.fromEntries(names.map(k=>[k,{gzip:Math.floor(baseline109[k]*(1+approved1010[k]/100))}]));
  expect(evaluateBundleComparison(candidate).failures).toEqual([]);
  for(const name of names){
    candidate[name].gzip++;
    expect(evaluateBundleComparison(candidate).failures).toEqual([`10.10 ${name} static gzip comparison`]);
    candidate[name].gzip--;
  }
 });
});

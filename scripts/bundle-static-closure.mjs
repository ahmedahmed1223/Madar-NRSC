import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { parseAst } from 'vite';

// The approved reference excludes no JS from the ordinary browser budget and
// uses the exact published 10.9 tree (same tree as the recorded release build).
export const baseline109 = Object.freeze({
  commit: 'b0031a70bf343bade20bdb3bc6a32d34ff0512c9',
  tree: 'ee4de65d85fa8b991be55b5470d1a498c13f34f3',
  reportSha256: '46be5dd9fb435a820c34262fee0b1b4e328448e7290460f9c9e2398e66fd9d1a',
  entry: 313552, shell: 490528, dashboard: 556241, offlineAir: 166221, precache: 2891234,
});
export const approved1010 = Object.freeze({ totalGzipBytes: 2550000, entry: 1, shell: 1, dashboard: 1, offlineAir: .5, precache: 2 });

const assetPattern=/^assets\/[A-Za-z0-9_.-]+\.(?:js|css|woff2)$/;
/** Actual gzip for generated files; not a timing or network-transfer measurement. */
export function measureBundleClosure(distDir) {
  const bytes = name => readFileSync(path.join(distDir,name));
  const js = readdirSync(path.join(distDir,'assets')).filter(n=>n.endsWith('.js')).map(n=>'assets/'+n).sort();
  if(!js.length)throw new Error('No JavaScript chunks in browser build');
  const files = new Set(js), graph=new Map();
  for(const name of js) {
    const imports=parseAst(bytes(name).toString('utf8')).body.flatMap(statement=> {
      if(!['ImportDeclaration','ExportNamedDeclaration','ExportAllDeclaration'].includes(statement.type)||!statement.source)return [];
      const source=statement.source.value;
      if(typeof source!=='string'||!source.startsWith('./'))throw new Error(`Unexpected static dependency in ${name}`);
      const dependency=path.posix.normalize(path.posix.join(path.posix.dirname(name),source));
      if(!files.has(dependency))throw new Error(`Missing static chunk ${dependency} referenced by ${name}`);
      return [dependency];
    });
    graph.set(name,imports);
  }
  const closure = (roots) => { const result=new Set();function visit(n){if(result.has(n))return; if(!files.has(n))throw new Error(`Missing route chunk ${n}`);result.add(n);for(const dep of graph.get(n))visit(dep);}roots.forEach(visit);return result; };
  const entryMatch=bytes('index.html').toString('utf8').match(/<script[^>]+src="\/(assets\/[A-Za-z0-9_.-]+\.js)"/);
  if(!entryMatch)throw new Error('Missing browser entry script');
  const named = prefix => {const matches=js.filter(n=>n.startsWith('assets/'+prefix+'-'));if(matches.length!==1)throw new Error(`Expected unique ${prefix} entry`);return matches[0];};
  const app=entryMatch[1],shell=named('App'),dashboard=named('DashboardView');
  const manifest=(file,allowHtml=false)=>{
    const parsed=JSON.parse(bytes(file).toString('utf8'));
    if(!Array.isArray(parsed.assets)||!parsed.assets.length)throw new Error(`Invalid ${file}`);
    const names=parsed.assets.map(name=>{if(typeof name!=='string'||!name.startsWith('/')||name.includes('..'))throw new Error(`Invalid ${file} asset`);const n=name.slice(1);if(!assetPattern.test(n)&&!(allowHtml&&n==='offline-air.html'))throw new Error(`Unexpected asset in ${file}: ${n}`);return n;});
    if(new Set(names).size!==names.length)throw new Error(`Duplicate assets in ${file}`);
    return new Set(names);
  };
  const precache=manifest('app-assets.json'),air=manifest('offline-air-assets.json',true);
  for(const file of readdirSync(path.join(distDir,'assets'))) { const name='assets/'+file; if(assetPattern.test(name)&&!precache.has(name))throw new Error(`Asset missing from app precache: ${name}`); }
  for(const name of closure([named('offlineAir')]))if(!air.has(name))throw new Error(`JS missing from offline-air: ${name}`);
  if(!air.has('offline-air.html'))throw new Error('Missing offline-air HTML');
  for(const name of air)if(name!=='offline-air.html'&&!precache.has(name))throw new Error(`Offline-air asset not in app manifest: ${name}`);
  const stats = (names) => { let raw=0,gzip=0, count=0;for(const name of names){const data=bytes(name);raw+=data.length;gzip+=gzipSync(data).length;count++;}return {raw,gzip,files:count}; };
  return {entry:stats(closure([app])),shell:stats(closure([app,shell])),dashboard:stats(closure([app,shell,dashboard])),offlineAir:stats(air),precache:stats(precache)};
}
export function evaluateBundleComparison(measured) {
  const metrics=Object.fromEntries(Object.keys(baseline109).filter(k=>typeof baseline109[k]==='number').map(k=>{
    const baseline=baseline109[k],actual=measured[k].gzip,percent=approved1010[k];
    const maximum=Math.floor(baseline*(1+percent/100));
    return [k,{baseline,actual,max:maximum,percent,passed:actual<=maximum}];
  }));
  return { baseline:baseline109,metrics,failures:Object.entries(metrics).filter(([,m])=>!m.passed).map(([key])=>`10.10 ${key} static gzip comparison`) };
}

export function aggregateGzipLimit(version) { return version==='10.10.0' ? approved1010.totalGzipBytes : 2500000; }

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkOrderedPairSet, checkThresholds, verifyDirectory, verifySource } from './workspace-evidence.mjs';

// Fixed before launch. No optional stopping, discarded hosts or averaging of percentiles.
export const blockCount = 8;
export const blockPairs = 30;
export function combineBlocks(blocks, identity) {
  assert.equal(blocks.length, blockCount);
  const results = [];
  for (const [index, { raw, warm }] of blocks.entries()) {
    assert.equal(raw.block, index+1);
    assert.equal(warm.block, index+1);
    assert.equal(raw.chromium, blocks[0].raw.chromium);
    checkOrderedPairSet(raw, warm, identity, blockPairs);
    for (const row of [...warm.results,...raw.results]) {
      if (row.view === 'news-filter') assert.ok(Number.isFinite(row.driverMs) && row.driverMs > 0, 'Missing driver time');
    }
    for (const row of raw.results) results.push({...row, block: raw.block, sample: row.sample + index*blockPairs});
  }
  assert.equal(results.length, 9600);
  return {results, findings:checkThresholds(results)};
}

const json = file => JSON.parse(readFileSync(file,'utf8'));
export function verifyAllocation(root,phase) {
  assert.ok(['qualification','comparison'].includes(phase));
  const neutral=phase==='qualification';
  let expected, fixture;
  const blocks = Array.from({length:blockCount},(_,index)=>{
    const block=index+1;
    const dir=join(root,'block-'+block,phase);
    const read=name=>json(join(dir,name+'.json'));
    const identity=read('identity');
    const env=process.env;
    assert.equal(identity.controller,env.GITHUB_SHA);
    verifySource(identity,env.CANDIDATE_SHA,env.EXPECTED_VERSION||identity.version,env.EXPECTED_TREE||identity.tree,env.RELEASE_MODE==='true');
    expected ??= identity;
    assert.deepEqual(identity,expected);
    const host=read('host');
    fixture ??= host.fixture;
    assert.deepEqual(host.fixture,fixture);
    assert.equal(host.slot,block);
    assert.equal(host.run,env.GITHUB_RUN_ID+'-'+env.GITHUB_RUN_ATTEMPT);
    if(!neutral && env.QUALIFY==='true') {
      assert.deepEqual(host,json(join(root,'block-'+block,'qualification','host.json')));
    }
    const evidence=read('evidence');
    assert.deepEqual(verifyDirectory(dir,identity,neutral,block),evidence);
    return {raw:read('workspace-ab-raw'),warm:read('workspace-ab-warmup')};
  });
  const {results,findings}=combineBlocks(blocks,neutral?{...expected,commit:expected.baseline}:expected);
  const summary={identity:expected,phase,measurements:results.length,pairsPerProfile:blockPairs*blockCount,findings};
  writeFileSync(join(root,phase+'-summary.json'),JSON.stringify(summary,null,2)+'\n');
  console.table(findings.map(f=>({profile:f.profile,view:f.view,visit:f.visit,split:f.halves.join('/'),before:f.before.ms.p95,after:f.after.ms.p95})));
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  verifyAllocation(process.argv[3],process.argv[2]);

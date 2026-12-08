import { test } from 'vitest';
import assert from 'node:assert/strict';
import { createPublicKey, generateKeyPairSync, sign, createHash } from 'node:crypto';
import { PATH, authenticateBatch, parseBatch, parseItem } from '../../src/server/aqTasksPhase1';
const now = '2026-12-08T12:15:00Z';
const raw = Buffer.from("{\"contract\":\"aq-madar/v1\",\"batchId\":\"aqb_01M9AS87D034KV5Q631FBFAXYS\",\"sentAt\":\"2026-12-08T12:15:00Z\",\"items\":[{\"itemId\":\"aqi_montage_task_4821_20261208T115210Z\",\"kind\":\"montage_task\",\"occurredAt\":\"2026-12-08T11:52:10Z\",\"employee\":{\"aqUserId\":57},\"department\":{\"aqId\":3},\"title\":\"تقرير تجريبي للمونتاج\",\"link\":\"https://tasks.aq-network.com/?open=task:4821\",\"metrics\":{\"plannedSec\":1800,\"actualSec\":2520,\"delaySec\":720}},{\"itemId\":\"aqi_presenter_on_air_s311r2_20261208\",\"kind\":\"presenter_on_air\",\"occurredAt\":\"2026-12-08T10:00:00Z\",\"employee\":{\"aqUserId\":64},\"department\":{\"aqId\":6},\"title\":\"نشرة تجريبية\",\"link\":\"https://tasks.aq-network.com/?open=ops:5:2026-12-08\",\"metrics\":{\"airSec\":1800}}]}");
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const keyId = 'aq-ist-rehearsal-test';
const key = createPublicKey({key:{kty:'OKP',crv:'Ed25519',x:'-UNXOKl_DNFAriYgHNuljZ4lf-thSPnoR_qpeR4ruVQ'},format:'jwk'});
const signature = 'H2mMKhxjL6vVI6Sqo60sHhTTGW_pEJezYNLUJYeh_SHJv_SmGy17iBvUSd8W-n6Q5lr6C0BDNLTptWHaM9snAg';
const origin = 'https://tasks.aq-network.com';
const request = {method:'POST',target:PATH,body:raw,keyId,timestamp:now,signature};
const policy = {keyId,publicKey:key,enabled:true};
const time = Date.parse(now);
const parsed = () => parseBatch(raw);
test('agreed partner raw vector passes transport and envelope; outdated montage-link semantics are rejected without changing the signed vector', () => {
  assert.equal(raw.length,723);
  assert.equal(authenticateBatch(request,policy,time),'a7bd510ee84afcee33eba4894d6597d35e0f4bfcaaf447a8360e04f32c4e7f18');
  assert.equal(parsed().items.length,2);
  assert.equal(parseItem(parsed().items[0], origin), null);
  assert.ok(parseItem(parsed().items[1], origin));
  const modern = { ...(parsed().items[0] as object), link: origin + '/?open=ep:912' };
  assert.ok(parseItem(modern, origin));
});
test('rejects changed bytes, method, path/query, headers, old and future timestamps, disabled or mismatched key',()=>{
  for(const change of [{body:Buffer.from(raw.toString().replace('2520','2521'))},{method:'GET'},{target:PATH+'?'},{target:PATH+'/'},{timestamp:'2026-12-08T12:15:01Z'},{signature:signature+'='},{keyId:'another'},{keyId:[keyId,keyId]}]) {
    assert.throws(()=>authenticateBatch({...request,...change},policy,time));
  }
  assert.throws(()=>authenticateBatch(request,policy,time-300001));
  assert.throws(()=>authenticateBatch(request,policy,time+300001));
  assert.throws(()=>authenticateBatch(request,{...policy,enabled:false},time));
  assert.throws(()=>authenticateBatch({...request,body:Buffer.alloc(262145)},policy,time));
  assert.equal(authenticateBatch(request,policy,time+300000),digest(raw));
});
test('same batch bytes with newly signed header still authenticate after old sentAt',()=>{
  const keys=generateKeyPairSync('ed25519');
  const timestamp='2026-12-09T12:15:00Z';
  const msg=['aq-madar/v1',keyId,'POST',PATH,timestamp,digest(raw)].join('\n');
  const fresh=sign(null,Buffer.from(msg),keys.privateKey).toString('base64url');
  assert.equal(authenticateBatch({...request,timestamp,signature:fresh},{...policy,publicKey:keys.publicKey},Date.parse(timestamp)),digest(raw));
  assert.equal(parsed().sentAt,now);
});
test('rejects invalid envelope ID, invalid UTF-8, array limits and unauthorized envelope fields',()=>{
  const batch=JSON.parse(raw.toString());
  for(const bad of [{...batch,batchId:'aqb_01JEXAMPLE0000000000000001'},{...batch,stationId:'outside'},{...batch,items:Array(201).fill(batch.items[0])},{...batch,sentAt:'2026-02-30T12:00:00Z'}]) {
    assert.throws(()=>parseBatch(Buffer.from(JSON.stringify(bad))));
  }
  assert.throws(()=>parseBatch(Buffer.concat([raw.subarray(0,-1),Buffer.from([255,125])])));
  assert.throws(() => parseBatch(Buffer.from(raw.toString().replace('"itemId":', '"itemId":"aqi_valid", "item\\u0049d":'))), { code: 'invalid_batch' });
});
test('projects only allowed fields and enforces exact origin, link type, numeric metrics and enumerated role',()=>{
  const item={...JSON.parse(raw.toString()).items[0], link: origin + '/?open=ep:912'};
  for(const bad of [{...item,phone:'test'},{...item,link:origin+'.invalid/?open=task:1'},{...item,link:origin+'/?open=task:1&token=x'},{...item,link:'javascript:void(0)'},{...item,link:origin+'/?open=task:1#hash'},{...item,link:origin+'/?open=ops:5:2026-02-30'},{...item,metrics:{...item.metrics,guestName:'test'}},{...item,employee:{aqUserId:57,name:'test'}},{...item,metrics:{...item.metrics,plannedSec:-1}}]){
    assert.equal(parseItem(bad,origin),null);
  }
  assert.equal(parseItem({...item,kind:'crew_on_air',itemId:'aqi_crew_on_air_demo',metrics:{airSec:1,role:'engineer'}},origin),null);
  assert.equal(parseItem({...item,kind:'crew_on_air',itemId:'aqi_crew_on_air_demo',metrics:{airSec:1,role:'admin'}},origin),null);
});

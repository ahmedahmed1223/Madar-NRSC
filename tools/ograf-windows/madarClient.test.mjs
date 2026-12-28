import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MadarClient, madarOrigin, initialMadarOrigin, defaultMadar } from './madarClient.mjs';

const bytes = Buffer.from('synthetic playlist');
const pin = createHash('sha256').update(bytes).digest('hex');
const credentials = { email: 'test@example.invalid', password: 'synthetic only', totp: '123456' };
const day = '2026-12-28';
const row = { id: 'متابعة / #1', kind: 'bulletin', title: 'النشرة', time: '18:00', version: 7 };
const sid = 's'.repeat(43);
async function fake(t) {
  const state = { calls: [] };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let body = '';
    for await (const chunk of req) body += chunk;
    const path = url.pathname;
    state.calls.push({ path, query: Object.fromEntries(url.searchParams), headers: req.headers, body, method: req.method });
    res.setHeader('content-type','application/json');
    if (state.redirect) { res.writeHead(302,{location:'/never'}); res.end(); return; }
    if (path.endsWith('/login')) {
      if (state.loginFailure) { res.statusCode = 401; res.end(JSON.stringify({code: state.loginFailure})); return; }
      if (!state.noCookie) res.setHeader('set-cookie',['private=ignore; Path=/','nrcs_sid='+sid+'; HttpOnly; Path=/']);
      res.end(JSON.stringify({ success:true, mustChangePassword:!!state.change }));
    } else if (path.endsWith('/catalog')) {
      if (state.forced) { res.statusCode = 403; res.end('{"code":"PASSWORD_CHANGE_REQUIRED"}'); return; }
      if (state.expire) res.statusCode = 401;
      res.end(JSON.stringify({ items:state.items ?? [row], date:day, timeZone:'Asia/Hebron' }));
    } else if (path.endsWith('/playlist')) {
      res.statusCode = state.code ?? 200;
      res.setHeader('content-type',state.type ?? 'application/zip');
      if (state.length) res.setHeader('content-length',state.length);
      if (!state.unpinned) res.setHeader('X-Madar-Package-Sha256',state.pin ?? pin);
      res.end(bytes);
    } else res.end('{}');
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  state.origin = 'http://127.0.0.1:' + server.address().port;
  state.client = new MadarClient();
  state.login = () => state.client.login(state.origin, credentials);
  return state;
}

test('only canonical HTTPS and exact loopback HTTP origins are accepted', () => {
  assert.equal(madarOrigin('https://AQWORK.tech/'),'https://aqwork.tech');
  assert.equal(madarOrigin('http://[::1]:9000'),'http://[::1]:9000');
  for (const input of ['http://127.1','http://127.0.0.1.net','http://outside.invalid','https://name@test.invalid',
    'https://example.org?auth','https://x/#1','https://a/path','https://a:0','https://x\\bad','javascript:evil']) {
    assert.throws(()=>madarOrigin(input));
  }
});

test('packaged origin is a bounded optional hint, never a source of credentials', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'madar-ograf-origin-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'madar-origin.json');
  const config = JSON.stringify({version: 1, origin: 'https://Studio.example:9443'});
  assert.equal(await initialMadarOrigin(dir), defaultMadar);
  for (const text of ['{', config.padEnd(2049), config.replace('1,','2,'),
    config.replace('https:', 'http:'), config.replace('9443"', '9443/login"'),
    config.replace('{', '{"version":1,'), config.replace('{', '{"origin":"https://other.example",'),
    config.replace('Studio', 'user@Studio'), config.replace('}', ',"password":"x"}')]) {
    await writeFile(file, text);
    assert.equal(await initialMadarOrigin(dir), defaultMadar);
  }
  await writeFile(file, config.padEnd(2048));
  assert.equal(await initialMadarOrigin(dir), 'https://studio.example:9443');
  await writeFile(file, JSON.stringify({version:1,origin:'http://127.0.0.1:5173'}));
  assert.equal(await initialMadarOrigin(dir), 'http://127.0.0.1:5173');
});

test('no automatic traffic, private login, bound catalog selection and signed-out session', async t => {
  const s = await fake(t);
  assert.equal(s.calls.length,0);
  await s.login();
  assert.equal(s.calls[0].path,'/api/v1/auth/login');
  assert.deepEqual(JSON.parse(s.calls[0].body),{...credentials, rememberMe:false});
  assert.equal(s.calls[0].headers.cookie,undefined);
  await assert.rejects(s.client.login(s.origin,credentials));
  await assert.rejects(s.client.catalog('2026-02-30','bulletin'));
  await assert.rejects(s.client.catalog(day,'anything'));
  const catalog = await s.client.catalog(day,'bulletin');
  assert.equal(catalog.items[0].title,'النشرة');
  assert.deepEqual(Object.keys(catalog.items[0]).sort(),['key','time','title']);
  const { key } = catalog.items[0];
  await assert.rejects(s.client.playlist('other'));
  const download = await s.client.playlist(key);
  assert.equal(download.expected,pin);
  assert.deepEqual(download.bytes,bytes);
  assert.equal(s.calls[1].path,'/api/v1/graphics-control/ograf/catalog');
  assert.equal(s.calls[2].path,'/api/v1/graphics-control/ograf/playlist');
  assert.deepEqual(s.calls[2].query,{ date:day,kind:'bulletin',id:row.id,version:'7' });
  s.items=[{...row,kind:'episode'}];
  const next = await s.client.catalog(day,'episode');
  await assert.rejects(s.client.playlist(key));
  await s.client.playlist(next.items[0].key);
  assert.equal(s.calls.at(-1).query.kind,'episode');
  await s.client.logout();
  assert.equal(s.calls.at(-1).path,'/api/v1/auth/logout');
  assert.equal(s.calls.at(-1).body,'{}');
  assert.equal(s.client.signedIn,false);
  await assert.rejects(s.client.catalog(day,'bulletin'));
  for(const [i,request] of s.calls.entries()) {
    assert.equal(request.headers['x-nrcs-client'],'web');
    assert.equal(request.headers.origin,s.origin);
    assert.equal(request.method,request.path.includes('/auth/')?'POST':'GET');
    if(i) assert.equal(request.headers.cookie,'nrcs_sid='+sid);
  }
});

test('rejects redirects, bad media, missing pin, digest mismatch, oversized response and stale items',async t=>{
  const s = await fake(t);
  s.redirect=true;
  await assert.rejects(s.login(),/توجيه/);
  assert.equal(s.calls.length,1);
  s.redirect=false;
  await s.login();
  const {key}= (await s.client.catalog(day,'bulletin')).items[0];
  for(const [name,value] of [['type','text/html'],['unpinned',true],['pin','f'.repeat(64)],['length',104857601],['redirect',true]]) {
    s[name]=value;
    await assert.rejects(s.client.playlist(key));
    delete s[name];
  }
  s.code=409;
  await assert.rejects(s.client.playlist(key),/تغيّر/);
  const count = s.calls.length;
  await assert.rejects(s.client.playlist(key));
  assert.equal(s.calls.length, count);
  assert.equal(s.calls.some(c=>c.path==='/never'),false);
  s.expire=true;
  await assert.rejects(s.client.catalog(day,'bulletin'),/الجلسة/);
  assert.equal(s.client.signedIn,false);
});

test('requires successful authentication and session, reports two-factor errors without echoing credentials',async t=>{
  const s=await fake(t);
  s.loginFailure='TOTP_REQUIRED';
  await assert.rejects(s.login(),/التحقق/);
  s.loginFailure=null;s.noCookie=true;
  await assert.rejects(s.login());
  s.noCookie=false;s.change=true;
  await assert.rejects(s.login(),/كلمة المرور/);
  assert.equal(s.client.signedIn,false);
  assert.equal(s.calls.at(-1).path,'/api/v1/auth/logout');
  s.change = false;
  await s.login();
  s.forced = true;
  await assert.rejects(s.client.catalog(day, 'bulletin'), /كلمة المرور/);
  assert.equal(s.client.signedIn,false);
  assert.equal(s.calls.at(-1).path,'/api/v1/auth/logout');
});

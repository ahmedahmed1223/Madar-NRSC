import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { createMadarLink } from './madar.mjs';

const day = { date: '2041-08-06', kind: 'bulletin' };
const version = '1'.repeat(64);
const meta = { id: 'show-1', title: 'نشرة المساء', time: '18:15', version };
const query = { ...day, id: meta.id, version };
const clip = { id: 'report', title: 'تقرير', duration: 6, reference: 'asset-1', kind: 'video', mediaName: 'clip.mp4', downloadable: true };
const transfer = { ...query, itemId: clip.id, reference: clip.reference };
const cookie = 'nrcs_sid=' + 'S'.repeat(43);
const credentials = { email: 'operator@example.invalid', password: 'synthetic', totp: '123456' };

async function fixture(t) {
  const s = { calls: [], link: createMadarLink() };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    let body = '';
    for await (const chunk of req) body += chunk;
    s.calls.push({ path, query: Object.fromEntries(url.searchParams), method: req.method, headers: req.headers, body });
    res.setHeader('Content-Type', 'application/json');
    if (s.redirect) { res.writeHead(307, { Location: '/unexpected' }); res.end(); return; }
    if (path.endsWith('/login')) {
      if (!s.noCookie && !s.loginError) res.setHeader('Set-Cookie', ['other=ignored; Path=/', cookie + '; HttpOnly; Path=/']);
      if (s.loginError) res.statusCode = 401;
      res.end(JSON.stringify({ success: !s.loginError, code: s.loginError, mustChangePassword: s.change, secret: cookie }));
    } else if (path.endsWith('/logout')) {
      res.end('{}');
    } else if (s.legacy) {
      res.statusCode = 404;
      res.end('{"error":"missing"}');
    } else {
      res.setHeader('X-Madar-Playout', '1');
      if (s.status) {
        res.statusCode = s.status;
        res.end(JSON.stringify({ error: 'secret ' + cookie }));
      } else if (path.endsWith('/catalog')) {
        if (s.pending) { s.pending(); return; }
        res.end(JSON.stringify(s.catalog ?? { ...day, items: [{ ...meta, notes: 'private' }] }));
      } else if (path.endsWith('/rundown')) {
        res.end(JSON.stringify(s.rundown ?? { ...query, title: meta.title, items: [{ ...clip, url: 'private' }] }));
      } else if (path.endsWith('/download')) {
        res.setHeader('Content-Type', s.type || 'video/mp4');
        res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + (s.name || 'clip.mp4'));
        res.setHeader('X-Madar-Media-Size', s.size || '4');
        res.end('file');
      } else res.end('{}');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  s.origin = 'http://127.0.0.1:' + server.address().port;
  s.login = () => s.link('login', { origin: s.origin, ...credentials });
  t.after(async () => { await s.link('logout'); server.closeAllConnections(); server.close(); });
  return s;
}

test('login, catalog, rundown, authorized stream and logout use a single private session', async t => {
  const s = await fixture(t);
  assert.deepEqual(await s.login(), { ok: true });
  assert.deepEqual(await s.link('catalog', day), { ok: true, items: [meta] });
  assert.deepEqual(await s.link('rundown', query), { ok: true, title: meta.title, items: [clip] });
  const { body, ...result } = await s.link('download', transfer);
  assert.deepEqual(result, { ok: true, filename: 'clip.mp4', size: 4, mediaType: 'video/mp4' });
  assert.equal(await new Response(body).text(), 'file');
  assert.deepEqual(await s.link('logout'), { ok: true });
  assert.equal((await s.link('rundown', query)).ok, false);
  assert.deepEqual(s.calls.map(x => [x.method, x.path]), [
    ['POST', '/api/v1/auth/login'], ['GET', '/api/v1/playout/catalog'], ['GET', '/api/v1/playout/rundown'],
    ['GET', '/api/v1/playout/download'], ['POST', '/api/v1/auth/logout'],
  ]);
  assert.deepEqual(JSON.parse(s.calls[0].body), { ...credentials, rememberMe: false });
  assert.deepEqual(s.calls[3].query, transfer);
  for (const [index, call] of s.calls.entries()) {
    assert.equal(call.headers.origin, s.origin);
    assert.equal(call.headers.cookie, index ? cookie : undefined);
    assert.equal(call.headers['x-nrcs-client'], 'web');
    if (index) assert.doesNotMatch(call.body, /synthetic|operator|123456/);
  }
});

test('rejects unsafe origins, redirects, missing cookies, password changes, and unsupported hosts', async t => {
  const s = await fixture(t);
  for (const origin of ['http://example.invalid', 'http://127.1', 'http://127.0.0.1/path', 'https://user:pass@localhost',
    'https://localhost?secret', s.origin + '#token', s.origin + '/api/v1/']) {
    assert.equal((await s.link('login', { origin, ...credentials })).ok, false);
  }
  assert.equal(s.calls.length, 0);
  s.redirect = true;
  assert.match((await s.login()).error, /التوجيه/);
  assert.equal(s.calls.length, 1);
  s.redirect = false;
  s.loginError = 'TOTP_REQUIRED';
  assert.match((await s.login()).error, /التحقق/);
  s.loginError = undefined;
  s.noCookie = true;
  assert.equal((await s.login()).ok, false);
  s.noCookie = false;
  s.change = true;
  assert.equal((await s.login()).ok, false);
  assert.ok(s.calls.at(-1).path.endsWith('/logout'));
  s.change = false;
  await s.login();
  s.legacy = true;
  assert.match((await s.link('catalog', day)).error, /حدّث خادم مدار/);
});

test('rejects unlisted IDs and forged transfers without requesting any additional resource', async t => {
  const s = await fixture(t);
  await s.login();
  for (const params of [{ ...day, date: '2026-02-30' }, { ...day, kind: 'other' }]) {
    assert.equal((await s.link('catalog', params)).ok, false);
  }
  assert.equal(s.calls.length, 1);
  await s.link('catalog', day);
  for (const change of [{ kind: 'episode' }, { id: '../' }, { date: '2041-08-07' }, { version: '2'.repeat(64) }]) {
    assert.equal((await s.link('rundown', { ...query, ...change })).ok, false);
  }
  assert.equal((await s.link('download', transfer)).ok, false);
  assert.equal(s.calls.length, 2);
  await s.link('rundown', query);
  for (const change of [{ reference: 'internal' }, { itemId: 'secret' }, { version: undefined }, { id: 'other' }]) {
    assert.equal((await s.link('download', { ...transfer, ...change })).ok, false);
  }
  assert.equal(s.calls.length, 3);
  s.status = 409;
  const refusal = await s.link('download', transfer);
  assert.match(refusal.error, /تغيّرت/);
  assert.doesNotMatch(refusal.error, /secret|sid|https/);
  assert.equal((await s.link('download', transfer)).ok, false);
  assert.equal(s.calls.length, 4);
});

test('malformed lists, insecure names, HTML downloads, size mismatch and session expiry fail closed', async t => {
  const s = await fixture(t);
  await s.login();
  s.catalog = { ...day, items: [meta, meta] };
  assert.equal((await s.link('catalog', day)).ok, false);
  s.catalog = null;
  await s.link('catalog', day);
  for (const change of [{ duration: -1 }, { reference: 'file:///bad' }, { mediaName: 'C:\\private' }, { kind: 'script' }]) {
    s.rundown = { ...query, title: meta.title, items: [{ ...clip, ...change }] };
    assert.equal((await s.link('rundown', query)).ok, false);
  }
  s.rundown = undefined;
  await s.link('rundown', query);
  for (const change of [{ type: 'text/html' }, { type: 'image/png' }, { name: '..%2Fclip.mp4' }, { size: 5 }]) {
    Object.assign(s, { type: '', name: '', size: 0 }, change);
    assert.equal((await s.link('download', transfer)).ok, false);
  }
  s.status = 401;
  assert.equal((await s.link('catalog', day)).ok, false);
  const total = s.calls.length;
  assert.equal((await s.link('catalog', day)).ok, false);
  assert.equal(s.calls.length, total);
});

test('logout cancels a pending request and does not retain its selection', async t => {
  const s = await fixture(t);
  await s.login();
  const pending = new Promise(resolve => { s.pending = resolve; });
  const catalog = s.link('catalog', day);
  await pending;
  assert.equal((await s.login()).ok, false);
  await s.link('logout');
  assert.equal((await catalog).ok, false);
  assert.equal((await s.link('rundown', query)).ok, false);
});

async function choose(s, where, show, item = clip) {
  const selection = { ...where, id: show.id, version: show.version };
  s.catalog = { ...where, items: [show] };
  s.rundown = { ...selection, title: show.title, items: [item] };
  assert.equal((await s.link('catalog', where)).ok, true);
  assert.equal((await s.link('rundown', selection)).ok, true);
  return { ...selection, itemId: item.id, reference: item.reference };
}

async function download(s, input) {
  const received = await s.link('download', input);
  assert.equal(received.ok, true, received.error);
  assert.equal(await new Response(received.body).text(), 'file');
  assert.deepEqual(s.calls.at(-1).query, input);
}

test('switching between shows keeps both selections but never shares a row across dates or kinds', async t => {
  const s = await fixture(t);
  await s.login();
  const first = await choose(s, day, meta);
  const other = await choose(s, { ...day, kind: 'episode' }, { ...meta, version: '2'.repeat(64) }, { ...clip, reference: 'other' });
  const next = await choose(s, { ...day, date: '2041-08-07' }, meta);
  await download(s, first);
  await download(s, next);
  await download(s, other);
  const before = s.calls.length;
  for (const bad of [{ ...first, reference: other.reference }, { ...other, version: first.version }, { ...next, date: '2041-08-08' }]) {
    assert.equal((await s.link('download', bad)).ok, false);
  }
  assert.equal(s.calls.length, before);
  s.status = 409;
  assert.equal((await s.link('download', first)).ok, false);
  s.status = 0;
  assert.equal((await s.link('download', first)).ok, false);
  await download(s, other);
  await download(s, next);
  await s.link('logout');
  await s.login();
  const attempts = s.calls.length;
  assert.match((await s.link('download', other)).error, /اختيار القائمة/);
  assert.match((await s.link('download', next)).error, /الخروج/);
  assert.equal(s.calls.length, attempts);
  await choose(s, day, meta);
  await download(s, first);
});

test('a catalog refresh invalidates changed or removed shows for that day only', async t => {
  const s = await fixture(t);
  await s.login();
  const earlier = await choose(s, day, meta);
  const latest = await choose(s, day, { ...meta, version: '3'.repeat(64) });
  const before = s.calls.length;
  assert.equal((await s.link('download', earlier)).ok, false);
  assert.equal(s.calls.length, before);
  await download(s, latest);
  s.catalog = { ...day, items: [] };
  await s.link('catalog', day);
  assert.equal((await s.link('download', latest)).ok, false);
});

test('keeps at most twelve recent lists and evicts the least recently used one', async t => {
  const s = await fixture(t);
  await s.login();
  const saved = [];
  for (let i = 1; i <= 12; i++) saved.push(await choose(s, { ...day, date: '2041-08-' + String(i).padStart(2, '0') }, meta));
  await download(s, saved[0]);
  await choose(s, { ...day, date: '2041-08-13' }, meta);
  const before = s.calls.length;
  assert.match((await s.link('download', saved[1])).error, /12/);
  assert.equal(s.calls.length, before);
  await download(s, saved[0]);
  await download(s, saved[2]);
});

test('enforces the aggregate 10000-item bound without partially retaining a list', async t => {
  const s = await fixture(t);
  await s.login();
  const saved = [];
  for (const date of ['2041-08-01', '2041-08-02']) {
    const selection = { ...query, date };
    s.catalog = { ...day, date, items: [meta] };
    s.rundown = { ...selection, title: meta.title,
      items: Array.from({ length: 5000 }, (_, i) => ({ ...clip, id: 'r' + i })) };
    assert.equal((await s.link('catalog', { ...day, date })).ok, true);
    assert.equal((await s.link('rundown', selection)).ok, true);
    saved.push({ ...selection, itemId: 'r4999', reference: clip.reference });
  }
  await download(s, saved[0]);
  await choose(s, day, meta);
  const before = s.calls.length;
  assert.match((await s.link('download', saved[1])).error, /10000/);
  assert.match((await s.link('download', { ...saved[1], itemId: 'r0' })).error, /10000/);
  assert.equal(s.calls.length, before);
  await download(s, saved[0]);
  await download(s, transfer);
});

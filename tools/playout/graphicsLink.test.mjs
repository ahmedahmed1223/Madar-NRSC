import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { createGraphicsLink } from './graphicsLink.mjs';

const token = 'a1'.repeat(16);
const source = 'b2'.repeat(16);
const root = '/' + token + '/';
const page = Buffer.from("<canvas width=1920 height=1080 data-source='" + source + "'></canvas>");
const clear = { type: 'graphicsFrame', session: null };

// Generate real RGBA frames without a browser, external images, codecs or devices.
function chunk(name, data) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(name, 4);
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}
function image(alpha) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1920);
  header.writeUInt32BE(1080, 4);
  header.set([8, 6], 8);
  const pixels = Buffer.alloc((1920 * 4 + 1) * 1080);
  pixels[4] = alpha;
  // The portable GDI+ encoder also includes these standard ancillary chunks.
  const metadata = alpha ? [
    chunk('sRGB', Buffer.from([0])),
    chunk('gAMA', Buffer.from('0000b18f', 'hex')),
    chunk('pHYs', Buffer.from('00000ec300000ec301', 'hex')),
  ] : [];
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), ...metadata,
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0)),
  ]);
}
const blank = image(0);
const overlay = image(255);

async function fixture(t) {
  const events = new EventEmitter();
  const f = { requests: [], sent: [], accept: true };
  const server = createServer((req, res) => {
    f.requests.push(req);
    const isPage = req.url === root;
    const reply = (body = isPage ? page : overlay, headers = {}, status = 200) => {
      res.writeHead(status, {
        'Content-Type': isPage ? 'text/html' : 'image/png',
        'Content-Length': body.length,
        ...(isPage ? { 'Set-Cookie': 'irrelevant=1' } : { 'X-Madar-Source': source }),
        ...headers,
      });
      res.end(body);
    };
    const handler = isPage ? f.page : f.frame;
    if (handler) handler(reply, res);
    else reply();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  f.origin = 'http://127.0.0.1:' + server.address().port;
  f.address = f.origin + root;
  f.link = createGraphicsLink(command => {
    f.sent.push(command);
    events.emit('command', command);
    return f.accept;
  });
  f.next = async () => (await once(events, 'command', { signal: AbortSignal.timeout(4500) }))[0];
  f.holdFrame = async () => {
    f.frame = reply => events.emit('pending', reply);
    return (await once(events, 'pending', { signal: AbortSignal.timeout(4500) }))[0];
  };
  t.after(() => {
    f.link.stop();
    server.close();
    server.closeAllConnections();
  });
  return f;
}

test('reads the private page once, sends changed RGBA frames and keeps identical frames alive', async t => {
  const f = await fixture(t);
  assert.equal(await f.link.connect(f.address), true);
  const [{ session }] = f.sent;
  assert.ok(session && session !== source && session !== token);
  assert.deepEqual(f.sent, [{ type: 'graphicsFrame', session, bytes: overlay }]);
  assert.deepEqual(await f.next(), { type: 'graphicsFrame', session, bytes: null });
  f.frame = reply => reply(blank);
  assert.deepEqual(await f.next(), { type: 'graphicsFrame', session, bytes: blank });
  assert.deepEqual(f.requests.map(r => r.url), [root, ...Array(3).fill(root + 'frame.png')]);
  for (const req of f.requests) {
    assert.equal(req.method, 'GET');
    assert.equal(req.headers['accept-encoding'], 'identity');
    assert.equal(req.headers.cookie, undefined);
    assert.equal(req.headers.authorization, undefined);
  }
  f.link.stop();
  f.link.stop();
  assert.equal(f.sent.length, 4);
  assert.deepEqual(f.sent.at(-1), clear);
});

test('rejects noncanonical addresses before contacting the fixture', async t => {
  const f = await fixture(t);
  for (const invalid of [
    undefined, null, {}, 17, '', f.origin, f.address.slice(0, -1), f.address + 'frame.png',
    f.address + '?query', f.address + '#fragment', f.address + '\n', f.address + '\r',
    f.address.replace('http:', 'https:'), f.address.replace('127.0.0.1', 'localhost'),
    f.address.replace('127.0.0.1', '127.1'), f.address.replace('127.0.0.1', 'user@127.0.0.1'),
    f.address.replace('127.0.0.1', 'example.invalid'), f.address.replace(token, token.toUpperCase()),
    f.address.replace(token, token.slice(1)), f.address.replace(token, token + '0'),
    ...['0', '00001', '65536', '100000'].map(port => 'http://127.0.0.1:' + port + root),
  ]) assert.equal(await f.link.connect(invalid), false, String(invalid));
  assert.deepEqual(f.requests, []);
  assert.deepEqual(f.sent, []);
});

test('rejects redirects, wrong canvas, missing source and oversized or encoded pages before reading a frame', async t => {
  const f = await fixture(t);
  for (const respond of [
    reply => reply(page, { Location: root }, 302),
    reply => reply(page, { 'Content-Type': 'application/json' }),
    reply => reply(page, { 'Content-Encoding': 'gzip' }),
    reply => reply(Buffer.concat([page, Buffer.alloc(8193 - page.length)])),
    reply => reply(Buffer.from(page.toString().replace('1080', '720'))),
    reply => reply(Buffer.from(page.toString().replace(source, ''))),
  ]) {
    f.page = respond;
    const before = f.requests.length;
    assert.equal(await f.link.connect(f.address), false);
    assert.equal(f.requests.length, before + 1);
    assert.deepEqual(f.sent.pop(), clear);
  }
  assert.ok(f.requests.every(r => r.url === root));
  assert.deepEqual(f.sent, []);
});

test('rejects mismatched identity, unsafe response metadata, oversize and incomplete frame transfers', async t => {
  const f = await fixture(t);
  for (const respond of [
    reply => reply(overlay, { 'X-Madar-Source': token }),
    (_, res) => {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': overlay.length });
      res.end(overlay);
    },
    reply => reply(overlay, { 'Content-Type': 'image/jpeg' }),
    reply => reply(overlay, { 'Content-Encoding': 'deflate' }),
    reply => reply(overlay, { Location: root }, 307),
    reply => reply(overlay, { 'Content-Length': 10 * 1024 * 1024 + 1 }),
    reply => reply(overlay, { 'Content-Length': overlay.length + 1 }),
    reply => reply(Buffer.alloc(0)),
    (_, res) => {
      res.writeHead(200, { 'Content-Type': 'image/png', 'X-Madar-Source': source });
      res.write(overlay);
      res.end();
    },
  ]) {
    f.frame = respond;
    const before = f.requests.length;
    assert.equal(await f.link.connect(f.address), false);
    assert.equal(f.requests.length, before + 2);
    assert.deepEqual(f.sent.pop(), clear);
  }
  assert.deepEqual(f.sent, []);
});

test('requires a complete 1920×1080 eight-bit RGBA PNG from the graphics controller', async t => {
  const f = await fixture(t);
  const modified = (index, value) => {
    const bytes = Buffer.from(overlay);
    bytes[index] = value;
    // Isolate header field validation from CRC validation.
    if (index >= 16 && index < 29) bytes.writeUInt32BE(crc32(bytes.subarray(12, 29)), 29);
    return bytes;
  };
  for (const [name, body] of [
    ['signature', modified(0, 0)], ['IHDR', modified(12, 0)], ['width', modified(19, 0)],
    ['height', modified(23, 0)], ['depth', modified(24, 16)], ['RGB', modified(25, 2)],
    ['short header', overlay.subarray(0, 32)], ['header only', overlay.subarray(0, 33)],
    ['missing IDAT', Buffer.concat([overlay.subarray(0, 33), overlay.subarray(-12)])],
    ['duplicate IHDR', Buffer.concat([overlay.subarray(0, 33), overlay.subarray(8)])],
    ['bad CRC', modified(overlay.length - 13, overlay.at(-13) ^ 1)],
    ['trailing bytes', Buffer.concat([overlay, Buffer.alloc(1)])],
    ['truncated IEND', overlay.subarray(0, -1)], ['bad IEND', modified(overlay.length - 8, 0)],
    ['compression', modified(26, 1)], ['filter', modified(27, 1)], ['interlace', modified(28, 1)],
  ]) {
    f.frame = reply => reply(body);
    assert.equal(await f.link.connect(f.address), false, name);
    assert.deepEqual(f.sent.pop(), clear);
  }
  assert.deepEqual(f.sent, []);
});

test('disconnect aborts a pending first frame and cannot resurrect a stopped session', async t => {
  const f = await fixture(t);
  const pending = f.holdFrame();
  const connecting = f.link.connect(f.address);
  const reply = await pending;
  f.link.stop();
  reply();
  assert.equal(await connecting, false);
  assert.deepEqual(f.sent, [clear]);
});

test('replacing a channel cancels the old poll without clearing the replacement or reusing its session', async t => {
  const f = await fixture(t);
  assert.equal(await f.link.connect(f.address), true);
  const oldSession = f.sent[0].session;
  const lateReply = await f.holdFrame();
  f.frame = reply => reply(blank);
  assert.equal(await f.link.connect(f.address), true);
  lateReply(overlay);
  const next = await f.next();
  assert.notEqual(next.session, oldSession);
  assert.deepEqual(f.sent.slice(1), [
    clear, { type: 'graphicsFrame', session: next.session, bytes: blank },
    { type: 'graphicsFrame', session: next.session, bytes: null },
  ]);
});

test('clears a live frame if the source changes, dispatch fails, or the channel stops responding', async t => {
  const f = await fixture(t);
  assert.equal(await f.link.connect(f.address), true);
  f.frame = reply => reply(overlay, { 'X-Madar-Source': token });
  assert.deepEqual(await f.next(), clear);
  f.frame = undefined;
  f.accept = false;
  assert.equal(await f.link.connect(f.address), false);
  assert.deepEqual(f.sent.at(-1), clear);
  f.accept = true;
  assert.equal(await f.link.connect(f.address), true);
  f.frame = () => {};
  assert.deepEqual(await f.next(), clear);
  f.link.stop();
  assert.equal(f.sent.filter(cmd => cmd.session === null).length, 3);
});

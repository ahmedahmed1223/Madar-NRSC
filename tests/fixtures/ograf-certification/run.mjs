import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { resolve, sep, extname } from 'node:path';
import { chromium } from 'playwright';

if (process.env.MADAR_REQUIRE_LOOPBACK_ONLY === '1') {
  assert.ok(Object.values(networkInterfaces()).flat().every(address => address.internal),
    'Disposable renderer must not have external network interfaces');
}
const root = resolve('site');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };
const server = createServer(async (req, res) => {
  try {
    const name = new URL(req.url, 'http://127.0.0.1').pathname;
    const file = resolve(root, '.' + (name === '/' ? '/index.html' : name));
    if (!file.startsWith(root + sep)) throw new Error('not found');
    const bytes = await readFile(file);
    res.setHeader('Content-Type', mime[extname(file)] || 'application/octet-stream');
    res.end(bytes);
  } catch { res.writeHead(404).end(); }
});
await new Promise(ok => server.listen(0, '127.0.0.1', ok));
const url = 'http://127.0.0.1:' + server.address().port;
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.MADAR_CHROME_BIN || undefined });
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await context.route('**/*', route => route.request().url().startsWith(url + '/') ?
    route.continue() : route.abort());
  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'load', timeout: 15000 });
  await page.waitForFunction(() => typeof window.certifyFrozenOGrafSource === 'function', undefined, { timeout: 15000 });
  if (process.argv.includes('--make-synthetic-source')) {
    process.stdout.write(await page.evaluate(() => window.makeOGrafSyntheticSource()));
  } else {
    const parts = [];
    let length = 0;
    for await (const part of process.stdin) {
      length += part.byteLength;
      if (length > 1024 * 1024) throw new Error('Studio source is too large');
      parts.push(part);
    }
    assert.ok(length > 0, 'Expected the exact frozen Studio source on stdin');
    const source = Buffer.concat(parts);
    const result = await page.evaluate(bytes => window.certifyFrozenOGrafSource(bytes), [...source]);
    assert.equal(result.checks.length, 5);
    assert.ok(result.packageBase64.length <= Math.ceil(32 * 1024 * 1024 / 3) * 4);
    const zip = Buffer.from(result.packageBase64, 'base64');
    assert.ok(zip.length > 0 && zip.length <= 32 * 1024 * 1024);
    const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
    console.log(JSON.stringify({ packageBytes: zip.length, checks: result.checks,
      projectSha256: sha256(source), packageSha256: sha256(zip), packageBase64: result.packageBase64 }));
  }
} finally {
  await browser?.close();
  await new Promise(ok => server.close(ok));
}

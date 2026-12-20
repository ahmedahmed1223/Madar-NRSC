import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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
  await page.waitForFunction(() => typeof window.runOGrafIsolationSmoke === 'function', undefined, { timeout: 15000 });
  const result = await page.evaluate(() => window.runOGrafIsolationSmoke());
  assert.equal(result.invalidRejected, true);
  assert.equal(result.checks.length, 5);
  assert.ok(result.packageBytes > 0);
  console.log(JSON.stringify(result));
} finally {
  await browser?.close();
  await new Promise(ok => server.close(ok));
}

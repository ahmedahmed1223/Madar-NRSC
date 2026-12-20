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
    // Verify only the raster preview from the exact certified synthetic ZIP.
    // Do not load the package's main.js in this view.
    assert.equal(typeof result.posterBase64, 'string', 'Certified archive must provide its manifest thumbnail');
    assert.ok(result.posterBase64.length <= 350_000, 'Synthetic thumbnail exceeds its budget');
    const png = Buffer.from(result.posterBase64, 'base64');
    assert.equal(png.toString('base64'), result.posterBase64);
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    const previews = [];
    for (const width of [390, 1440]) {
      const preview = await browser.newContext({
        offline: true, javaScriptEnabled: false, serviceWorkers: 'block',
        viewport: { width, height: 800 },
      });
      try {
        const previewPage = await preview.newPage();
        const requests = [];
        previewPage.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
        await previewPage.setContent(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:"><meta name="viewport" content="width=device-width,initial-scale=1"><img width="320" alt="معاينة تجريبية" src="data:image/png;base64,${result.posterBase64}">`);
        const image = await previewPage.locator('img').evaluate(img => ({
          complete: img.complete, width: img.naturalWidth, height: img.naturalHeight,
          fits: img.getBoundingClientRect().right <= innerWidth,
        }));
        assert.deepEqual(image, { complete: true, width: 320, height: 180, fits: true });
        assert.deepEqual(requests, []);
        previews.push(width);
      } finally { await preview.close(); }
    }
    const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
    console.log(JSON.stringify({ packageBytes: zip.length, checks: result.checks,
      manifestSchema: result.manifestSchema,
      preview: { width: 320, height: 180, viewports: previews, sha256: sha256(png) },
      projectSha256: sha256(source), packageSha256: sha256(zip), packageBase64: result.packageBase64 }));
  }
} finally {
  await browser?.close();
  await new Promise(ok => server.close(ok));
}

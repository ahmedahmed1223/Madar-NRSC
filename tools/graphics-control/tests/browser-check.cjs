// Launch only the synthetic test fixture. It has no UI entry point or device selection.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const assert = require('node:assert/strict');

// Probe both the old and new positions on a transparent surface, independently
// of whatever the OS compositor would display behind the browser.
function hasPixels([oldPixel, nextPixel]) {
  const canvas = document.querySelector('canvas');
  if (canvas?.width !== 1920 || canvas.height !== 1080) return false;
  const ctx = canvas.getContext('2d');
  const rgba = (x,y) => ctx.getImageData(x,y,1,1).data.join(',');
  return rgba(100,100) === oldPixel && rgba(1650,850) === nextPixel && rgba(10,10) === '0,0,0,0';
}

async function check() {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.MADAR_CHECK_CHROMIUM || undefined });
  const fixture = spawn(process.argv[2], ['--browser-test'], { windowsHide: true, stdio: ['pipe','pipe','inherit'] });
  const exitCode = new Promise(resolve => fixture.once('exit', resolve));
  const lines = createInterface({ input: fixture.stdout })[Symbol.asyncIterator]();
  try {
    const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1280, height: 720 } });
    const url = (await lines.next()).value;
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/$/);
    const empty = '0,0,0,0';
    const clear = [empty, empty], red = ['255,0,0,255', empty], cyan = [empty, '0,255,255,128'];
    let mode = 'normal';
    let outside = 0;
    let source, foreign, small;
    await page.route('**/*', route => {
      const target = route.request().url();
      if (![url, url+'view.js', url+'frame.png'].includes(target)) {
        outside++;
        return route.abort();
      }
      if (target !== url+'frame.png' || mode === 'normal') return route.continue();
      if (mode === 'redirect') return route.fulfill({ status: 302, headers: { Location: url+'unexpected.png' } });
      const headers = { 'X-Madar-Source': mode === 'other-session' ? '0'.repeat(32) : source };
      if (mode === 'other-session' || mode === 'wrong-size' || mode === 'truncated') {
        const body = mode === 'wrong-size' ? small : mode === 'truncated' ? foreign.subarray(0,40) : foreign;
        return route.fulfill({ headers, contentType: 'image/png', body });
      }
      // Deliberately conspicuous fixture. No remote origin or third-party assets.
      return route.fulfill({ headers, contentType: mode === 'svg' ? 'image/svg+xml' : 'image/png',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080"><rect width="1920" height="1080" fill="magenta"/></svg>' });
    });
    await page.goto(url);
    source = await page.locator('canvas').getAttribute('data-source');
    assert.match(source, /^[0-9a-f]{32}$/);
    assert.equal(await page.locator('img,video,iframe,object').count(), 0);
    assert.equal(await page.evaluate(() => [document.body, document.documentElement, document.querySelector('canvas')]
      .every(el => getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)' && getComputedStyle(el).backgroundImage === 'none')), true);
    const syntheticPng = async width => Buffer.from(await page.evaluate(w => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = 1080;
      const paint = canvas.getContext('2d');
      paint.fillStyle = 'magenta';
      paint.fillRect(0,0,w,1080);
      return canvas.toDataURL('image/png').split(',')[1];
    }, width), 'base64');
    foreign = await syntheticPng(1920);
    small = await syntheticPng(640);
    const pixels = (expected, timeout = 5000) => page.waitForFunction(hasPixels, expected, { timeout, polling: 80 });
    await pixels(red);
    for (const fault of ['svg', 'disguised', 'redirect', 'other-session', 'wrong-size', 'truncated']) {
      mode = fault;
      await pixels(clear, 2000);
      mode = 'normal';
      await pixels(red);
    }
    fixture.stdin.write('\n');
    await pixels(cyan);
    fixture.stdin.write('\n');
    assert.equal((await lines.next()).value, 'STALLED');
    await pixels(clear, 3400);
    fixture.stdin.write('\n');
    assert.equal((await lines.next()).value, 'CLEARED');
    await pixels(clear);
    fixture.stdin.write('\n');
    await pixels(red);
    fixture.stdin.write('\n');
    await pixels(clear);
    fixture.stdin.write('\n');
    await pixels(red);
    fixture.stdin.write('\n');
    assert.equal((await lines.next()).done, true);
    assert.equal(await exitCode, 0);
    await pixels(clear);
    assert.equal(outside, 0);
    console.log('PASS isolated browser output: RGBA, invalid frames, source stall, cut and disconnect');
  } finally {
    fixture.stdin.end();
    await browser.close();
  }
}
check().catch(error => { console.error(error.name, error.message.split('\n')[0]); process.exitCode = 1; });

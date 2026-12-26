// Launch only the synthetic test fixture. It has no UI entry point or device selection.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const assert = require('node:assert/strict');

async function check() {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.MADAR_CHECK_CHROMIUM || undefined });
  const fixture = spawn(process.argv[2], ['--browser-test'], { windowsHide: true, stdio: ['pipe','pipe','inherit'] });
  const lines = createInterface({ input: fixture.stdout })[Symbol.asyncIterator]();
  try {
    const page = await browser.newPage();
    const url = (await lines.next()).value;
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/$/);
    await page.goto(url);
    for (const alpha of [255,0]) {
      await page.waitForFunction(expected => {
        const image = document.querySelector('img');
        if (!image || !image.complete || image.naturalWidth !== 1920 || image.naturalHeight !== 1080) return false;
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image,0,0);
        return ctx.getImageData(100,100,1,1).data[3] === expected && ctx.getImageData(10,10,1,1).data[3] === 0;
      }, alpha, { timeout: 7000 });
      fixture.stdin.write('\n');
      if (alpha) assert.equal((await lines.next()).value, 'CLEARED');
    }
    await page.waitForFunction(() => !document.querySelector('img').hasAttribute('src'), null, {timeout:5000});
    console.log('PASS Chromium browser source: transparent canvas, frame update, clear, disconnect');
  } finally {
    fixture.stdin.end();
    await browser.close();
  }
}
check().catch(error => { console.error(error.name); process.exitCode = 1; });

// Run node tools/prompter-control/make-icon.mjs after editing public/prompter/prompter.svg.
// Standard 32-bit DIB entries work with both .NET Framework csc and Mono mcs.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const svg = await readFile(new URL('../../public/prompter/prompter.svg', import.meta.url));
// An isolated Windows shell can redirect LOCALAPPDATA away from the installed browser.
if (process.platform === 'win32' && process.env.USERPROFILE) {
  process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(process.env.USERPROFILE, 'AppData/Local/ms-playwright');
}
const { chromium } = await import('playwright');
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined });
try {
  const page = await browser.newPage({ offline: true });
  const pixels = await page.evaluate(async ({ sizes, url }) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    return sizes.map(size => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0, size, size);
      return Array.from(ctx.getImageData(0, 0, size, size).data);
    });
  }, { sizes, url: 'data:image/svg+xml;base64,' + svg.toString('base64') });

  const directory = Buffer.alloc(6 + sizes.length * 16);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(sizes.length, 4);
  let offset = directory.length;
  const entries = sizes.map((size, index) => {
    // Bottom-up BGRA bitmap followed by a monochrome, DWORD-aligned transparency mask.
    const stride = Math.ceil(size / 32) * 4;
    const mask = 40 + size * size * 4;
    const dib = Buffer.alloc(mask + size * stride);
    dib.writeUInt32LE(40, 0);
    dib.writeUInt32LE(size, 4);
    dib.writeUInt32LE(size * 2, 8);
    dib.writeUInt16LE(1, 12);
    dib.writeUInt16LE(32, 14);
    dib.writeUInt32LE(size * size * 4, 20);
    const src = Buffer.from(pixels[index]);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const from = ((size - y - 1) * size + x) * 4;
        const to = 40 + (y * size + x) * 4;
        dib[to] = src[from + 2];
        dib[to + 1] = src[from + 1];
        dib[to + 2] = src[from];
        dib[to + 3] = src[from + 3];
        if (!src[from + 3]) dib[mask + y * stride + (x >> 3)] |= 128 >> (x % 8);
      }
    }
    const pos = 6 + index * 16;
    directory[pos] = directory[pos + 1] = size % 256;
    directory.writeUInt16LE(1, pos + 4);
    directory.writeUInt16LE(32, pos + 6);
    directory.writeUInt32LE(dib.length, pos + 8);
    directory.writeUInt32LE(offset, pos + 12);
    offset += dib.length;
    return dib;
  });
  await writeFile(new URL('./MadarPrompter.ico', import.meta.url), Buffer.concat([directory, ...entries]));
} finally {
  await browser.close();
}

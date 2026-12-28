// Inspect both delivery formats without launching the application.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const out = process.argv[2];
const web = process.argv[3] || fileURLToPath(new URL('../../../public/prompter/', import.meta.url));
const exe = await readFile(join(out, 'MadarPrompter.exe'));
const ico = await readFile(new URL('../MadarPrompter.ico', import.meta.url));
const sizes = new Set();
for (let i = 0; i < ico.readUInt16LE(4); i++) {
  const base = 6 + 16 * i;
  const size = ico[base] || 256;
  const length = ico.readUInt32LE(base + 8);
  const start = ico.readUInt32LE(base + 12);
  assert.ok(length > 40 && start + length <= ico.length, 'Missing icon bitmap');
  assert.ok(exe.includes(ico.subarray(start, start + length)), 'Missing Windows icon at ' + size + 'px');
  sizes.add(size);
}
for (const size of [16, 24, 32, 48, 256]) assert.ok(sizes.has(size), 'Missing ICO size ' + size);

const zip = await JSZip.loadAsync(await readFile(join(out, 'MadarPrompter-Portable.zip')), { checkCRC32: true });
assert.deepEqual(await zip.file('MadarPrompter.exe').async('nodebuffer'), exe);
for (const asset of ['index.html', 'app.js', 'app.css', 'prompter.svg']) {
  const bytes = await readFile(join(web, asset));
  assert.ok(exe.includes(bytes), 'Missing resource ' + asset);
  assert.deepEqual(await zip.file('Web/' + asset).async('nodebuffer'), bytes, 'Portable ' + asset);
}
const html = await zip.file('Web/index.html').async('string');
assert.match(html, /<link\b[^>]*rel="icon"[^>]*href="(?:\.\/)?prompter\.svg"/);
console.log('PASS Windows EXE and portable ZIP, browser assets and ' + sizes.size + ' icon sizes');

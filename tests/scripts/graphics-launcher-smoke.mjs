import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import JSZip from 'jszip';
import { storyOgrafTemplates } from '../../src/shared/ografTemplateCatalog.mjs';

const windows = process.platform === 'win32';
const root = await mkdtemp(join(tmpdir(), 'Madar launcher smoke '));
const archive = join(root, 'Madar approved.zip');
const cache = join(root, 'Local cache');
let child;
const childEnv = { ...process.env };

async function listenerPort() {
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}

async function opening(mode) {
  const port = await listenerPort();
  const base = 'http://127.0.0.1:' + port;
  const options = windows
    ? ['-NoProfile', '-File', 'scripts/graphics-lab/Start-MadarGraphicsLab.ps1', '-CacheDirectory', cache, '-Port', String(port), ...(mode === 'package' ? ['-PackagePath', archive] : ['-CachedOnly'])]
    : ['scripts/graphics-lab/launch-local.mjs', '--cache', cache, '--port', String(port), ...(mode === 'package' ? ['--package', archive] : ['--cached-only'])];
  child = spawn(windows ? 'pwsh' : process.execPath, options, { env: childEnv, stdio: 'inherit', windowsHide: true });
  await once(child, 'spawn');
  let manifest;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (child.exitCode !== null) throw new Error('Launcher exited with ' + child.exitCode);
    const response = await fetch(base + '/package.json', { signal: AbortSignal.timeout(1000) }).catch(() => null);
    if (response?.ok) { manifest = await response.json(); break; }
    await setTimeout(150);
  }
  assert.equal(manifest?.revision, 1);
  assert.equal(manifest.video.mimeType, 'video/mp4');
  assert.deepEqual(manifest.templates.map(item => item.id), storyOgrafTemplates.map(item => item.id));
  for (const metadata of storyOgrafTemplates) {
    const manifestUrl = base + '/builtins/' + metadata.main.replace(/\.mjs$/, '.ograf.json');
    const response = await fetch(manifestUrl);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), metadata);
  }
  const range = await fetch(base + '/video/1', { headers: { Range: 'bytes=0-31' } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('content-type'), 'video/mp4');
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), video.subarray(0, 32));
}

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  const stopped = once(child, 'exit');
  // The PowerShell wrapper owns a Node child; terminate only that test process tree.
  if (windows) execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
  else child.kill('SIGTERM');
  await stopped;
}

const video = await readFile('scripts/graphics-lab/fixture/video.mp4');
try {
  if (windows) {
    // Ensure the test exercises PowerShell discovery with two distinct node.exe paths.
    const alternateNode = join(root, 'Alternative Node');
    await mkdir(alternateNode);
    await copyFile(process.execPath, join(alternateNode, 'node.exe'));
    const pathKey = Object.keys(childEnv).find(key => key.toLowerCase() === 'path') ?? 'Path';
    childEnv[pathKey] = [dirname(process.execPath), alternateNode, childEnv[pathKey]].filter(Boolean).join(delimiter);
  }
  const manifest = JSON.parse(await readFile('scripts/graphics-lab/fixture/package.json', 'utf8'));
  manifest.video = { bytes: video.length, sha256: createHash('sha256').update(video).digest('hex'), mimeType: 'video/mp4' };
  const zip = new JSZip();
  zip.file('package.json', JSON.stringify(manifest));
  zip.file('video.mp4', video);
  zip.file('approval.json', JSON.stringify({ purpose: 'LOCAL_PREVIEW_ONLY' }));
  await writeFile(archive, await zip.generateAsync({ type: 'nodebuffer' }));
  await opening('package');
  await stop();
  await rm(archive);
  await opening('cached-only');
  console.log('PASS: ' + process.platform + ' launcher opens a ZIP from a path with spaces and preserves MP4 playback bytes after restart without the ZIP.');
} finally {
  await stop();
  await rm(root, { recursive: true, force: true });
}

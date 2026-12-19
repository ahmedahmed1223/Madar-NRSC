import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ografVideoFilename } from '../../src/shared/ografMediaFormat.mjs';
import { loadCachedPackage, syncPackage } from './package.mjs';
import { fixtureManifest, readTrustedDemo } from './trusted-demo.mjs';
import { defaultTemplates } from './templates/catalog.mjs';

// Callers cannot bind a public interface or configure an output.
export async function startGraphicsLab({ source, cache, ograf, port }) {
  if (source === cache) throw new Error('source and cache must be different directories');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('invalid local port');
  const graphics = ograf ? await readTrustedDemo(ograf) : new Map();
  const availableTemplates = [
    ...defaultTemplates.map(item => ({ id: item.id, label: item.label, kind: item.kind, step: 0 })),
    ...(ograf ? [{ id: 'ogs.example', label: 'تصدير OGraf Studio التجريبي', path: '/ograf/' + fixtureManifest, step: 2 }] : []),
  ];
  const builtinAssets = new Set(['graphic.mjs', ...defaultTemplates.map(item => item.metadata.main)]);
  const builtinManifests = new Map(defaultTemplates.map(item => [item.manifest, item.metadata]));

  let synchronizing = false;
  let lastStatus;
  async function sync() {
    if (synchronizing) return;
    synchronizing = true;
    try {
      const { revision } = await syncPackage(source, cache);
      const next = 'Cached revision ' + revision;
      if (lastStatus !== next) console.log(next);
      lastStatus = next;
    } catch (error) {
      const next = 'Source update unavailable; retaining cached revisions (' + (error.code ?? error.message) + ')';
      if (lastStatus !== next) console.warn(next);
      lastStatus = next;
    } finally { synchronizing = false; }
  }

  async function serve(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'");
    if (req.headers.host !== '127.0.0.1:' + port || !['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(403).end();
      return;
    }
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (pathname === '/package.json') {
      const manifest = await loadCachedPackage(cache);
      if (!manifest) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(req.method === 'HEAD' ? undefined : JSON.stringify({ ...manifest, templates: availableTemplates }));
      return;
    }
    const graphicPath = pathname.startsWith('/ograf/') ? pathname.slice('/ograf/'.length) : null;
    const graphic = graphics.get(graphicPath);
    if (graphic) {
      const mime = graphicPath.endsWith('.json') ? 'application/json'
        : graphicPath.endsWith('.png') ? 'image/png' : 'text/javascript; charset=utf-8';
      res.writeHead(200, { 'Content-Type': mime }).end(req.method === 'HEAD' ? undefined : graphic);
      return;
    }
    const builtinFile = pathname.startsWith('/builtins/') ? pathname.slice('/builtins/'.length) : null;
    if (builtinManifests.has(builtinFile)) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
        .end(req.method === 'HEAD' ? undefined : JSON.stringify(builtinManifests.get(builtinFile)));
      return;
    }
    if (builtinAssets.has(builtinFile)) {
      const bytes = await readFile(new URL('../../src/shared/ograf-renderers/' + builtinFile, import.meta.url));
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(req.method === 'HEAD' ? undefined : bytes);
      return;
    }
    const font = /^\/fonts\/ibm-plex-arabic-(400|700)\.woff2$/.exec(pathname)?.[1];
    if (font) {
      const file = import.meta.resolve('@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-arabic-' + font + '-normal.woff2');
      const bytes = await readFile(new URL(file));
      res.writeHead(200, { 'Content-Type': 'font/woff2' }).end(req.method === 'HEAD' ? undefined : bytes);
      return;
    }
    const assets = { '/': 'preview.html', '/preview.css': 'preview.css', '/preview.mjs': 'preview.mjs', '/caption.mjs': 'caption.mjs' };
    const asset = Object.hasOwn(assets, pathname) && assets[pathname];
    if (asset) {
      const content = await readFile(new URL(asset, import.meta.url));
      res.writeHead(200, { 'Content-Type': asset.endsWith('.html') ? 'text/html; charset=utf-8' : asset.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8' })
        .end(req.method === 'HEAD' ? undefined : content);
      return;
    }
    const version = pathname.match(/^\/video\/([1-9]\d*)$/)?.[1];
    if (!version || !Number.isSafeInteger(Number(version))) { res.writeHead(404).end(); return; }
    const manifest = await loadCachedPackage(cache, Number(version));
    const mime = manifest.video.mimeType ?? 'video/webm';
    const video = join(cache, version, ografVideoFilename(mime));
    const { size } = await stat(video);
    if (size !== manifest.video.bytes) { res.writeHead(409).end(); return; }
    let start = 0;
    let end = size - 1;
    const headers = { 'Content-Type': mime, 'Accept-Ranges': 'bytes' };
    if (req.headers.range) {
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
      if (range) {
        start = Number(range[1]);
        end = range[2] ? Math.min(Number(range[2]), end) : end;
      }
      if (!range || start > end) { res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end(); return; }
      headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
    }
    res.writeHead(req.headers.range ? 206 : 200, { ...headers, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') { res.end(); return; }
    const stream = createReadStream(video, { start, end });
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }


  const server = createServer((req, res) => {
    serve(req, res).catch(error => {
      if (res.headersSent) res.destroy();
      else res.writeHead(error.code === 'ENOENT' ? 404 : 500).end();
    });
  });
  await new Promise((ready, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      ready();
    });
  });
  console.log('Preview: http://127.0.0.1:' + port);
  // Open the copied cache immediately, even if the package source is temporarily slow.
  if (source) void sync();
  else console.log('Cached-only preview; source is not accessed.');
  const timer = source ? setInterval(sync, 1000).unref() : null;
  return () => {
    if (timer) clearInterval(timer);
    server.close();
    server.closeAllConnections();
  };
}

if (process.argv[1] && relative(fileURLToPath(import.meta.url), process.argv[1]) === '') {
  const [, , source, cache, ograf, argumentPort] = process.argv;
  if (!source || !cache || !ograf) {
    console.error('Usage: node scripts/graphics-lab/server.mjs <source-dir> <cache-dir> <installed-ograf-demo-dir> [port]');
    process.exitCode = 1;
  } else {
    await startGraphicsLab({
      source: resolve(source), cache: resolve(cache), ograf: resolve(ograf), port: Number(argumentPort ?? 4278),
    }).catch(error => { console.error(error.message); process.exitCode = 1; });
  }
}

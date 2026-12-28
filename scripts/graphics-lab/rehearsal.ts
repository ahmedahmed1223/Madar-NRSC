import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBundleFile, readPlayer, readRehearsal } from './rehearsalBundle';

type Asset = { mime: string; bytes: Buffer | string; policy?: string };
const script = (bytes: Buffer) => ({ mime: 'text/javascript; charset=utf-8', bytes });
const local = (file: string) => readFile(new URL(file, import.meta.url));
const prefix = () => '/' + randomUUID() + '/';

// The portable runtime already contains a production bundle of GraphicsCanvas.
// The source checkout builds the identical trusted code in memory. Never compile
// a path, document or script supplied by a rehearsal archive.
async function nativeFrame(packaged: boolean) {
  if (packaged) return local('rehearsalFrameNative.mjs');
  const builder = new URL('rehearsalFrameBuild.mjs', import.meta.url).href;
  const { buildNativeFrame } = await import(builder);
  return Buffer.from((await buildNativeFrame()).outputFiles[0].contents);
}

// Two transient loopback origins. Only exact, random paths already held in memory can be read.
// No file-system mapping, session, upload route, command channel or proxy.
async function origin(renderer: boolean) {
  const files = new Map<string, Asset>();
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), midi=()');
    if (req.headers.host !== host || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.writeHead(403).end();
      return;
    }
    const asset = files.get(req.url ?? '');
    if (!asset) { res.writeHead(404).end(); return; }
    if (renderer && req.headers.origin === 'null') res.setHeader('Access-Control-Allow-Origin', 'null');
    if (!renderer) res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', asset.policy ?? "default-src 'none'; frame-ancestors 'none'; sandbox");
    res.writeHead(200, { 'Content-Type': asset.mime }).end(req.method === 'HEAD' ? undefined : asset.bytes);
  });
  await new Promise<void>((ready, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); ready(); });
  });
  const host = '127.0.0.1:' + (server.address() as { port: number }).port;
  return {
    url: 'http://' + host, files,
    close() { server.close(); server.closeAllConnections(); files.clear(); },
  };
}

type Playlist = { archive: string; expected: string; bytes?: Buffer };
export const maxPlaylists = 8;

// Verify every ZIP before creating either loopback origin. The host supplies
// file paths, never the renderer. Cue indices are global within this session,
// even if the same story and layer occur in more than one playlist.
async function openPlaylists(inputs: Playlist[]) {
  if (inputs.length > maxPlaylists || new Set(inputs.map(item => item.expected.toLowerCase())).size !== inputs.length) {
    throw Error('playlist-count');
  }
  type Bundle = Awaited<ReturnType<typeof readBundleFile>>;
  const packages: Bundle['packages'] = new Map();
  const cues: Bundle['cues'] = [];
  const playlists = [];
  let remaining = 160 * 1024 * 1024;
  for (const { archive, expected, bytes } of inputs) {
    const bundle = bytes ? await readRehearsal(bytes, expected, false) : await readBundleFile(archive, expected);
    if (inputs.length > 1 && cues.length + bundle.cues.length > 5000) throw Error('playlist-size');
    for (const [name, design] of bundle.packages) {
      // A validated filename includes the exact SHA-256 of the design.
      if (packages.has(name)) continue;
      remaining -= design.size;
      if (remaining < 0 || packages.size >= 256) throw Error('playlist-size');
      packages.set(name, design);
    }
    playlists.push({ name: basename(archive), first: cues.length, count: bundle.cues.length });
    for (const cue of bundle.cues) cues.push(cue);
  }
  return { packages, cues, playlists };
}

export async function startRehearsal(archive: string, expected: string, playerPath: string,
  options: { output?: boolean; independentOutput?: boolean; requireDeviceStatus?: boolean; fontDirectory?: string; additional?: Playlist[]; bytes?: Buffer;
    chooseLayers?: (content: Awaited<ReturnType<typeof openPlaylists>>) => Promise<number[]> } = {}) {
  const { packages, cues, playlists } = await openPlaylists([{ archive, expected, bytes: options.bytes }, ...(options.additional ?? [])]);
  // An optional local host review happens after ZIP checks and before any UI,
  // renderer or output exists. Both windows receive the same fixed cue list.
  if (options.chooseLayers) {
    const layers = await options.chooseLayers({ packages, cues, playlists });
    if (!Array.isArray(layers) || layers.length !== cues.length ||
        cues.some((_, i) => !Number.isInteger(layers[i]) || layers[i] < 0 || layers[i] > 99)) throw Error('playlist-layers');
    cues.forEach((cue, i) => { cue.layer = layers[i]; });
  }
  const [player, frameScript, frameStyle, page, controls, style, labStyle] = await Promise.all([
    readPlayer(playerPath), local('rehearsalFrame.mjs'), local('rehearsalFrame.css'), local('rehearsal.html'),
    local('rehearsal.mjs'), local('rehearsal.css'), local('preview.css'),
  ]);
  const native = [...packages.values()].some(pkg => pkg.kind === 'madar')
    ? await nativeFrame(!!options.fontDirectory) : undefined;
  const ui = await origin(false);
  let renderer: Awaited<ReturnType<typeof origin>> | undefined;
  function close() { ui.close(); renderer?.close(); }
  try {
    renderer = await origin(true);
    const path = prefix();
    const frames = new Map<string, string>();
    for (const [file, pkg] of packages) {
      const base = prefix();
      const domain = renderer.url + base;
      frames.set(file, domain);
      // No allow-same-origin. Each frame has an opaque origin and may only load its own resources.
      const sandbox = "sandbox allow-scripts; default-src 'none'; base-uri 'none'; form-action 'none'; " +
        'frame-ancestors ' + ui.url + '; ';
      renderer.files.set(base + 'frame.css', { mime: 'text/css', bytes: frameStyle });
      if (pkg.kind === 'madar') {
        const policy = sandbox + 'script-src ' + domain + 'frame.mjs; connect-src ' + domain + 'template.json; ' +
          'style-src ' + domain + "frame.css 'unsafe-inline'; img-src data:";
        renderer.files.set(base, { mime: 'text/html; charset=utf-8', policy,
          bytes: '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="frame.css">' +
            '<body data-kind="madar" data-host="' + ui.url + '">' +
            '<div id="stage"></div><script type="module" src="frame.mjs"></script>' });
        renderer.files.set(base + 'frame.mjs', script(native!));
        renderer.files.set(base + 'template.json', { mime: 'application/json',
          bytes: JSON.stringify({ document: pkg.document, fields: pkg.fields }) });
        continue;
      }
      const policy = sandbox + 'script-src ' + domain + '; connect-src ' + domain +
        '; style-src ' + domain + " 'unsafe-inline'; img-src " + domain + ' data: blob:; font-src ' +
        domain + ' data:; media-src ' + domain + ' blob:';
      renderer.files.set(base, { mime: 'text/html; charset=utf-8', policy,
        bytes: '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="frame.css">' +
          '<body data-host="' + ui.url + '" data-manifest="' + pkg.manifest + '">' +
          '<div id="stage"></div><script type="module" src="frame.mjs"></script>' });
      renderer.files.set(base + 'frame.mjs', script(frameScript));
      renderer.files.set(base + 'ograf-player.js', script(player));
      for (const [name, resource] of pkg.files) renderer.files.set(base + name, resource);
    }
    const designs = Object.fromEntries([...packages].map(([file, pkg]) =>
      [file, { name: pkg.name, fields: pkg.fields, stepCount: pkg.stepCount, kind: pkg.kind,
        catalog: 'catalog' in pkg ? pkg.catalog : undefined, tools: 'tools' in pkg ? pkg.tools : undefined }]));
    ui.files.set(path + 'rundown.json', { mime: 'application/json', bytes: JSON.stringify({
      output: options.output === true, independentOutput: options.output === true && options.independentOutput === true,
      requireDeviceStatus: options.requireDeviceStatus === true,
      designs, playlists, cues: cues.map(cue => ({ ...cue, frame: frames.get(cue.file) })),
    }) });
    ui.files.set(path, { bytes: page, mime: 'text/html; charset=utf-8',
      policy: "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; " +
        "style-src 'self'; script-src 'self'; font-src 'self'; connect-src 'self'; frame-src " + renderer.url });
    ui.files.set(path + 'rehearsal.mjs', script(controls));
    ui.files.set(path + 'operatorStates.mjs', script(await local('operatorStates.mjs')));
    ui.files.set(path + 'operatorTable.mjs', script(await local('operatorTable.mjs')));
    ui.files.set(path + 'layout.mjs', script(await local('layout.mjs')));
    ui.files.set(path + 'rehearsal.css', { mime: 'text/css', bytes: style });
    ui.files.set(path + 'preview.css', { mime: 'text/css', bytes: labStyle });
    let outputUrl: string | undefined;
    if (options.output === true) {
      outputUrl = ui.url + path + 'output.html';
      ui.files.set(path + 'output.html', { ...ui.files.get(path)!, bytes: await local('rehearsalOutput.html') });
      for (const name of ['rehearsalChannel.mjs', 'rehearsalOutput.mjs', 'rehearsalStage.mjs']) {
        ui.files.set(path + name, script(await local(name)));
      }
    }
    for (const weight of [400, 700]) {
      const name = 'ibm-plex-arabic-' + weight + '.woff2';
      const font = options.fontDirectory ? join(options.fontDirectory, name) :
        new URL(import.meta.resolve('@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-arabic-' + weight + '-normal.woff2'));
      ui.files.set('/fonts/' + name, { mime: 'font/woff2', bytes: await readFile(font) });
    }
    return { url: ui.url + path, outputUrl, rendererOrigin: renderer.url, close, playlists, cues, designs };
  } catch (error) { close(); throw error; }
}

if (process.argv[1] && !relative(fileURLToPath(import.meta.url), process.argv[1])) {
  if (process.argv.length !== 5) {
    console.error('Usage: node --import tsx scripts/graphics-lab/rehearsal.ts <madar-rehearsal.zip> <expected SHA-256> <ograf-player.js>');
    process.exitCode = 1;
  } else {
    startRehearsal(process.argv[2], process.argv[3], process.argv[4]).then(({ url, close }) => {
      console.log('Local rehearsal only. Open this private link on this computer. Press Ctrl+C to stop.\n' + url);
      for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, close);
    }).catch(error => {
      console.error('Cannot open rehearsal. Verify the archive, SHA-256 and pinned player.', error.message.slice(0, 160));
      process.exitCode = 1;
    });
  }
}

// Main-process only. A renderer can retain an opaque URL, never supply a filesystem path.
import { randomUUID } from 'node:crypto';
import { open, readFile, realpath, rename, stat, unlink } from 'node:fs/promises';
import { basename, extname, isAbsolute } from 'node:path';
import { Readable } from 'node:stream';

const types = new Map(Object.entries({
  mp4:'video/mp4', m4v:'video/mp4', mov:'video/quicktime', webm:'video/webm', mkv:'video/x-matroska', ogv:'video/ogg',
  mxf:'video/mxf', mpg:'video/mpeg', mpeg:'video/mpeg', ts:'video/mp2t', mts:'video/mp2t', m2ts:'video/mp2t',
  avi:'video/x-msvideo', vob:'video/mpeg', flv:'video/x-flv', m2v:'video/mpeg', wmv:'video/x-ms-wmv', dv:'video/dv', m2t:'video/mp2t',
  mp3:'audio/mpeg', m4a:'audio/mp4', wav:'audio/wav', aac:'audio/aac', ogg:'audio/ogg', oga:'audio/ogg',
  opus:'audio/ogg', flac:'audio/flac', weba:'audio/webm',
  aiff:'audio/aiff', aif:'audio/aiff', wma:'audio/x-ms-wma', ac3:'audio/ac3',
  png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', webp:'image/webp', gif:'image/gif', avif:'image/avif', bmp:'image/bmp',
}));
export const extensions = [...types.keys()];
export const origin = 'madar-playout://app/';
const mediaId = /^madar-playout:\/\/app\/media\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const mime = file => types.get(extname(file).slice(1).toLowerCase());
const kindOf = file => file && mime(file)?.split('/')[0];
const maxState = 8 * 1024 * 1024;
const maxFiles = 10000;
export function localFile(file) {
  if (typeof file !== 'string' || !isAbsolute(file) || /[\u0000-\u001f]/.test(file) || !mime(file)) return false;
  // Reject UNC shares, device namespaces and alternate data streams.
  return process.platform === 'win32' ? /^[a-z]:[\\/][^:]+$/i.test(file) : /^\/[^/]/.test(file);
}
async function chosenFile(file) {
  if (!localFile(file)) return;
  try {
    const resolved = await realpath(file);
    if (!localFile(resolved) || mime(resolved) !== mime(file)) return;
    const info = await stat(resolved);
    if (info.isFile() && info.size > 0) return resolved;
  } catch { /* Offline media remains linked by ID for later checks. */ }
}
function referenced(state) {
  if (state?.version !== 1 || !Array.isArray(state.lists) || typeof state.activeId !== 'string' ||
      !state.lists.some(list=>list?.id === state.activeId)) throw Error('Invalid playlist');
  const files = new Set();
  function keep(src) {
    if (src == null || src === '') return;
    if (typeof src !== 'string' || !mediaId.test(src)) throw Error('Unrecognized media ID');
    files.add(src);
  }
  keep(state.bedSrc);
  keep(state.overlay?.logo);
  for (const list of state.lists) {
    if (!Array.isArray(list?.rows)) throw Error('Invalid rows');
    for (const row of list.rows) keep(row.src);
  }
  return files;
}
async function atomicWrite(file, data) {
  const temp = file + '.' + randomUUID() + '.tmp';
  const handle = await open(temp, 'wx', 0o600);
  try {
    try { await handle.writeFile(data); await handle.sync(); }
    finally { await handle.close(); }
    await rename(temp, file);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}
export async function createLibrary(file, storage) {
  // Store one atomic snapshot. Windows safeStorage protects the path table; never send it over IPC.
  let state = null, writes = Promise.resolve(), damaged = false;
  const paths = new Map(), urls = new Map();
  function remember(src, path) {
    paths.set(src, path);
    urls.set(path, src);
  }
  let found = false;
  try {
    const info = await stat(file);
    found = true;
    if (info.size > 32 * 1024 * 1024) throw Error('Invalid local snapshot');
    const doc = JSON.parse(await readFile(file, 'utf8'));
    const selected = referenced(doc.state);
    const pairs = JSON.parse(storage.decryptString(Buffer.from(doc.paths, 'base64')));
    if (!Array.isArray(pairs) || pairs.length > maxFiles) throw Error('Invalid library');
    for (const [src,path] of pairs) {
      if (!selected.has(src) || !localFile(path)) throw Error('Invalid link');
      remember(src,path);
    }
    if (selected.size !== paths.size) throw Error('Incomplete local snapshot');
    state = doc.state;
  } catch (error) {
    if (found || error.code !== 'ENOENT') {
      damaged = true;
      paths.clear();
      urls.clear();
    }
  }
  async function add(files) {
    const items = [];
    for (const file of files.slice(0,1000)) {
      const path = await chosenFile(file);
      if (!path) continue;
      let src = urls.get(path);
      if (!src && paths.size < maxFiles) {
        src = origin+'media/'+randomUUID();
        remember(src,path);
      }
      if (src) items.push({src,title:basename(path),kind:kindOf(path)});
    }
    return items;
  }
  async function load() {
    await writes;
    if (!state) return null;
    const copy = structuredClone(state);
    const available = new Map();
    for (const src of referenced(copy)) {
      const path = paths.get(src);
      available.set(src, !!path && await chosenFile(path) === path);
    }
    for (const list of copy.lists) {
      for (const row of list.rows) {
        if (!row.src) continue;
        if (!available.get(row.src)) row.missing = true;
        else delete row.missing;
      }
    }
    return copy;
  }
  function save(value) {
    writes = writes.then(async () => {
      if (damaged) return false; // Never overwrite an unreadable user file with an empty list.
      const json = JSON.stringify(value);
      if (Buffer.byteLength(json) > maxState) return false;
      const next = JSON.parse(json);
      const selected = referenced(next);
      const pairs = [];
      for (const src of selected) {
        if (!paths.has(src)) return false;
        pairs.push([src,paths.get(src)]);
      }
      const sealed = storage.encryptString(JSON.stringify(pairs)).toString('base64');
      const data = JSON.stringify({state:next,paths:sealed});
      if (Buffer.byteLength(data) > 32 * 1024 * 1024) return false;
      await atomicWrite(file,data);
      state = next;
      return true;
    }).catch(() => false);
    return writes;
  }
  return {add,load,save,readError:damaged,flush:()=>writes,kind:src=>kindOf(paths.get(src)),
    async checkedPath(src) {
      const path = paths.get(src);
      if (path && await chosenFile(path) === path) return path;
    }};
}

function segment(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!match || (!match[1] && !match[2])) return;
  const a = Number(match[1]), b = Number(match[2]);
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return;
  const start = match[1] ? a : Math.max(0,size-b);
  const end = match[1] && match[2] ? Math.min(b,size-1) : size-1;
  if (start <= end) return {start,end};
}

export async function mediaReply(request, library) {
  if (!['GET','HEAD'].includes(request.method)) return new Response(null,{status:405});
  const file = await library.checkedPath(request.url);
  if (!file) return new Response(null,{status:404});
  let handle;
  try {
    handle = await open(file,'r');
    const info = await handle.stat();
    if (!info.isFile() || !info.size) return new Response(null,{status:404});
    const range = request.headers.get('range');
    const part = range === null ? {start:0,end:info.size-1} : segment(range,info.size);
    const headers = {
      'Accept-Ranges':'bytes', 'Content-Type':mime(file),'X-Content-Type-Options':'nosniff',
      'Cache-Control':'no-store','Cross-Origin-Resource-Policy':'same-origin',
    };
    if (!part) return new Response(null,{status:416,headers:{...headers,'Content-Range':'bytes */'+info.size}});
    headers['Content-Length'] = String(part.end-part.start+1);
    if (range !== null) headers['Content-Range'] = 'bytes '+part.start+'-'+part.end+'/'+info.size;
    const init = {status:range === null ? 200 : 206,headers};
    if (request.method === 'HEAD') return new Response(null,init);
    const stream = handle.createReadStream({...part,autoClose:true,signal:request.signal});
    // Keep the web-stream queue small even for long, high-bitrate programmes.
    const response = new Response(Readable.toWeb(stream,{strategy:{highWaterMark:2}}),init);
    handle = undefined; // The stream now owns and closes the descriptor on EOF or cancellation.
    return response;
  } catch { return new Response(null,{status:404}); }
  finally { await handle?.close().catch(()=>{}); }
}

const short = value => typeof value === 'string' && value.length <= 2048;
const gain = value => Number.isFinite(value) && value >= 0 && value <= 1;
export function cleanCommand(cmd,library) {
  const type = cmd?.type;
  const validRow = row => short(row?.id) && !!row.id && short(row.title) && !!row.src &&
    library.kind(row.src) === row.kind && ['video','audio','image'].includes(row.kind) &&
    Number.isFinite(row.inSec) && row.inSec >= 0 && Number.isFinite(row.outSec) && row.outSec > row.inSec &&
    ['next','hold','loop','cue'].includes(row.end);
  // Keep an unlinked following item in its original position: the engine must
  // report the gap and hold there instead of silently skipping to another story.
  const validateRows = rows => Array.isArray(rows) && rows.length <= maxFiles &&
    rows.every(row=>validRow(row) || (row?.src === '' && short(row.id) && !!row.id));
  switch (type) {
    case 'clearCue': case 'pause': case 'resume': case 'stop': return {type};
    case 'mute': return typeof cmd.value === 'boolean' ? {type,value:cmd.value} : null;
    case 'autoTake': return typeof cmd.enabled === 'boolean' && short(cmd.cueToken) && cmd.cueToken
      ? {type,enabled:cmd.enabled,cueToken:cmd.cueToken} : null;
    case 'take': return short(cmd.id) && cmd.id && short(cmd.cueToken) && cmd.cueToken
      ? {type,id:cmd.id,cueToken:cmd.cueToken} : null;
    case 'following': return validateRows(cmd.rows) ? {type,rows:cmd.rows} : null;
    case 'switch': case 'cue':
      return validRow(cmd.row) && validateRows(cmd.following) ? {
        type,row:cmd.row,following:cmd.following,...(type==='switch' && cmd.protect===true ? {protect:true} : {}),
      } : null;
    case 'mix': return gain(cmd.mainGain) && gain(cmd.bedGain) ? {type,mainGain:cmd.mainGain,bedGain:cmd.bedGain} : null;
    case 'bed': return cmd.src === '' || library.kind(cmd.src) === 'audio' ? {type,src:cmd.src} : null;
    case 'overlay': {
      const {title,subtitle,logo,visible} = cmd;
      return short(title) && short(subtitle) && typeof visible === 'boolean' &&
        (logo === '' || library.kind(logo) === 'image') ? {type,title,subtitle,logo,visible} : null;
    }
    default: return null;
  }
}

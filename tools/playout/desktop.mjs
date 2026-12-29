// Main-process only. A renderer can retain an opaque URL, never supply a filesystem path.
import { randomUUID } from 'node:crypto';
import { open, readFile, realpath, rename, stat, unlink } from 'node:fs/promises';
import { basename, extname, isAbsolute, win32 } from 'node:path';
import { Readable } from 'node:stream';
import {normalizeScene,sceneSources} from './mixScene.mjs';
import {transition} from './mixTransition.mjs';
import {cleanMixCommand} from './mixEngine.mjs';
import {cleanAudioCommand} from './mixAudio.mjs';
import { validScale } from './model.mjs';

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
const mediaFs = {windows:process.platform === 'win32',realpath,stat};
export function localFile(file, windows = mediaFs.windows) {
  if (typeof file !== 'string' || /[\u0000-\u001f]/.test(file) || !mime(file)) return false;
  // Only operator-selected drive letters, never raw UNC, device names or alternate streams.
  return windows ? /^[a-z]:[\\/][^:]+$/i.test(file) : isAbsolute(file) && /^\/[^/]/.test(file);
}
function shareRoot(value) {
  return typeof value === 'string' && /^\\\\[^\\/:?*"<>\u0000-\u001f|]+\\[^\\/:?*"<>\u0000-\u001f|]+(?:\\[^\\/:?*"<>\u0000-\u001f|]+)*$/.test(value)
    && value.slice(2).split('\\').every(part=>!/[. ]$/.test(part));
}
async function chosenFile(file, fs) {
  if (!localFile(file,fs.windows)) return;
  try {
    const resolved = await fs.realpath(file);
    if (mime(resolved) !== mime(file)) return;
    let path = resolved, share;
    if (fs.windows && resolved.startsWith('\\\\')) {
      // Windows expands a mapped drive in realpath(). Check the drive itself
      // before accepting that expansion. A junction into a share is not a mapping.
      path = win32.normalize(file);
      const root = win32.parse(path).root;
      share = (await fs.realpath(root)).replace(/\\+$/, '');
      if (!shareRoot(share) || win32.join(share,path.slice(root.length)).toLowerCase() !== resolved.toLowerCase()) return;
    } else if (!localFile(resolved,fs.windows)) return;
    const info = await fs.stat(path);
    if (info.isFile() && info.size > 0) return {path,share};
  } catch { /* Offline media remains linked by ID for later checks. */ }
}
function referenced(state,includeOriginals=true) {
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
    for (const row of list.rows) {
      keep(row.src);
      if (includeOriginals) keep(row.originalSrc);
    }
  }
  return files;
}
export async function atomicWrite(file, data) {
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
export function decodeSnapshot(text, storage, windows = mediaFs.windows) {
  if (Buffer.byteLength(text) > 32 * 1024 * 1024) throw Error('Invalid local snapshot');
  const doc = JSON.parse(text);
  const selected = referenced(doc.state);
  const pairs = JSON.parse(storage.decryptString(Buffer.from(doc.paths, 'base64')));
  if (!Array.isArray(pairs) || pairs.length > maxFiles) throw Error('Invalid library');
  for (const [src,path,share] of pairs) {
    if (!selected.delete(src) || !localFile(path,windows) ||
        (share !== undefined && (!windows || !shareRoot(share)))) throw Error('Invalid link');
  }
  if (selected.size) throw Error('Incomplete local snapshot');
  return { state:doc.state, pairs };
}
export async function createLibrary(file, storage, fs = mediaFs, write = atomicWrite) {
  // Store one atomic snapshot. Windows safeStorage protects the path table; never send it over IPC.
  let state = null, writes = Promise.resolve(), damaged = false;
  const paths = new Map(), urls = new Map();
  const fileNameOf = fs.windows ? win32.basename : basename;
  const key = ({path,share}) => (share || '') + '\0' + path;
  function remember(src, link) {
    paths.set(src, link);
    urls.set(key(link), src);
  }
  async function checkedPath(src) {
    const link = paths.get(src);
    if (!link) return;
    const current = await chosenFile(link.path, fs);
    // A remapped letter must not play a different station's identically named file.
    if (current && key(current) === key(link)) return link.path;
  }
  // The renderer can identify a saved playlist row, never a path or media URL.
  let revealing=false;
  async function reveal(listId,rowId,show) {
    const valid=id=>typeof id==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
    if (!valid(listId) || !valid(rowId)) return 'stale';
    if (revealing) return 'busy';
    const target=()=>{
      if (state?.activeId!==listId) return;
      const item=state.lists.find(list=>list.id===listId)?.rows.find(row=>row.id===rowId);
      return item?.originalSrc || item?.src;
    };
    let timer;
    revealing=true;
    try {
      if (await writes===false) return 'stale';
      const src=target();
      if (!src || !paths.has(src)) return 'stale';
      // A late filesystem result must not open Explorer after the operator has timed out.
      const path=await Promise.race([checkedPath(src),
        new Promise(resolve=>{timer=setTimeout(resolve,fs.restoreTimeout ?? 4000);})]);
      if (!path) return paths.get(src).share ? 'offline' : 'missing';
      if (await writes===false || target()!==src) return 'stale';
      show(path);
      return 'shown';
    } catch { return 'failed'; }
    finally { clearTimeout(timer); revealing=false; }
  }
  let found = false;
  try {
    const info = await stat(file);
    found = true;
    if (info.size > 32 * 1024 * 1024) throw Error('Invalid local snapshot');
    const saved = decodeSnapshot(await readFile(file, 'utf8'), storage, fs.windows);
    for (const [src,path,share] of saved.pairs) remember(src,{path,share});
    state = saved.state;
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
      const link = await chosenFile(file,fs);
      if (!link) continue;
      let src = urls.get(key(link));
      if (!src && paths.size < maxFiles) {
        src = origin+'media/'+randomUUID();
        remember(src,link);
      }
      if (src) {
        const fileName=fileNameOf(link.path);
        items.push({src,title:fileName,fileName,kind:kindOf(link.path)});
      }
    }
    return items;
  }
  async function load() {
    await writes;
    if (!state) return null;
    const copy = structuredClone(state);
    const available = new Map();
    const mapped = [];
    // An offline original should never block a prepared local playback copy.
    for (const src of referenced(copy,false)) {
      if (paths.get(src)?.share) mapped.push(src);
      else available.set(src, !!await checkedPath(src));
    }
    // Don't let an offline SMB share block opening local lists. Limit outstanding
    // calls so the native filesystem pool remains available for local playback.
    if (mapped.length) {
      let index = 0, done = false, timer;
      async function checkNext() {
        while (!done && index < mapped.length) {
          const src = mapped[index++];
          available.set(src, !!await checkedPath(src));
        }
      }
      try {
        await Promise.race([
          Promise.all([checkNext(),checkNext()]),
          new Promise(resolve=>{ timer = setTimeout(resolve,fs.restoreTimeout ?? 4000); }),
        ]);
      } finally { done = true; clearTimeout(timer); }
    }
    for (const list of copy.lists) {
      for (const row of list.rows) {
        // A broken optional setting must not block recovery of the playlist.
        if (row.transition && !transition(row.transition)) delete row.transition;
        if (!validScale(row)) {
          delete row.scaleMode;
          delete row.scalePercent;
        }
        if (!row.src) continue;
        // Legacy titles may still equal the basename. Capture it before the first edit.
        if (!row.fileName && !row.digest) row.fileName=fileNameOf(paths.get(row.src).path);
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
        const {path,share} = paths.get(src);
        pairs.push(share ? [src,path,share] : [src,path]);
      }
      const sealed = storage.encryptString(JSON.stringify(pairs)).toString('base64');
      const data = JSON.stringify({state:next,paths:sealed});
      if (Buffer.byteLength(data) > 32 * 1024 * 1024) return false;
      await write(file,data);
      state = next;
      return true;
    }).catch(() => false);
    return writes;
  }
  return {add,load,save,reveal,readError:damaged,flush:()=>writes,kind:src=>kindOf(paths.get(src)?.path),checkedPath};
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
function transportRow(row) {
  if (!Object.hasOwn(row,'notes')) return row;
  const {notes, ...rest} = row;
  return rest;
}
export function cleanCommand(cmd,library) {
  const type = cmd?.type;
  const validRow = row => short(row?.id) && !!row.id && short(row.title) && !!row.src &&
    library.kind(row.src) === row.kind && ['video','audio','image'].includes(row.kind) &&
    Number.isFinite(row.inSec) && row.inSec >= 0 && Number.isFinite(row.outSec) && row.outSec > row.inSec &&
    ['next','hold','loop','cue'].includes(row.end);
  // Keep an unlinked following item in its original position: the engine must
  // report the gap and hold there instead of silently skipping to another story.
  const rangeId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(value);
  function validateRows(rows, first) {
    if (!Array.isArray(rows) || rows.length > maxFiles) return false;
    const groups = new Set(), members = new Set();
    let group, index, scheduled = false;
    // Validate a complete, contiguous pass before replacing anything in the
    // engine. Later passes and effective end actions are engine-owned.
    for (let i=first ? -1 : 0; i<rows.length; i++) {
      const row = i < 0 ? first : rows[i];
      if (!row || !validScale(row) || (row.transition!==undefined && !transition(row.transition))) return false;
      if(row.scene!==undefined) {
        const scene=normalizeScene(row.scene);
        if(!scene || !sceneSources(scene).includes('program'))return false;
      }
      const usable = validRow(row);
      if (!usable && !(row?.src === '' && short(row.id) && row.id)) return false;
      if (row.scheduledId !== undefined) scheduled = true;
      const marker = row.range;
      if (!group && marker === undefined) continue;
      if (!usable || row.disabled || row.missing || row.error || !marker || marker.pass !== 1) return false;
      if (!group) {
        if (!rangeId(marker.id) || groups.has(marker.id) ||
            !Number.isInteger(marker.size) || marker.size < 2 || marker.size > 500 ||
            !Number.isInteger(marker.count) || marker.count < 0 || marker.count > 999) return false;
        groups.add(marker.id);
        group = marker;
        index = 0;
      }
      if (marker.id !== group.id || marker.size !== group.size || marker.count !== group.count ||
          marker.index !== index || members.has(row.id)) return false;
      members.add(row.id);
      const last = ++index === group.size;
      if (row.end !== 'next' && !(last && row.end === 'hold')) return false;
      if (last) group = undefined;
    }
    return !group && !(scheduled && groups.size);
  }
  switch (type) {
    case 'sceneTake':case 'sceneFader':return cleanMixCommand(cmd);
    case 'audioDesk':return cleanAudioCommand(cmd);
    case 'clearCue': case 'pause': case 'resume': case 'stop': return {type};
    case 'exitRange': return rangeId(cmd.id) && Number.isSafeInteger(cmd.pass) && cmd.pass > 0
      ? {type,id:cmd.id,pass:cmd.pass} : null;
    case 'trimLive': {
      const {id,take,expectedOut,outSec,requestId} = cmd;
      return short(id) && id.trim() && short(requestId) && requestId.trim() &&
        Number.isSafeInteger(take) && take > 0 && Number.isFinite(expectedOut) && expectedOut > 0 &&
        Number.isFinite(outSec) && outSec > 0 ? {type,id,take,expectedOut,outSec,requestId} : null;
    }
    case 'mute': return typeof cmd.value === 'boolean' ? {type,value:cmd.value} : null;
    case 'autoTake': return typeof cmd.enabled === 'boolean' && short(cmd.cueToken) && cmd.cueToken
      ? {type,enabled:cmd.enabled,cueToken:cmd.cueToken} : null;
    case 'take': return short(cmd.id) && cmd.id && short(cmd.cueToken) && cmd.cueToken
      ? {type,id:cmd.id,cueToken:cmd.cueToken} : null;
    case 'following': return validateRows(cmd.rows) ? {type,rows:cmd.rows.map(transportRow)} : null;
    case 'switch': case 'cue':
      return validRow(cmd.row) && validateRows(cmd.following,cmd.row) ? {
        type,row:transportRow(cmd.row),following:cmd.following.map(transportRow),
        ...(type==='cue' && cmd.manualTake===true ? {manualTake:true} : {}),
        // The scheduler supplies a policy even for unprotected cuts. Manual
        // switches omit it. Keep that distinction for the engine's trim guard.
        ...(type==='switch' && typeof cmd.protect==='boolean' ? {protect:cmd.protect} : {}),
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

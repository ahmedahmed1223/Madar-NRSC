import {normalizeScene} from './mixScene.mjs';
import {transition,overlap} from './mixTransition.mjs';
export const freshList = (title, rows = []) => ({ id: crypto.randomUUID(), title, rows });
export function freshState() {
  const list = freshList('قائمة التشغيل 1');
  list.defaultName = true;
  return {
    version: 1,
    activeId: list.id,
    lists: [list],
    events: [],
    log: [],
    overlay: { title: '', subtitle: '', logo: '' },
    bedSrc: '',
  };
}
export const length = (r) => r.outSec - r.inSec;
export function playable(row) {
  return !!(
    row?.src &&
    row.disabled !== true &&
    !row.error &&
    !row.missing &&
    [row.duration, row.inSec, row.outSec].every(Number.isFinite) &&
    length(row) > 0 &&
    row.inSec >= 0 &&
    row.outSec <= row.duration
  );
}
// The transport sends several snapshots per second, including when idle.
// Do not allocate a flattened copy of every playlist for each ID lookup.
export function findRow(state,id) {
  if (id==null) return;
  for (const list of state.lists) {
    const row=list.rows.find(r=>r.id===id);
    if (row) return row;
  }
}
// Mirror the newsroom entity ID format. Never use a local row UUID or a title
// to infer what the presenter and graphics operator have open.
const entityId = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
export function studioIdentity(showId, storyId) {
  if (entityId(showId) && entityId(storyId)) return { showId, storyId };
}
const scaleModes = new Set(['fit','fill','native','stretch']);
export function validScale({kind,scaleMode,scalePercent}) {
  if (scaleMode === undefined && scalePercent === undefined) return true;
  return (kind === undefined || kind === 'image' || kind === 'video') &&
    (scaleMode === undefined || scaleModes.has(scaleMode)) &&
    (scalePercent === undefined || (Number.isInteger(scalePercent) && scalePercent >= 10 && scalePercent <= 400));
}
// PVW and PGM share one HD coordinate system. The frame clips any overflow.
export function frameRect(width, height, row) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const {scaleMode = 'fit', scalePercent = 100} = row && validScale(row) ? row : {};
  let w = width, h = height;
  if (scaleMode === 'stretch') {
    w = 1920;
    h = 1080;
  } else if (scaleMode !== 'native') {
    const ratio = (scaleMode === 'fill' ? Math.max : Math.min)(1920 / width, 1080 / height);
    w *= ratio;
    h *= ratio;
  }
  w *= scalePercent / 100;
  h *= scalePercent / 100;
  return {x:(1920 - w) / 2, y:(1080 - h) / 2, w, h};
}
export function clip(r) {
  const { id, title, src, kind, inSec, outSec, end } = r;
  const sync = r.source
    ? r.source.kind === 'bulletin' && studioIdentity(r.source.id, r.source.itemId)
    : studioIdentity(r.sync?.showId, r.sync?.storyId);
  const item = { id, title, src, kind, inSec, outSec, end, ...(sync && { sync }), ...(r.avi && {avi:r.avi}) };
  if (r.scene) item.scene=normalizeScene(r.scene);
  if (r.transition && transition(r.transition)) item.transition=transition(r.transition);
  if (validScale(r)) {
    if (r.scaleMode !== undefined) item.scaleMode = r.scaleMode;
    if (r.scalePercent !== undefined) item.scalePercent = r.scalePercent;
  }
  return item;
}
// Group membership is stored once by row ID. The transport receives a single
// pass and never duplicates media, even for an unbounded loop.
export function loopIndex(list, rows=list.rows) {
  const map=new Map();
  if (list.loops===undefined) return map;
  if (!Array.isArray(list.loops)) return null;
  if (!list.loops.length) return map;
  const positions=new Map(rows.map((item,i)=>[item.id,i]));
  const known=new Set();
  for (const loop of list.loops) {
    if (!loop || typeof loop.id!=='string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(loop.id) ||
      known.has(loop.id) || !Number.isInteger(loop.count) || loop.count<0 || loop.count>999 ||
      !['hold','next'].includes(loop.after) || !Array.isArray(loop.rowIds) ||
      loop.rowIds.length<2 || loop.rowIds.length>500) return null;
    known.add(loop.id);
    const first=positions.get(loop.rowIds[0]);
    for (const [index,id] of loop.rowIds.entries()) {
      if (map.has(id) || positions.get(id)!==first+index) return null;
      map.set(id,{loop,index,first});
    }
  }
  return map;
}
export function loopLength(loop,rows) {
  const ids=new Set(loop.rowIds);
  const pass=rows.filter(r=>ids.has(r.id));
  return pass.reduce((sum,r,i)=>sum+length(r)-overlap(pass[i-1],r),0);
}
// Don't skip missing stories. Reaching a gap must stop automation.
export function block(list, id) {
  const start = list.rows.findIndex((r) => r.id === id);
  const result = [];
  const loops=loopIndex(list);
  if (!loops || loops.get(id)?.index>0) return [];
  for (let i = start; i >= 0 && i < list.rows.length; i++) {
    const row = list.rows[i];
    const range=loops.get(row.id);
    if (range) {
      const {loop}=range, size=loop.rowIds.length;
      const items=list.rows.slice(i,i+size);
      if (!items.every(playable)) break;
      items.forEach((item,index)=>result.push({...clip(item),
        end:index===size-1 ? loop.after : 'next',
        range:{id:loop.id,index,size,count:loop.count,pass:1}}));
      i+=size-1;
      continue;
    }
    if (i !== start && row.disabled === true) continue;
    if (!playable(row)) break;
    result.push(clip(row));
  }
  return result;
}
// Pinned ranges record opaque library handles and marks, never paths. Legacy
// events intentionally resolve the current playlist again when it is armed.
export function scheduleSelection(list, scope, rowId, lastId) {
  const event = { listId: list.id, scope, rowId };
  if (scope === 'playlist') return event;
  const start = list.rows.findIndex(r => r.id === rowId);
  const last = scope === 'single' ? start : list.rows.findIndex(r => r.id === lastId);
  const chosen = start < 0 || last < start ? [] : list.rows.slice(start, last + 1);
  return { ...event, rowIds: chosen.map(r => r.id), cuts: chosen.map(r =>
    r.disabled === true ? [r.src, r.inSec, r.outSec, true] : [r.src, r.inSec, r.outSec]) };
}
export function scheduledItems(list, event) {
  const stale = { error: 'stale' };
  if (!list || event.listId !== list.id || !event.rowId) return stale;
  const start = list.rows.findIndex(r => r.id === event.rowId);
  if (start < 0) return stale;
  if (event.scope === undefined || event.scope === 'playlist') {
    const rows = block(list, event.rowId);
    if (!rows.length || (rows.at(-1).end === 'next' &&
        rows.length < list.rows.slice(start).filter(r => r.disabled !== true).length)) return { error: 'gap' };
    if (rows.length > 500) return { error: 'limit' };
    if (rows.some(r => r.end === 'cue')) return { error: 'cue' };
    return { rows, start };
  }
  const { rowIds, cuts, scope } = event;
  if (!['single', 'range'].includes(scope) || !Array.isArray(rowIds) || !Array.isArray(cuts) ||
      cuts.length !== rowIds.length || !event.id) return stale;
  if (scope === 'range' && rowIds.length < 2) return { error: 'range' };
  if (scope === 'single' && rowIds.length !== 1) return stale;
  if (rowIds.length > 500) return { error: 'limit' };
  if (new Set(rowIds).size !== rowIds.length) return stale;
  const rows = [];
  for (let i = 0; i < rowIds.length; i++) {
    const r = list.rows[start + i], cut = cuts[i];
    if (!r || r.id !== rowIds[i]) return stale;
    if (!cut || cut[0] !== r.src || cut[1] !== r.inSec || cut[2] !== r.outSec) return stale;
    if ((cut[3] === true) !== (r.disabled === true)) return stale;
    if (r.disabled === true && i > 0 && i < rowIds.length - 1) continue;
    if (!playable(r)) return { error: 'gap' };
    rows.push({ ...clip(r), end: i === rowIds.length - 1 ? 'hold' : 'next', scheduledId: event.id });
  }
  return { rows, start };
}
export function slot(row, info, cache) {
  const duration = info.duration;
  const prepared=cache?.action==='prepare';
  const retain = row.src === info.src && Number.isFinite(row.inSec) && Number.isFinite(row.outSec) &&
    row.inSec >= 0 && row.inSec < row.outSec && row.outSec <= duration;
  return {
    ...row,
    ...info,
    // Relinking in place uses Object.assign, so explicitly clear old visual settings.
    ...(info.kind === 'audio' && (row.scaleMode !== undefined || row.scalePercent !== undefined) &&
      {scaleMode:undefined, scalePercent:undefined}),
    // Keep the first source through repeated transcodes. A manual relink replaces it.
    fileName: prepared ? row.fileName || row.mediaName || row.title : cache ? row.mediaName : info.title,
    originalSrc: prepared ? row.originalSrc || row.src : undefined,
    originalCached: prepared ? !!(row.originalCached || (row.digest && !row.originalSrc)) : cache?.action==='fetch',
    digest: cache?.digest,
    missing: false,
    error: info.error || '',
    id: row.id || crypto.randomUUID(),
    title: row.title || info.title,
    duration,
    inSec: retain ? row.inSec : 0,
    outSec: retain ? row.outSec : duration,
    end: row.end || 'hold',
  };
}
export function importedList(data, query) {
  const list = freshList(
    data.title,
    data.items.map((item) => ({
      id: crypto.randomUUID(),
      title: item.title,
      mediaName: item.mediaName,
      src: '',
      kind: item.kind,
      end: 'hold',
      duration: item.duration || 0,
      inSec: 0,
      outSec: item.duration || 0,
      downloadable: item.downloadable,
      source: { ...query, itemId: item.id, reference: item.reference },
    })),
  );
  list.source = query;
  return list;
}
export function duration(s, decimal = false) {
  const tenths = Math.max(0, Math.round((s || 0) * 10));
  const digits = (n) => String(n).padStart(2, '0');
  const sec = Math.floor(tenths / 10);
  return (
    (sec >= 3600 ? digits(Math.floor(sec / 3600)) + ':' : '') +
    digits(Math.floor(sec / 60) % 60) +
    ':' +
    digits(sec % 60) +
    (decimal ? '.' + (tenths % 10) : '')
  );
}
export const norm = (s) =>
  String(s)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[٠-٩۰-۹]/g, digit=>String(digit.charCodeAt(0) & 15))
    .replace(/[\u064b-\u065fـ]/g, '')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');

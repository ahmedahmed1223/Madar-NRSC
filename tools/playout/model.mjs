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
    !row.error &&
    !row.missing &&
    [row.duration, row.inSec, row.outSec].every(Number.isFinite) &&
    length(row) > 0 &&
    row.inSec >= 0 &&
    row.outSec <= row.duration
  );
}
export const findRow = (state, id) => state.lists.flatMap((l) => l.rows).find((r) => r.id === id);
// Mirror the newsroom entity ID format. Never use a local row UUID or a title
// to infer what the presenter and graphics operator have open.
const entityId = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
export function studioIdentity(showId, storyId) {
  if (entityId(showId) && entityId(storyId)) return { showId, storyId };
}
export function clip(r) {
  const { id, title, src, kind, inSec, outSec, end } = r;
  const sync = r.source
    ? r.source.kind === 'bulletin' && studioIdentity(r.source.id, r.source.itemId)
    : studioIdentity(r.sync?.showId, r.sync?.storyId);
  return { id, title, src, kind, inSec, outSec, end, ...(sync && { sync }) };
}
// Don't skip missing stories. Reaching a gap must stop automation.
export function block(list, id) {
  const start = list.rows.findIndex((r) => r.id === id);
  const result = [];
  for (let i = start; i >= 0 && i < list.rows.length && playable(list.rows[i]); i++) result.push(clip(list.rows[i]));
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
  return { ...event, rowIds: chosen.map(r => r.id), cuts: chosen.map(r => [r.src, r.inSec, r.outSec]) };
}
export function scheduledItems(list, event) {
  const stale = { error: 'stale' };
  if (!list || event.listId !== list.id || !event.rowId) return stale;
  const start = list.rows.findIndex(r => r.id === event.rowId);
  if (start < 0) return stale;
  if (event.scope === undefined || event.scope === 'playlist') {
    const rows = block(list, event.rowId);
    if (!rows.length || (rows.at(-1).end === 'next' && start + rows.length < list.rows.length)) return { error: 'gap' };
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
    if (!playable(r)) return { error: 'gap' };
    if (!cut || cut[0] !== r.src || cut[1] !== r.inSec || cut[2] !== r.outSec) return stale;
    rows.push({ ...clip(r), end: i === rowIds.length - 1 ? 'hold' : 'next', scheduledId: event.id });
  }
  return { rows, start };
}
export function slot(row, info) {
  const duration = info.duration;
  const same = row.src === info.src;
  return {
    ...row,
    ...info,
    missing: false,
    error: info.error || '',
    id: row.id || crypto.randomUUID(),
    title: row.title || info.title,
    duration,
    inSec: same && row.inSec < duration ? row.inSec : 0,
    outSec: same && row.outSec <= duration ? row.outSec : duration,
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
    .replace(/[\u064b-\u065fـ]/g, '')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');

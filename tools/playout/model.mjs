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
export function clip(r) {
  const { id, title, src, kind, inSec, outSec, end } = r;
  return { id, title, src, kind, inSec, outSec, end };
}
// Don't skip missing stories. Reaching a gap must stop automation.
export function block(list, id) {
  const start = list.rows.findIndex((r) => r.id === id);
  const result = [];
  for (let i = start; i >= 0 && i < list.rows.length && playable(list.rows[i]); i++) result.push(clip(list.rows[i]));
  return result;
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

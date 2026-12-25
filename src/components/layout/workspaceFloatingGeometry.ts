/** Local coordinates for movable Midone tools. No persisted preferences are modified here. */
export type FloatingArea = { left: number; top: number; right: number; bottom: number };
type Box = { x: number; y: number; width: number; height: number };
const margin = 4;
const visibleRect = (element: Element | null) => {
  if (!element || element.closest('[hidden]')) return null;
  const r = element.getBoundingClientRect();
  return r.width > 0 && r.height > 0 ? r : null;
};
export function workspaceFloatingArea(): FloatingArea {
  const content = visibleRect(document.querySelector('.app-scroll'));
  const header = visibleRect(document.querySelector('.workspace-topbar'));
  const navigation = visibleRect(document.querySelector('.workspace-mobile-nav'));
  const left = Math.max(0, content?.left ?? 0) + margin;
  const right = Math.min(innerWidth, content?.right ?? innerWidth) - margin;
  const top = Math.max(0, header?.bottom ?? 0) + margin;
  const bottom = Math.min(innerHeight - (innerWidth < 768 ? 72 : 0), navigation?.top ?? innerHeight) - margin;
  return { left, right: Math.max(left, right), top, bottom: Math.max(top, bottom) };
}
export function otherWorkspaceDocks(kind: 'assistant' | 'notes'): Box[] {
  const selector = kind === 'assistant'
    ? '.app-shell .pinned-notes-dock > button'
    : '.aiw-launcher-positioned, .aiw-launcher-dock-reset';
  return [...document.querySelectorAll(selector)].flatMap(node => {
    const r = visibleRect(node);
    return r ? [{ x: r.left, y: r.top, width: r.width, height: r.height }] : [];
  });
}
export function placeWorkspaceDock(box: Box, area: FloatingArea, others: Box[] = []): { x: number; y: number } {
  const clamp = (x: number, y: number) => ({
    x: Math.min(Math.max(area.left, x), Math.max(area.left, area.right - box.width)),
    y: Math.min(Math.max(area.top, y), Math.max(area.top, area.bottom - box.height)),
  });
  const initial = clamp(box.x, box.y);
  const overlaps = ({ x, y }: { x: number; y: number }) => others.some(other =>
    x < other.x + other.width + margin && x + box.width + margin > other.x &&
    y < other.y + other.height + margin && y + box.height + margin > other.y);
  if (!overlaps(initial)) return initial;
  const candidates = others.flatMap(other => [
    clamp(other.x - box.width - margin, initial.y), clamp(other.x + other.width + margin, initial.y),
    clamp(initial.x, other.y - box.height - margin), clamp(initial.x, other.y + other.height + margin),
  ]).filter(candidate => !overlaps(candidate));
  // Prefer the closest free location; a constrained viewport still keeps the tool within its safe area.
  return candidates.sort((a,b) => Math.hypot(a.x-initial.x,a.y-initial.y)-Math.hypot(b.x-initial.x,b.y-initial.y))[0] ?? initial;
}

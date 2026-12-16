import { useLayoutEffect, useRef, type RefObject } from 'react';

/** Reading positions belong to one authenticated workspace and live only while its tabs are open. */
export function useWorkspaceReadingPosition(container: RefObject<HTMLDivElement | null>, scope: string | null,
  screen: string, active: string | undefined, open: string[]) {
  const positions = useRef(new Map<string, number>());
  useLayoutEffect(() => { positions.current.clear(); }, [scope]);
  useLayoutEffect(() => {
    const node = container.current;
    if (!node) return;
    const saved = active && scope ? positions.current.get(active) ?? 0 : 0;
    const remember = () => { if (active && scope) positions.current.set(active, node.scrollTop); };
    node.scrollTop = saved;
    node.addEventListener('scroll', remember);
    // The destination may still be loading when the route changes.
    const body = node.querySelector('main');
    const resize = saved && body && node.scrollTop < saved ? new ResizeObserver(() => {
      node.scrollTop = saved;
      if (node.scrollTop >= saved) resize?.disconnect();
    }) : undefined;
    if (resize && body) resize.observe(body);
    const stop = () => resize?.disconnect();
    node.addEventListener('wheel', stop, { passive: true });
    node.addEventListener('touchstart', stop, { passive: true });
    const timer = resize && window.setTimeout(stop, 2000);
    return () => {
      stop();
      window.clearTimeout(timer);
      node.removeEventListener('scroll', remember);
      node.removeEventListener('wheel', stop);
      node.removeEventListener('touchstart', stop);
    };
  }, [container, scope, screen, active]);
  useLayoutEffect(() => {
    for (const key of positions.current.keys()) if (!open.includes(key) && key !== active) positions.current.delete(key);
  }, [open, active]);
}

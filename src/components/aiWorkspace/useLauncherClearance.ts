import { useLayoutEffect, useState } from 'react';

// The toolbar and the active screen mount independently (lazy routes). Register
// only critical controls, without watching the entire newsroom DOM for updates.
const zones = new Set<HTMLElement>();
const listeners = new Set<() => void>();
export function keepAssistantClear(node: HTMLElement | null) {
  if (!node) return;
  zones.add(node);
  listeners.forEach(update => update());
  return () => {
    zones.delete(node);
    listeners.forEach(update => update());
  };
}

type Point = { x: number; y: number };
export function useLauncherClearance(position: Point | null, reset: Point | null) {
  const [blocked, setBlocked] = useState(false);
  useLayoutEffect(() => {
    if (!position) {
      setBlocked(false);
      return;
    }
    let observer: IntersectionObserver | undefined;
    const update = () => {
      observer?.disconnect();
      observer = undefined;
      if (!zones.size || typeof IntersectionObserver === 'undefined') {
        setBlocked(zones.size > 0);
        return;
      }
      // Watch the requested footprint even when docked. Measuring the toolbar
      // icon instead would repeatedly move the button back over the filter.
      const left = Math.min(position.x, reset?.x ?? position.x);
      const top = Math.min(position.y, reset?.y ?? position.y);
      const right = Math.max(position.x + (window.innerWidth <= 760 ? 46 : 168), reset ? reset.x + 132 : 0);
      const bottom = Math.max(position.y + 52, reset ? reset.y + 44 : 0);
      const hits = new Set<Element>();
      observer = new IntersectionObserver((entries, source) => {
        if (observer !== source) return;
        for (const entry of entries) {
          if (entry.isIntersecting) hits.add(entry.target);
          else hits.delete(entry.target);
        }
        setBlocked(hits.size > 0);
      }, { rootMargin: `${-top}px ${right - window.innerWidth}px ${bottom - window.innerHeight}px ${-left}px` });
      for (const node of zones) observer.observe(node);
    };
    update();
    listeners.add(update);
    window.addEventListener('resize', update);
    return () => {
      listeners.delete(update);
      observer?.disconnect();
      observer = undefined;
      window.removeEventListener('resize', update);
    };
  }, [position?.x, position?.y, reset?.x, reset?.y]);
  return blocked;
}

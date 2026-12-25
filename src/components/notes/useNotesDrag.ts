import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from 'react';
import { otherWorkspaceDocks, placeWorkspaceDock, workspaceFloatingArea, type FloatingArea } from '../layout/workspaceFloatingGeometry';

type Point = { x: number; y: number };
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const margin = 12;
const top = 64;
const bottom = 80;

export function useNotesDrag(key: string, close: () => void, midone = false, trigger?: RefObject<HTMLButtonElement | null>) {
  const [position, setPosition] = useState<Point | null>(() => {
    try {
      const value = JSON.parse(localStorage.getItem(key) || 'null');
      return value && Number.isFinite(value.x) && Number.isFinite(value.y)
        ? { x: clamp(value.x), y: clamp(value.y) } : null;
    } catch { return null; }
  });
  const [area, setArea] = useState<FloatingArea | undefined>(() => midone ? workspaceFloatingArea() : undefined);
  useLayoutEffect(() => {
    if (!midone) return;
    const update = () => {
      const next = workspaceFloatingArea();
      setArea(prev => prev && Object.keys(next).every(key => prev[key as keyof FloatingArea] === next[key as keyof FloatingArea]) ? prev : next);
    };
    update();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    for (const node of document.querySelectorAll('.workspace-topbar, .workspace-mobile-nav, .app-scroll')) observer?.observe(node);
    window.addEventListener('resize', update);
    return () => { observer?.disconnect(); window.removeEventListener('resize', update); };
  }, [midone]);
  const safeArea = midone ? area ?? workspaceFloatingArea() : undefined;
  const normalize = (point: Point, bounds: FloatingArea, width: number, height: number): Point => ({
    x: clamp((point.x - bounds.left) / Math.max(1, bounds.right - bounds.left - width)),
    y: clamp((point.y - bounds.top) / Math.max(1, bounds.bottom - bounds.top - height)),
  });
  useLayoutEffect(() => {
    if (!safeArea || !position || !trigger?.current) return;
    const rect = trigger.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const next = placeWorkspaceDock({ x: rect.left, y: rect.top, width: rect.width, height: rect.height }, safeArea, otherWorkspaceDocks('notes'));
    if (Math.abs(next.x-rect.left) > 1 || Math.abs(next.y-rect.top) > 1) setPosition(normalize(next, safeArea, rect.width, rect.height));
  }, [safeArea, position, trigger]);
  const gesture = useRef<{ id: number; start: Point; offset: Point; moved: boolean; previous: Point | null } | null>(null);
  const suppressClick = useRef(false);
  function persist(point: Point | null) {
    setPosition(point);
    try {
      if (point) localStorage.setItem(key, JSON.stringify(point));
      else localStorage.removeItem(key);
    } catch { /* Keep position available for this session. */ }
  }
  function pointAt(event: PointerEvent<HTMLButtonElement>, offset: Point): Point {
    if (midone) {
      const bounds = workspaceFloatingArea(), width = event.currentTarget.offsetWidth, height = event.currentTarget.offsetHeight;
      const next = placeWorkspaceDock({ x: event.clientX-offset.x, y: event.clientY-offset.y, width, height }, bounds, otherWorkspaceDocks('notes'));
      return normalize(next, bounds, width, height);
    }
    return {
      x: clamp((event.clientX - offset.x - margin) / Math.max(1, innerWidth - event.currentTarget.offsetWidth - 2 * margin)),
      y: clamp((event.clientY - offset.y - top) / Math.max(1, innerHeight - event.currentTarget.offsetHeight - top - bottom)),
    };
  }
  const buttonStyle: CSSProperties | undefined = position ? {
    position: 'fixed',
    left: safeArea ? safeArea.left + position.x * (safeArea.right-safeArea.left) : `calc(${position.x * 100}% + ${margin * (1 - 2 * position.x)}px)`,
    top: safeArea ? safeArea.top + position.y * (safeArea.bottom-safeArea.top) : `calc(${position.y * 100}% + ${top - (top + bottom) * position.y}px)`,
    transform: `translate(${-position.x * 100}%, ${-position.y * 100}%)`,
  } : undefined;
  const panelStyle: CSSProperties | undefined = position ? {
    position: 'fixed', width: safeArea ? `min(34rem, ${safeArea.right-safeArea.left}px)` : 'min(34rem, calc(100vw - 1.5rem))',
    left: safeArea ? safeArea.left + position.x * (safeArea.right-safeArea.left) : `calc(${position.x * 100}% + ${margin * (1 - 2 * position.x)}px)`,
    transform: `translateX(${-position.x * 100}%)`,
    ...(safeArea ? (position.y < 0.5
      ? { top: safeArea.top + position.y * (safeArea.bottom-safeArea.top) + 54 }
      : { bottom: innerHeight - (safeArea.top + position.y * (safeArea.bottom-safeArea.top)) + 54 })
      : (position.y < 0.5 ? { top: `calc(${position.y * 100}% + ${top - (top + bottom) * position.y + 54}px)` }
      : { bottom: `calc(${(1 - position.y) * 100}% + ${(top + bottom) * position.y - top + 54}px)` })),
    maxHeight: 'calc(50dvh - 2rem)', overflowY: 'auto',
  } : undefined;
  return { position, buttonStyle, panelStyle, safeArea, reset: () => persist(null),
    consumeClick: () => { const moved = suppressClick.current; suppressClick.current = false; return moved; },
    handlers: {
      onPointerDown(event: PointerEvent<HTMLButtonElement>) {
        if (!event.isPrimary || event.button !== 0) return;
        suppressClick.current = false;
        const rect = event.currentTarget.getBoundingClientRect();
        gesture.current = { id: event.pointerId, start: { x: event.clientX, y: event.clientY },
          offset: { x: event.clientX - rect.left, y: event.clientY - rect.top }, moved: false, previous: position };
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove(event: PointerEvent<HTMLButtonElement>) {
        const drag = gesture.current;
        if (!drag || drag.id !== event.pointerId) return;
        if (!drag.moved && Math.hypot(event.clientX - drag.start.x, event.clientY - drag.start.y) < 6) return;
        if (!drag.moved) close();
        drag.moved = true;
        setPosition(pointAt(event, drag.offset));
      },
      onPointerUp(event: PointerEvent<HTMLButtonElement>) {
        const drag = gesture.current;
        if (!drag || drag.id !== event.pointerId) return;
        gesture.current = null;
        suppressClick.current = drag.moved;
        if (drag.moved) persist(pointAt(event, drag.offset));
      },
      onLostPointerCapture() {
        if (gesture.current?.moved) setPosition(gesture.current.previous);
        gesture.current = null;
      },
    },
  };
}

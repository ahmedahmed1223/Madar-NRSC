import { useRef, useState, type CSSProperties, type PointerEvent } from 'react';

type Point = { x: number; y: number };
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const margin = 12;
const top = 64;
const bottom = 80;

export function useNotesDrag(key: string, close: () => void) {
  const [position, setPosition] = useState<Point | null>(() => {
    try {
      const value = JSON.parse(localStorage.getItem(key) || 'null');
      return value && Number.isFinite(value.x) && Number.isFinite(value.y)
        ? { x: clamp(value.x), y: clamp(value.y) } : null;
    } catch { return null; }
  });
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
    return {
      x: clamp((event.clientX - offset.x - margin) / Math.max(1, innerWidth - event.currentTarget.offsetWidth - 2 * margin)),
      y: clamp((event.clientY - offset.y - top) / Math.max(1, innerHeight - event.currentTarget.offsetHeight - top - bottom)),
    };
  }
  const buttonStyle: CSSProperties | undefined = position ? {
    position: 'fixed',
    left: `calc(${position.x * 100}% + ${margin * (1 - 2 * position.x)}px)`,
    top: `calc(${position.y * 100}% + ${top - (top + bottom) * position.y}px)`,
    transform: `translate(${-position.x * 100}%, ${-position.y * 100}%)`,
  } : undefined;
  const panelStyle: CSSProperties | undefined = position ? {
    position: 'fixed', width: 'min(34rem, calc(100vw - 1.5rem))',
    left: `calc(${position.x * 100}% + ${margin * (1 - 2 * position.x)}px)`,
    transform: `translateX(${-position.x * 100}%)`,
    ...(position.y < 0.5 ? { top: `calc(${position.y * 100}% + ${top - (top + bottom) * position.y + 54}px)` }
      : { bottom: `calc(${(1 - position.y) * 100}% + ${(top + bottom) * position.y - top + 54}px)` }),
    maxHeight: 'calc(50dvh - 2rem)', overflowY: 'auto',
  } : undefined;
  return { position, buttonStyle, panelStyle, reset: () => persist(null),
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

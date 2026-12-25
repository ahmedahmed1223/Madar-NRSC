import { useRef, useState, type ReactNode } from 'react';
import { ArrowDownNarrowWide, ArrowUpNarrowWide, ArrowUpDown } from 'lucide-react';

export type SortDir = 'asc' | 'desc';
export interface SortState<K extends string> {
  key: K;
  dir: SortDir;
}

const read = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
  } catch {
    return fallback;
  }
};

/** Sort column and direction, remembered per screen on this device. */
export function usePersistentSort<K extends string>(storageKey: string, initial: SortState<K>, allowed: readonly K[]) {
  const [sort, setSort] = useState<SortState<K>>(() => {
    const saved = read(storageKey, initial);
    return allowed.includes(saved.key) && (saved.dir === 'asc' || saved.dir === 'desc') ? saved : initial;
  });
  const toggle = (key: K, defaultDir: SortDir = 'asc') => {
    const next: SortState<K> = sort.key === key ? { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: defaultDir };
    setSort(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // Private mode: sorting still works for this visit.
    }
  };
  return [sort, toggle] as const;
}

// A fixed Arabic collation is shared by the lists. Construct it once instead of
// initializing locale/options for every comparison in a large sort.
const listCollator = new Intl.Collator('ar', { numeric: true, sensitivity: 'base' });

/** Compares two values for sorting (text in Arabic order, numbers, ISO dates). */
export function compareValues(a: unknown, b: unknown): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return listCollator.compare(String(a), String(b));
}

export function sortList<T, K extends string>(list: T[], sort: SortState<K>, value: (item: T, key: K) => unknown): T[] {
  const sign = sort.dir === 'asc' ? 1 : -1;
  return [...list].sort((x, y) => sign * compareValues(value(x, sort.key), value(y, sort.key)));
}

/** A clickable column header that shows and toggles the sort. */
export function SortTh<K extends string>({
  label,
  sortKey,
  sort,
  onSort,
  defaultDir = 'asc',
  sizeControl,
  compactTouchSort = false,
  className = '',
}: {
  label: string;
  sortKey: K;
  sort: SortState<K>;
  onSort: (key: K, defaultDir?: SortDir) => void;
  defaultDir?: SortDir;
  sizeControl?: ReactNode;
  compactTouchSort?: boolean;
  className?: string;
}) {
  const active = sort.key === sortKey;
  const touch = useRef<{ id: number; x: number; y: number } | null>(null);
  const handledTouch = useRef<{ id: number; x: number; y: number } | null>(null);
  const moved = (x: number, y: number) => {
    const start = touch.current;
    return !!start && Math.hypot(x - start.x, y - start.y) > 8;
  };
  const Icon = !active ? ArrowUpDown : sort.dir === 'asc' ? ArrowUpNarrowWide : ArrowDownNarrowWide;
  return (
    <th role="columnheader" scope="col" className={className} aria-label={label} aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button
        type="button"
        onPointerDown={compactTouchSort ? event => {
          if (!event.isPrimary) return;
          handledTouch.current = null;
          touch.current = event.pointerType === 'touch' && event.button === 0 && matchMedia('(any-pointer: coarse) and (width < 64rem)').matches
            ? { id: event.pointerId, x: event.clientX, y: event.clientY }
            : null;
        } : undefined}
        onPointerMove={compactTouchSort ? event => {
          if (touch.current?.id === event.pointerId && moved(event.clientX, event.clientY)) touch.current = null;
        } : undefined}
        onPointerCancel={compactTouchSort ? event => {
          if (touch.current?.id === event.pointerId) touch.current = null;
        } : undefined}
        onPointerUp={compactTouchSort ? event => {
          if (touch.current?.id !== event.pointerId) return;
          const isTap = !moved(event.clientX, event.clientY) &&
            event.currentTarget.contains(document.elementFromPoint(event.clientX, event.clientY));
          touch.current = null;
          if (!isTap) return;
          // Chromium can omit the compatibility click after a resize gesture, while
          // the actual touch pointer events still reach this button. Handle just that
          // pointer here and ignore its duplicate click when the browser does send one.
          handledTouch.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
          onSort(sortKey, defaultDir);
        } : undefined}
        onClick={event => {
          const native = event.nativeEvent as MouseEvent & Partial<PointerEvent> & { sourceCapabilities?: { firesTouchEvents: boolean } };
          const handled = handledTouch.current;
          const duplicateTouch = handled && event.detail !== 0 && (
            native.pointerType === 'touch'
              ? native.pointerId === handled.id
              : !native.pointerType && native.sourceCapabilities?.firesTouchEvents !== false &&
                Math.hypot(event.clientX - handled.x, event.clientY - handled.y) <= 2
          );
          handledTouch.current = null;
          if (!duplicateTouch) onSort(sortKey, defaultDir);
        }}
        className={`inline-flex items-center gap-1 min-h-11 lg:pointer-fine:min-h-9 rounded-md px-1 hover:bg-blue-50 hover:text-blue-700 ${active ? 'text-blue-700' : ''}`}
        title={`ترتيب حسب ${label}`}
      >
        {label}
        <Icon aria-hidden className={`shrink-0 w-3.5 h-3.5 ${active ? '' : 'opacity-40'}`} />
      </button>
      {sizeControl}
    </th>
  );
}

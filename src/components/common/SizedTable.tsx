import { createContext, useContext, useLayoutEffect, useRef, useState, type ComponentProps, type PointerEvent } from 'react';
import { GripHorizontal, GripVertical } from 'lucide-react';
import { authClient } from '../../services/authClient';

type Axis = 'column' | 'row';
type Sizes = Record<Axis, Record<string, number>>;
const bounds = { column: [72, 720], row: [44, 320] } as const;
const empty = (): Sizes => ({ column: {}, row: {} });

function limit(axis: Axis, size: number, minimum: number = bounds[axis][0]) {
  return Math.round(Math.max(minimum, Math.min(bounds[axis][1], size)));
}

function loadSizes(key: string): Sizes {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null') as Partial<Sizes> | null;
    if (!saved) return empty();
    const readAxis = (axis: Axis) => Object.fromEntries(Object.entries(saved[axis] ?? {})
      .filter(([, size]) => typeof size === 'number' && Number.isFinite(size))
      .slice(-200)
      .map(([id, size]) => [id, limit(axis, size)]));
    return { column: readAxis('column'), row: readAxis('row') };
  } catch {
    return empty();
  }
}

type Column = { cell: HTMLTableCellElement; id?: string; width: number };
function measureColumns(table: HTMLTableElement): Column[] {
  delete table.dataset.customWidths;
  return Array.from(table.tHead?.rows[0]?.cells ?? [])
    .filter(cell => cell.offsetWidth > 0)
    .map(cell => {
      const grip = cell.querySelector<HTMLElement>('[data-size-column]');
      return {
        cell,
        id: grip?.offsetWidth ? grip.dataset.sizeColumn : undefined,
        width: cell.getBoundingClientRect().width,
      };
    });
}

function applyColumns(table: HTMLTableElement, columns: Column[], sizes: Sizes['column']) {
  if (!columns.some(({ id }) => id && Object.hasOwn(sizes, id))) {
    delete table.dataset.customWidths;
    return;
  }
  let total = 0;
  for (const { cell, id, width } of columns) {
    const adjusted = id && Object.hasOwn(sizes, id) ? sizes[id] : width;
    cell.style.setProperty('--table-column-width', adjusted + 'px');
    total += adjusted;
  }
  table.style.setProperty('--sized-table-width', total + 'px');
  table.dataset.customWidths = 'true';
}

type Sizing = {
  sizes: Sizes;
  change: (axis: Axis, id: string, value?: number) => void;
  preview: (axis: Axis, id: string, target: HTMLElement, value?: number) => void;
};
const SizingContext = createContext<Sizing | null>(null);

export function SizedTable({ preference, deferDefaultMeasurement = false, children, ...props }: ComponentProps<'table'> & { preference: string; deferDefaultMeasurement?: boolean }) {
  const tableRef = useRef<HTMLTableElement>(null);
  const columns = useRef<Column[]>([]);
  const storageKey = 'madar:table-sizes:' + (authClient.getSession()?.user.id || 'local') + ':' + preference;
  const [sizes, setSizes] = useState(() => loadSizes(storageKey));

  function syncColumns() {
    const table = tableRef.current;
    if (!table) return;
    // The default-width news list uses CSS sizing. Avoid forcing layout on
    // each filter render; the first actual column drag measures on demand.
    if (deferDefaultMeasurement && Object.keys(sizes.column).length === 0) {
      columns.current = [];
      delete table.dataset.customWidths;
      return;
    }
    columns.current = measureColumns(table);
    applyColumns(table, columns.current, sizes.column);
  }

  useLayoutEffect(syncColumns);
  useLayoutEffect(() => {
    const wrapper = tableRef.current?.parentElement;
    if (!wrapper) return;
    let width = wrapper.clientWidth;
    const observer = new ResizeObserver(() => {
      if (wrapper.clientWidth === width) return;
      width = wrapper.clientWidth;
      syncColumns();
    });
    observer.observe(wrapper);
    window.addEventListener('resize', syncColumns);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', syncColumns);
    };
  }, [sizes.column]);

  const change: Sizing['change'] = (axis, id, value) => {
    const entries = Object.entries(sizes[axis]).filter(([key]) => key !== id);
    if (value !== undefined) entries.push([id, value]);
    const next = { ...sizes, [axis]: Object.fromEntries(entries.slice(-200)) };
    setSizes(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Keep the size for this visit. */ }
  };

  const preview: Sizing['preview'] = (axis, id, target, value) => {
    if (axis === 'row') {
      if (value === undefined) target.style.removeProperty('--sized-row-height');
      else target.style.setProperty('--sized-row-height', value + 'px');
      return;
    }
    const table = tableRef.current;
    if (!table) return;
    const next = { ...sizes.column, [id]: value };
    if (value === undefined) delete next[id];
    if (deferDefaultMeasurement && columns.current.length === 0 && Object.keys(next).length > 0) {
      columns.current = measureColumns(table);
    }
    applyColumns(table, columns.current, next as Sizes['column']);
    if (deferDefaultMeasurement && Object.keys(next).length === 0) columns.current = [];
  };

  return <SizingContext.Provider value={{ sizes, change, preview }}>
    <table {...props} ref={tableRef} data-sized-table>{children}</table>
  </SizingContext.Provider>;
}

export function TableSizeGrip({ axis, id, label, className = 'lg:flex', min, compactTouch = false }: {
  axis: Axis; id: string; label: string; className?: string; min?: number; compactTouch?: boolean | 'start';
}) {
  const sizing = useContext(SizingContext);
  const gripRef = useRef<HTMLSpanElement>(null);
  const drag = useRef<{ pointerId: number; coordinate: number; initial: number; target: HTMLElement; direction: number; final?: number } | null>(null);
  const [measured, setMeasured] = useState<number>();
  const isColumn = axis === 'column';
  const saved = sizing?.sizes[axis][id];
  const minimum = min ?? bounds[axis][0];
  const targetFor = (element: HTMLElement) => element.closest<HTMLElement>(isColumn ? 'th' : 'tr');
  const length = (target: HTMLElement) => {
    const rect = target.getBoundingClientRect();
    return isColumn ? rect.width : rect.height;
  };

  useLayoutEffect(() => {
    if (axis !== 'row' || !gripRef.current || !sizing) return;
    const row = targetFor(gripRef.current);
    if (!row) return;
    sizing.preview(axis, id, row, saved);
  }, [axis, id, saved]);

  if (!sizing) return null;
  const Icon = isColumn ? GripVertical : GripHorizontal;
  const labelText = (isColumn ? 'عرض عمود ' : 'ارتفاع صف ') + label;
  const coordinate = (event: PointerEvent) => isColumn ? event.clientX : event.clientY;
  const restore = () => sizing.change(axis, id);
  const cancelDrag = () => {
    const active = drag.current;
    drag.current = null;
    if (active?.final !== undefined) sizing.preview(axis, id, active.target, saved);
  };
  return <span
    ref={gripRef} role="separator" tabIndex={0} aria-label={labelText} aria-orientation={isColumn ? 'vertical' : 'horizontal'}
    aria-valuemin={minimum} aria-valuemax={bounds[axis][1]} aria-valuenow={limit(axis, saved ?? measured ?? minimum, minimum)}
    aria-valuetext={saved === undefined ? 'المقاس الافتراضي' : saved + ' بكسل'}
    aria-keyshortcuts={isColumn ? 'ArrowLeft ArrowRight Home' : 'ArrowUp ArrowDown Home'}
    title={labelText + ' · اسحب للتغيير · نقرتان أو Home للاستعادة'}
    data-size-touch={isColumn && compactTouch ? (compactTouch === 'start' ? 'start' : 'true') : undefined}
    data-size-column={isColumn ? id : undefined} data-size-row={!isColumn ? id : undefined}
    className={'table-size-grip hidden ' + className}
    onFocus={event => {
      const target = targetFor(event.currentTarget);
      if (target) setMeasured(length(target));
    }}
    onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary) return;
      const target = targetFor(event.currentTarget);
      if (!target) return;
      event.stopPropagation();
      // The isolated grip's touch-action prevents scrolling; keep native touch activation
      // intact for the next gesture (for example, tapping the neighboring sort button).
      if (!(isColumn && compactTouch && event.pointerType === 'touch')) event.preventDefault();
      drag.current = {
        pointerId: event.pointerId, coordinate: coordinate(event), initial: length(target), target,
        direction: isColumn && getComputedStyle(target).direction === 'rtl' ? -1 : 1,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => {
      const active = drag.current;
      if (!active || event.pointerId !== active.pointerId) return;
      const delta = (coordinate(event) - active.coordinate) * active.direction;
      if (active.final === undefined && Math.abs(delta) < 3) return;
      const next = limit(axis, active.initial + delta, minimum);
      if (next === active.final) return;
      active.final = next;
      sizing.preview(axis, id, active.target, next);
    }}
    onPointerUp={event => {
      if (event.pointerId !== drag.current?.pointerId) return;
      const final = drag.current?.final;
      drag.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      if (final !== undefined) sizing.change(axis, id, final);
    }}
    onPointerCancel={event => { if (event.pointerId === drag.current?.pointerId) cancelDrag(); }}
    onLostPointerCapture={event => { if (event.pointerId === drag.current?.pointerId) cancelDrag(); }}
    onClick={event => { event.stopPropagation(); }}
    onDoubleClick={event => { event.stopPropagation(); restore(); }}
    onKeyDown={event => {
      if (event.key === 'Home' || event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        restore();
        return;
      }
      const negative = isColumn ? 'ArrowLeft' : 'ArrowUp';
      const positive = isColumn ? 'ArrowRight' : 'ArrowDown';
      if (event.key !== negative && event.key !== positive) return;
      const target = targetFor(event.currentTarget);
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      const direction = isColumn && getComputedStyle(target).direction === 'rtl' ? -1 : 1;
      const delta = (event.key === negative ? -1 : 1) * direction * (event.shiftKey ? 32 : 8);
      sizing.change(axis, id, limit(axis, (saved ?? length(target)) + delta, minimum));
    }}
  ><Icon size={15} aria-hidden /></span>;
}

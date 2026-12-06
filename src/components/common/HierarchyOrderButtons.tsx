import { ArrowDown, ArrowUp } from 'lucide-react';

type Direction = -1 | 1;

export function hierarchyNeighbour<T extends { id: string }>(
  siblings: readonly T[], id: string, direction: Direction,
): T | undefined {
  const index = siblings.findIndex(item => item.id === id);
  return index < 0 ? undefined : siblings[index + direction];
}

export function swapHierarchyItems<T extends { id: string }>(items: readonly T[], id: string, neighbourId: string): T[] {
  const next = [...items];
  const index = next.findIndex(item => item.id === id);
  const neighbour = next.findIndex(item => item.id === neighbourId);
  if (index !== -1 && neighbour !== -1) [next[index], next[neighbour]] = [next[neighbour], next[index]];
  return next;
}

export function HierarchyOrderButtons({ label, up, down, onMove }: {
  label: string;
  up: boolean;
  down: boolean;
  onMove: (direction: Direction) => void;
}) {
  return <div className="flex gap-1" role="group" aria-label={'ترتيب ' + label}>
    {([{ direction: -1, icon: ArrowUp, title: 'تقديم ' }, { direction: 1, icon: ArrowDown, title: 'تأخير ' }] as const)
      .map(({ direction, icon: Icon, title }) => (
        <button key={direction} type="button" aria-label={title + label} title={title + label}
          disabled={direction === -1 ? !up : !down} onClick={() => onMove(direction)}
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-40">
          <Icon size={17} aria-hidden="true" />
        </button>
      ))}
  </div>;
}

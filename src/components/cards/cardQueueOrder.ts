import type { ProductionCard } from '../../shared/productionCards';

export const CARD_SORT_OPTIONS = [
  { id: 'FOLLOW_UP', label: 'ترتيب المتابعة' },
  { id: 'DUE', label: 'أقرب موعد تسليم' },
  { id: 'AIR', label: 'أقرب موعد بث' },
  { id: 'UPDATED', label: 'آخر تحديث' },
  { id: 'TITLE', label: 'العنوان أبجديًا' },
] as const;

export type CardSort = (typeof CARD_SORT_OPTIONS)[number]['id'];

export const firstScheduleInstant = (values: (string | undefined)[]) =>
  Math.min(...values.map(value => Date.parse(value ?? '')).filter(Number.isFinite), Infinity);

export function compareCardOrder(sort: CardSort, a: ProductionCard, b: ProductionCard, aDue: number, bDue: number): number {
  if (sort === 'DUE') return aDue === bDue ? 0 : aDue < bDue ? -1 : 1;
  if (sort === 'AIR') return firstScheduleInstant([a.airAt]) - firstScheduleInstant([b.airAt]);
  if (sort === 'UPDATED') return (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '');
  if (sort === 'TITLE') return a.title.localeCompare(b.title, 'ar');
  return 0;
}

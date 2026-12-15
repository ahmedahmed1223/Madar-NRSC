import React from 'react';
import { appLocale, getDateSettings } from '../../shared/dateFormat';
import { CARD_STATE_NAMES, type CardLogEntry, type CardState, type ProductionCard } from '../../shared/productionCards';

export const cardStateLabel = (state: CardState) => state === 'READY' ? 'المهام مكتملة' : CARD_STATE_NAMES[state];

export function scriptApprovalLabel(card: Pick<ProductionCard, 'script' | 'scriptApproved'>): string {
  if (!card.script?.trim()) return '';
  return card.scriptApproved ? 'النص معتمد' : 'النص غير معتمد';
}

export function ScriptApprovalBadge({ card }: { card: ProductionCard }) {
  const label = scriptApprovalLabel(card);
  if (!label) return null;
  const color = card.scriptApproved ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-900 border-amber-200';
  return <span className={`px-2 py-0.5 rounded-md border font-bold ${color}`}>{label}</span>;
}

export function reviewDeadline(iso: string, zone?: string) {
  const numeric = getDateSettings().dateStyle === 'numeric';
  const date = new Date(iso).toLocaleString(appLocale(), {
    timeZone: zone, year: 'numeric', month: numeric ? '2-digit' : 'long', day: numeric ? '2-digit' : 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
  return date + (zone ? ' بتوقيت المحطة' : ' بتوقيت الجهاز');
}

// The server appends the historical deadline to a STEP event. Never substitute the
// current step's deadline here: it may have changed on a subsequent return.
const deadlineSuffix = / · الموعد الجديد (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))$/;

export function CardLogText({ entry, zone }: { entry: CardLogEntry; zone?: string }) {
  const returned = entry.kind === 'STEP' && (entry.fromStatus === 'IN_REVIEW' || entry.fromStatus === 'DONE')
    && (entry.toStatus === 'IN_PROGRESS' || entry.toStatus === 'TODO');
  const deadline = returned && deadlineSuffix.exec(entry.text)?.[1];
  if (!deadline || !Number.isFinite(Date.parse(deadline))) return <span>{entry.text}</span>;
  return (
    <span>
      {entry.text.slice(0, -deadline.length)}
      <time dateTime={deadline}><bdi dir="rtl">{reviewDeadline(deadline, zone)}</bdi></time>
    </span>
  );
}

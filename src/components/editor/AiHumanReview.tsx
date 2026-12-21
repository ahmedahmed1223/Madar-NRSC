import React from 'react';
import { AI_REVIEW_LABEL, type AiReviewFields } from '../../shared/aiHumanReview';

export function AiReviewBadge({ item }: { item: AiReviewFields }) {
  if (!item.aiAssisted) return null;
  const signed = item.aiReview;
  return <span className={`inline-block rounded-md px-2 py-1 text-xs font-semibold ${signed
    ? 'bg-emerald-100 text-emerald-900' : 'bg-amber-100 text-amber-900'}`}
    title={signed ? `${signed.byName} · النسخة ${signed.version}` : undefined}>
    {signed ? 'أُعدّ بمساعدة AI وراجعه التحرير' : 'أُعدّ بمساعدة AI · بانتظار مراجعة التحرير'}
  </span>;
}

export function AiReviewCheck({ checked, disabled, onChange }: {
  checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void;
}) {
  return <label className="flex min-h-11 items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-950">
    <input type="checkbox" className="size-5 shrink-0" checked={checked} disabled={disabled}
      onChange={event => onChange(event.target.checked)} />
    {AI_REVIEW_LABEL}
  </label>;
}

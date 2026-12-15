import type { NewsItem } from '../../types';
import { correctionChoices } from '../../shared/newsApproval';

export function RevisionRecipient({ item, value, disabled, onChange }: {
  item: NewsItem; value: string; disabled: boolean; onChange: (value: string) => void;
}) {
  const choices = correctionChoices(item);
  if (choices.length < 2) return null;
  return <label className="block text-sm font-bold text-slate-800">
    مسؤول التصحيح
    <select className="mt-2 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3" disabled={disabled}
      value={value} onChange={event => onChange(event.target.value)}>
      {choices.map(choice => <option key={choice.id} value={choice.id}>{choice.label} · {choice.name}</option>)}
    </select>
  </label>;
}

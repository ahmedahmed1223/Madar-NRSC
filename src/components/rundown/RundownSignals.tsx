import { readinessLabels, readinessStates, type ReadinessSignals } from '../../shared/rundownReadiness';
import { Check, Clock3, Minus, TriangleAlert } from 'lucide-react';

const style = {
  ready: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  pending: 'bg-amber-50 text-amber-900 border-amber-200',
  missing: 'bg-rose-50 text-rose-800 border-rose-200',
  unused: 'bg-slate-50 text-slate-600 border-slate-200',
};

const stateIcon = { ready: Check, pending: Clock3, missing: TriangleAlert, unused: Minus };

export function RundownSignals({ signals }: { signals?: ReadinessSignals }) {
  if (!signals) return null;
  return <span role="group" aria-label="جاهزية عناصر البث" className="flex min-w-0 flex-wrap gap-1 text-2xs font-medium leading-snug">
    {(Object.keys(readinessLabels) as (keyof ReadinessSignals)[]).map(key => {
      const state = signals[key];
      const Icon = stateIcon[state];
      return <span key={key} title={readinessLabels[key] + ' · ' + readinessStates[state]}
        className={'inline-flex items-center gap-0.5 rounded border px-0.5 py-px ' + style[state]}>
        <Icon aria-hidden className="size-3 shrink-0" />
        {readinessLabels[key]}<span className="sr-only"> · {readinessStates[state]}</span>
      </span>;
    })}
  </span>;
}

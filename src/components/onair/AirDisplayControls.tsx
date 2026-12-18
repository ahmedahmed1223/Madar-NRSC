import { useId } from 'react';
import type { AirDisplayMode } from '../../shared/airDisplay';
import { useUiStyle } from '../../hooks/useUiStyle';

export function AirDisplayControls({ mode, onChange }: { mode: AirDisplayMode; onChange: (mode: AirDisplayMode) => void }) {
  const name = useId();
  const { isClassic } = useUiStyle();
  const options = [{ id: 'OPERATIONAL', label: 'تشغيلي' }, { id: 'TEXT', label: 'نص المذيع' }] as const;

  if (isClassic) {
    return <fieldset className="flex flex-wrap items-center gap-4 text-sm"><legend className="sr-only">وضع عرض الهواء</legend>
      {options.map(item => <label key={item.id} className="inline-flex items-center gap-2 min-h-11 cursor-pointer"><input type="radio" name={name} value={item.id} checked={mode === item.id} onChange={() => onChange(item.id)} />{item.label}</label>)}
    </fieldset>;
  }

  return (
    <fieldset className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-slate-700/80 bg-air-raised p-1 text-xs">
      <legend className="sr-only">وضع عرض الهواء</legend>
      {options.map((item) => {
        const active = mode === item.id;
        return (
          <label
            key={item.id}
            className={`inline-flex min-h-11 sm:min-h-9 cursor-pointer items-center gap-2 rounded-lg px-3 py-1.5 font-bold transition-colors ${
              active ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-200 hover:bg-slate-800/80 hover:text-white'
            }`}
          >
            <input
              type="radio"
              name={name}
              value={item.id}
              checked={active}
              onChange={() => onChange(item.id)}
              className="h-3.5 w-3.5 accent-white cursor-pointer"
            />
            <span>{item.label}</span>
          </label>
        );
      })}
    </fieldset>
  );
}

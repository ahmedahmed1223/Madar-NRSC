import { Funnel } from 'lucide-react';

export function TableColumnFilter({ label, value, all = 'ALL', allLabel, options, onChange, className = 'lg:inline-flex' }: {
  label: string;
  value: string;
  all?: string;
  allLabel: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
  className?: string;
}) {
  const active = value !== all;
  const current = options.find(option => option.value === value)?.label;
  const name = 'تصفية عمود ' + label;
  return <span className={'relative ms-1 hidden size-11 pointer-fine:size-9 shrink-0 items-center justify-center rounded-md align-middle focus-within:outline-2 focus-within:outline-blue-600 ' +
    (active ? 'bg-blue-50 text-blue-800' : 'text-slate-600 hover:bg-slate-100') + ' ' + className}>
    <Funnel size={15} fill={active ? 'currentColor' : 'none'} aria-hidden />
    <select aria-label={name} title={current ? name + ' · ' + current : name} value={value}
      onChange={event => onChange(event.target.value)} className="absolute inset-0 size-full cursor-pointer opacity-0">
      <option value={all}>{allLabel}</option>
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  </span>;
}

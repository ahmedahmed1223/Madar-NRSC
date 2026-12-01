import { useId } from 'react';
import type { TaskCustomFieldDef, TaskCustomFieldValue } from '../../shared/taskCustomization';

const input = 'w-full min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 disabled:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-700';
const label = 'block text-xs font-bold text-slate-700';

export function TaskCustomFieldInput({ field, value, required, disabled, onChange }: {
  field: TaskCustomFieldDef; value?: TaskCustomFieldValue; required?: boolean; disabled?: boolean;
  onChange: (value: TaskCustomFieldValue) => void;
}) {
  const id = useId();
  const title = field.label + (required ? ' *' : field.requiredOnComplete ? ' (مطلوب عند الإكمال)' : '');
  if (field.kind === 'checkbox') return <label className={label + ' flex min-h-11 items-center gap-2'}>
    <input type="checkbox" checked={value === true} disabled={disabled} required={required} className="size-4 accent-blue-700"
      onChange={event => onChange(event.target.checked)} />{title}
  </label>;
  if (field.kind === 'multiSelect') {
    const selected = Array.isArray(value) ? value : [];
    return <fieldset disabled={disabled}>
      <legend className={label}>{title}</legend>
      {field.options?.map(option => <label key={option} className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={selected.includes(option)} className="size-4 accent-blue-700"
          onChange={event => onChange(event.target.checked ? [...selected, option] : selected.filter(item => item !== option))} />
        {option}
      </label>)}
    </fieldset>;
  }
  const raw = Array.isArray(value) ? '' : String(value ?? '');
  const type = { number: 'number', url: 'url', date: 'date', time: 'time', dateTime: 'datetime-local' } as const;
  const common = { id, className: input, value: raw, required, disabled };
  return <div className="grid gap-1">
    <label className={label} htmlFor={id}>{title}</label>
    {field.kind === 'select' ? <select {...common} onChange={event => onChange(event.target.value)}>
      <option value="">اختر…</option>
      {field.options?.map(option => <option key={option}>{option}</option>)}
    </select> : field.kind === 'longText' ? <textarea {...common} rows={4} maxLength={4000} dir="auto"
      onChange={event => onChange(event.target.value)} /> :
      <input {...common} type={Object.hasOwn(type, field.kind) ? type[field.kind as keyof typeof type] : 'text'}
        maxLength={field.kind === 'text' ? 1000 : field.kind === 'url' ? 2000 : undefined}
        onChange={event => onChange(field.kind === 'number' && event.target.value !== '' ? event.target.valueAsNumber : event.target.value)} />}
  </div>;
}

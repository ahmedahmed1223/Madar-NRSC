import { useEffect, useRef } from 'react';

export function SelectionCheckbox({ label, checked, mixed, disabled, onChange, showLabel }: {
  label: string; checked: boolean; mixed?: boolean; disabled?: boolean; onChange: (checked: boolean) => void; showLabel?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (input.current) input.current.indeterminate = Boolean(mixed); }, [mixed]);
  return <label title={showLabel ? undefined : label} className={'inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg text-sm font-semibold has-[:disabled]:cursor-default sm:pointer-fine:min-h-9 sm:pointer-fine:min-w-8'
    + (showLabel ? ' px-2' : '')}>
    <input ref={input} type="checkbox" aria-label={label} checked={checked} disabled={disabled}
      className="size-4 shrink-0 accent-blue-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
      onChange={event => onChange(event.target.checked)} />
    {showLabel && label}
  </label>;
}

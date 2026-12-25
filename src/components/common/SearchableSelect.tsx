import { Search } from 'lucide-react';
import { useId, useRef, useState, type ComponentProps } from 'react';
import { matchesQuery } from '../../shared/search';

export type SearchableSelectOption = {
  value: string;
  label: string;
  keywords?: string;
  fixed?: boolean;
  disabled?: boolean;
};

type SearchableSelectProps = Omit<ComponentProps<'select'>, 'children' | 'value' | 'onChange' | 'label'> & {
  value: string;
  onChange: (value: string) => void;
  label: string;
  searchLabel?: string;
  searchPlaceholder?: string;
  options: readonly SearchableSelectOption[];
  /** Supplied options already reflect this query (for an authorized server directory). */
  search?: { value: string; onChange: (value: string) => void; maxLength?: number };
};

export function filterSelectOptions(options: readonly SearchableSelectOption[], input: string, value: string) {
  const query = input.trim();
  if (!query) return { options, hasMatchingChoice: true };
  const matches = options.filter(option => !option.fixed && !option.disabled && matchesQuery(query, option.label, option.keywords));
  const visible = new Set(matches.map(option => option.value));
  return {
    options: options.filter(option => option.fixed || option.value === value || visible.has(option.value)),
    hasMatchingChoice: matches.length > 0,
  };
}

/** Filter only the choices supplied by the caller, keeping a native select as the form control. */
export function SearchableSelect({ options, label, searchLabel, searchPlaceholder, value, onChange, disabled, id, className, search, ...props }: SearchableSelectProps) {
  const [query, setQuery] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const changeQuery = search?.onChange ?? setQuery;
  const generatedId = useId();
  const selectedId = id ?? generatedId;
  const { options: visible, hasMatchingChoice } = search ? { options, hasMatchingChoice: true } : filterSelectOptions(options, disabled ? '' : query, value);

  return <div className="midone-field-search min-w-0 space-y-1.5">
    {!disabled && <div className="relative">
      <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-slate-600" aria-hidden />
      <input
        ref={searchInput}
        type="search"
        aria-label={searchLabel ?? `بحث: ${label}`}
        aria-controls={selectedId}
        placeholder={searchPlaceholder ?? 'ابحث في الخيارات'}
        autoComplete="off"
        value={search?.value ?? query}
        maxLength={search?.maxLength}
        onChange={event => changeQuery(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Enter') event.preventDefault();
          if (event.key === 'Escape' && event.currentTarget.value) {
            event.preventDefault();
            event.stopPropagation();
            changeQuery('');
          }
        }}
        className="min-h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white ps-9 pe-2 text-sm text-slate-800 placeholder:text-slate-500 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600"
      />
    </div>}
    <select id={selectedId} {...props} disabled={disabled} className={`min-h-11 min-w-0 max-w-full ${className ?? ''}`}
      value={value} onChange={event => {
        changeQuery('');
        onChange(event.target.value);
      }}>
      {visible.map(option => <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
    </select>
    {!disabled && !hasMatchingChoice && <div className="flex flex-wrap items-center gap-x-2 text-xs">
      <p role="status" className="text-slate-600">لا توجد خيارات مطابقة.</p>
      <button type="button" className="min-h-11 rounded-lg px-2 font-semibold text-blue-700 hover:bg-blue-50 lg:pointer-fine:min-h-9"
        aria-label={'مسح البحث في ' + label} onClick={() => {
          changeQuery('');
          searchInput.current?.focus();
        }}>مسح البحث</button>
    </div>}
  </div>;
}

import { CalendarDays } from 'lucide-react';
import { type ComponentPropsWithRef, useState, useSyncExternalStore } from 'react';
import { formatDay, getDateSettings, onDateFormat, resolvedCalendar } from '../../shared/dateFormat';

const useCalendar = () => useSyncExternalStore(onDateFormat, getDateSettings, getDateSettings);

/** The stored value is a calendar day or local wall time, never an instant. */
export function GregorianDateReadback({ id, value, withTime = false, decorative = false }: {
  id?: string; value: string; withTime?: boolean; decorative?: boolean;
}) {
  const parts = /^(\d{4,})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/u.exec(value);
  const settings = useCalendar();
  const gregorian = resolvedCalendar(settings) === 'gregory';
  let text = withTime ? 'يوم/شهر/سنة — ساعة:دقيقة' : 'يوم/شهر/سنة';
  if (parts) {
    // Keep form values compact even when reports use a spelled-out month.
    text = gregorian ? `${parts[3]}/${parts[2]}/${parts[1]}`
      : formatDay(value, { ...settings, dateStyle: 'numeric' });
    if (withTime && parts[4]) text += ` · ${parts[4]}:${parts[5]}${parts[6] ? ':' + parts[6] : ''}`;
    if (settings.digits === 'arab') text = text.replace(/[0-9]/g, digit => '٠١٢٣٤٥٦٧٨٩'[Number(digit)]);
  }
  // Only include text in the label when explicitly linked as a description.
  return <bdi id={id} dir={parts && gregorian ? 'ltr' : 'rtl'} className="tabular-nums"
    data-calendar-label={decorative ? text : undefined}>{decorative ? null : text}</bdi>;
}

type DateProps = Omit<ComponentPropsWithRef<'input'>, 'type' | 'value'> & {
  type?: 'date' | 'datetime-local';
  value?: string;
  readbackId?: string;
};

/** Always show day first, including when the browser ignores lang. Keep one
 * real input for ISO form values, refs, range validation and keyboard editing.
 * Reveal the browser's actual segments only while entering a date by hand. */
export function GregorianDateField({
  type = 'date', value = '', className, readbackId, onKeyDown, onBlur, onClick, ...attrs
}: DateProps) {
  const [editing, setEditing] = useState(false);
  const alternate = resolvedCalendar(useCalendar()) !== 'gregory';
  return <span className="madar-calendar-field relative grid min-w-0 max-w-full" data-editing={editing || undefined}>
    <input {...attrs} type={type} dir="ltr" lang="en-GB" value={value}
      title={attrs.title ?? (alternate ? 'اختيار التاريخ وتحريره بالتقويم الميلادي' : undefined)}
      className={`col-start-1 row-start-1 min-w-0 max-w-full ${className ?? ''}`}
      onBlur={event => { setEditing(false); onBlur?.(event); }}
      onKeyDown={event => {
        onKeyDown?.(event);
        if (!event.defaultPrevented && !['Tab', 'Shift', 'Escape', 'Enter'].includes(event.key)) setEditing(true);
      }}
      onClick={event => {
        onClick?.(event);
        const node = event.currentTarget;
        if (event.defaultPrevented || node.readOnly || editing) return;
        if (!node.showPicker) { setEditing(true); return; }
        try { node.showPicker(); } catch { setEditing(true); }
      }}
    />
    {!editing && <span aria-hidden="true" className={`madar-calendar-display pointer-events-none col-start-1 row-start-1 flex min-w-0 items-center justify-between gap-1 ${className ?? ''}`}>
      <GregorianDateReadback id={readbackId} value={value} withTime={type === 'datetime-local'} decorative={!readbackId} />
      <CalendarDays aria-hidden className="size-4 shrink-0 opacity-70" />
    </span>}
  </span>;
}

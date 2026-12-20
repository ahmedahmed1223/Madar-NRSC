import type { InputHTMLAttributes } from 'react';
import { CalendarDays } from 'lucide-react';
import { formatDay } from '../../shared/dateFormat';

/** Keep the native ISO picker, validation and keyboard behavior. Unfocused
 * display follows Madar even when the browser ignores the input's lang. */
export function ArabicDateInput({ className, value, ...attrs }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value'> & { value: string }) {
  return <span className="relative grid min-w-0">
    <input {...attrs} type="date" dir="ltr" value={value}
      className={`peer col-start-1 row-start-1 w-full min-w-0 opacity-0 focus:opacity-100 ${className ?? ''}`} />
    <span aria-hidden="true" dir="rtl"
      className={`pointer-events-none col-start-1 row-start-1 flex min-w-0 items-center justify-between gap-1 peer-focus:invisible ${className ?? ''}`}>
      <bdi className="min-w-0 text-sm [overflow-wrap:anywhere]">{value ? formatDay(value) : 'اختر التاريخ'}</bdi>
      <CalendarDays aria-hidden="true" className="size-4 shrink-0 text-slate-500" />
    </span>
  </span>;
}

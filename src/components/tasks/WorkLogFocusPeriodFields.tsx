import { GregorianDateField } from '../common/GregorianDateReadback';
import type { WorkLogFocusPeriod } from '../../shared/workLogFocus';

export const defaultFocusPeriod = { period: 'active' as WorkLogFocusPeriod, from: '', to: '' };
export type FocusPeriodFilter = typeof defaultFocusPeriod;

export function WorkLogFocusPeriodFields({ filter, onChange, input, focus = true }: {
  filter: FocusPeriodFilter;
  onChange: (filter: FocusPeriodFilter) => void;
  input: string;
  focus?: boolean;
}) {
  const invalid = !!filter.from && !!filter.to && filter.from > filter.to;
  return <div className="grid min-w-0 gap-2">
    <label className="grid min-w-0 gap-1 text-sm font-semibold">{focus ? 'فترة إنشاء المحدد' : 'فترة إنشاء السجل'}
      <select aria-label={focus ? 'فترة إنشاء المحدد' : 'فترة إنشاء السجل'} className={input} value={filter.period} onChange={event =>
        onChange({ ...defaultFocusPeriod, period: event.target.value as WorkLogFocusPeriod })}>
        <option value="active">{focus ? 'كل المحددات السارية' : 'كل الفترات'}</option>
        <option value="7">أُنشئت في آخر 7 أيام</option>
        <option value="30">أُنشئت في آخر 30 يومًا</option>
        <option value="custom">فترة إنشاء مخصصة</option>
      </select>
    </label>
    {filter.period === 'custom' && <>
      <label className="grid min-w-0 gap-1 text-sm font-semibold">تاريخ الإنشاء من
        <GregorianDateField className={input} type="date" value={filter.from} onChange={event => onChange({ ...filter, from: event.target.value })} />
      </label>
      <label className="grid min-w-0 gap-1 text-sm font-semibold">تاريخ الإنشاء إلى
        <GregorianDateField className={input} type="date" min={filter.from || undefined} value={filter.to}
          onChange={event => onChange({ ...filter, to: event.target.value })} />
      </label>
      {invalid && <p role="alert" className="text-sm text-rose-800">تاريخ النهاية يسبق تاريخ البداية.</p>}
    </>}
  </div>;
}

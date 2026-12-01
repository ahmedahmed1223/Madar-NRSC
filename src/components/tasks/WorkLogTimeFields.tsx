import type { WorkLogListFilters } from '../../shared/workLogListFilters';

type TimeRange = Required<Pick<WorkLogListFilters, 'timeFrom' | 'timeTo'>>;

export function WorkLogTimeFields({ values, onChange, control, className = '' }: {
  values: TimeRange;
  onChange: (values: TimeRange) => void;
  control: string;
  className?: string;
}) {
  return <details className={'min-w-0 ' + className}>
    <summary className="min-h-11 cursor-pointer rounded-lg px-2 py-3 text-xs font-semibold text-blue-700">
      وقت التسجيل أو الإنجاز{(values.timeFrom || values.timeTo) && <> · <bdi>{values.timeFrom || '00:00'} – {values.timeTo || '23:59'}</bdi></>}
    </summary>
    <div className="grid min-w-0 gap-2 pt-1 sm:grid-cols-2">
      <label className="grid min-w-0 gap-1 text-xs font-semibold">من وقت
        <input type="time" className={control} value={values.timeFrom} max={values.timeTo || undefined}
          onChange={event => onChange({ ...values, timeFrom: event.target.value })} />
      </label>
      <label className="grid min-w-0 gap-1 text-xs font-semibold">إلى وقت
        <input type="time" className={control} value={values.timeTo} min={values.timeFrom || undefined}
          onChange={event => onChange({ ...values, timeTo: event.target.value })} />
      </label>
      <p className="text-xs text-slate-600 sm:col-span-2">الوقت حسب توقيت المحطة. تظهر السجلات التي تتضمن وقتًا موثّقًا.</p>
    </div>
  </details>;
}

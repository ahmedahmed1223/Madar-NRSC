import { useId, useState } from 'react';
import type { AiBudgetForecast, AiFinOpsDashboard, AiFinOpsPolicy } from '../../shared/aiFinOps';

const field = 'min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600';
const button = 'min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60';
const periods = { daily: 'اليومي', monthly: 'الشهري' } as const;
const time = new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
const forecastText = {
  'insufficient-history': 'بيانات غير كافية لحساب التوقع.',
  'unresolved-cost': 'توجد مبالغ قيد التسوية.',
  unverified: 'تعذّر التحقق من بيانات التوقع.',
};

function Forecast({ forecast }: { forecast: AiBudgetForecast }) {
  return <li className="px-3 py-2">
    <p className="text-sm font-semibold">توقع الإنفاق {periods[forecast.period]} <bdi>{forecast.currency}</bdi></p>
    {forecast.status === 'estimated'
      ? <p className="text-xs text-slate-700"><bdi className="tabular-nums font-semibold">{forecast.amount} {forecast.currency}</bdi>
          {' '}حتى {time.format(new Date(forecast.to))} UTC، من {forecast.knownAttempts.toLocaleString('ar')} محاولة مسجّلة.</p>
      : <p className="text-xs text-slate-700">{forecastText[forecast.status]}</p>}
  </li>;
}

export function AiFinOpsFields({ value, dashboard, onChange }: {
  value: AiFinOpsPolicy; dashboard?: AiFinOpsDashboard; onChange: (value: AiFinOpsPolicy) => void;
}) {
  const heading = useId();
  const [threshold, setThreshold] = useState('');
  const number = Number(threshold);
  const canAdd = Number.isInteger(number) && number >= 1 && number <= 100 &&
    !value.alertThresholds.includes(number) && value.alertThresholds.length < 10;

  return <section aria-labelledby={heading} className="space-y-3 border-t border-slate-200 pt-4">
    <h3 id={heading} className="text-sm font-bold">الاحتفاظ والتنبيهات والتوقعات</h3>
    <div className="grid gap-2 sm:grid-cols-2">
      <label className="grid min-w-0 gap-1 text-sm font-semibold">الاحتفاظ بسجل الاستهلاك بالأيام
        <input className={field} dir="ltr" type="number" min={0} max={3650} step={1} placeholder="إعداد الخادم"
          value={value.retentionDays ?? ''} onChange={event =>
            onChange({ ...value, retentionDays: event.target.value === '' ? null : Number(event.target.value) })} />
      </label>
      <p className="self-end text-xs leading-relaxed text-slate-700">المدة من 32 إلى 3650 يومًا. الصفر للاحتفاظ الدائم. تقليل المدة يطبّق الحذف الدوري على السجل الأقدم.</p>
    </div>
    {dashboard && <p className="text-xs text-slate-700">
      المدة المطبّقة {dashboard.retentionDays ? dashboard.retentionDays.toLocaleString('ar') + ' يومًا' : 'الاحتفاظ الدائم'}.
      {dashboard.retentionFloor && ' أقدم نطاق محتفظ به ' + time.format(new Date(dashboard.retentionFloor)) + ' UTC.'}
    </p>}
    <div className="flex flex-wrap items-end gap-2">
      <label className="grid max-w-52 gap-1 text-sm font-semibold">نسبة إنفاق لإرسال تنبيه
        <input className={field} dir="ltr" type="number" min={1} max={100} step={1} value={threshold}
          onChange={event => setThreshold(event.target.value)} />
      </label>
      <button type="button" className={button} disabled={!canAdd}
        onClick={() => { onChange({ ...value, alertThresholds: [...value.alertThresholds, number] }); setThreshold(''); }}>
        إضافة نسبة للميزانية
      </button>
    </div>
    {!!value.alertThresholds.length && <ul aria-label="نسب تنبيه الميزانية" className="flex flex-wrap gap-2">
      {[...value.alertThresholds].sort((a, b) => a - b).map(item => <li key={item}>
        <button type="button" className={button} aria-label={'إزالة تنبيه نسبة ' + item}
          onClick={() => onChange({ ...value, alertThresholds: value.alertThresholds.filter(current => current !== item) })}>
          {item.toLocaleString('ar')}٪ · إزالة
        </button>
      </li>)}
    </ul>}
    {!!dashboard?.alerts.length && <ul aria-label="التنبيهات الحالية" className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
      {dashboard.alerts.map(alert => <li key={alert.id}>بلغ الإنفاق والمحجوز {alert.threshold.toLocaleString('ar')}٪ من حد الميزانية {periods[alert.period]} <bdi>{alert.currency}</bdi>.</li>)}
    </ul>}
    {!!dashboard?.forecasts.length && <ul aria-label="توقعات الإنفاق" className="divide-y divide-slate-200 rounded-lg border border-slate-200">
      {dashboard.forecasts.map(forecast => <Forecast key={forecast.currency + forecast.period} forecast={forecast} />)}
    </ul>}
  </section>;
}

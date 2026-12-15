import { useId, useState } from 'react';
import { aiFinOpsPolicySchema, type AiBudgetForecast, type AiFinOpsDashboard, type AiFinOpsPolicy } from '../../shared/aiFinOps';
import type { AiServicePreferences } from '../../shared/aiServicePreferences';

const field = 'min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600';
const button = 'min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60';
const periods = { daily: 'اليومي', monthly: 'الشهري' } as const;
const time = new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
const forecastText = {
  'insufficient-history': 'بيانات غير كافية لحساب التوقع.',
  'unresolved-cost': 'توجد مبالغ قيد التسوية.',
  unverified: 'تعذّر التحقق من بيانات التوقع.',
};

type EstimatePreferences = Pick<AiServicePreferences, 'finOps' | 'meteringEnabled' | 'monetaryBudgets' | 'requireKnownAttemptCost'>;

export function estimateError({ finOps, meteringEnabled }: EstimatePreferences) {
  if (!meteringEnabled && (finOps.monthlyEstimateUsd !== undefined || finOps.providerManagedWebSearch))
    return 'فعّل تسجيل الاستهلاك أو امسح التقدير الشهري وألغِ خيار بحث الويب دون تعرفة.';
  if (!aiFinOpsPolicySchema.shape.monthlyEstimateUsd.safeParse(finOps.monthlyEstimateUsd).success)
    return 'أدخل مبلغًا موجبًا بالدولار مثل 10 أو 10.50، أو اترك التقدير الشهري فارغًا.';
  return '';
}

export function webSearchNotice({ finOps, meteringEnabled, monetaryBudgets, requireKnownAttemptCost }: EstimatePreferences) {
  if (!finOps.providerManagedWebSearch || !meteringEnabled) return '';
  if (requireKnownAttemptCost || monetaryBudgets.USD?.daily !== undefined || monetaryBudgets.USD?.monthly !== undefined)
    return 'الأولوية لسقف الإنفاق أو شرط ضمان التكلفة. سيبقى البحث دون تعرفة معطّلًا ما دامت هذه القيود سارية.';
  return 'يمكن للمخوّلين البحث عبر OpenAI دون تعرفة في مدار. قد يستمر المزوّد في احتساب رسوم بعد التنبيه. اضبط الحد الفعلي لدى المزوّد.';
}

export function AiEstimateFields({ preferences, dashboard, onChange }: {
  preferences: EstimatePreferences; dashboard?: AiFinOpsDashboard; onChange: (value: AiFinOpsPolicy) => void;
}) {
  const heading = useId();
  const { finOps, meteringEnabled } = preferences;
  const estimate = dashboard?.monthlyEstimate;
  const warning = webSearchNotice(preferences);
  const error = estimateError(preferences);
  return <section aria-labelledby={heading} dir="rtl" className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
    <h3 id={heading} className="text-sm font-bold">تقدير الإنفاق والتنبيه</h3>
    <div className="grid gap-2 sm:grid-cols-2">
      <label className="grid min-w-0 gap-1 text-sm font-semibold">التقدير الشهري بالدولار (اختياري)
        <input className={field} dir="ltr" inputMode="decimal" maxLength={31} placeholder="10"
          aria-describedby={heading + '-estimate ' + heading + '-help'} aria-invalid={!!error && finOps.monthlyEstimateUsd !== undefined}
          disabled={!meteringEnabled && finOps.monthlyEstimateUsd === undefined}
          value={finOps.monthlyEstimateUsd ?? ''} onChange={event =>
            onChange({ ...finOps, monthlyEstimateUsd: event.target.value || undefined })} />
      </label>
      <p id={heading + '-estimate'} className="self-end text-xs leading-relaxed text-slate-700">
        ينبّهك مدار عند بلوغ هذا المبلغ دون إيقاف الطلبات. يجمع الإنفاق المسجّل بالدولار، بما فيه التكاليف التقديرية.
      </p>
    </div>
    {estimate && <div className="space-y-1 text-xs leading-relaxed text-slate-700">
      <p>الإنفاق المسجّل هذا الشهر <bdi className="font-bold tabular-nums">{estimate.known} USD</bdi>
        {' '}من التقدير المحفوظ <bdi className="font-bold tabular-nums">{estimate.target} USD</bdi> · يتجدّد في {time.format(new Date(estimate.resetsAt))} UTC</p>
      {!!estimate.unknown && <p className="text-amber-900">محاولات غير مشمولة في المجموع لغياب السعر أو اختلاف العملة ({estimate.unknown.toLocaleString('ar')}).</p>}
      {estimate.incomplete && <p className="text-amber-900">سجل هذا الشهر غير مكتمل. قد يكون الإنفاق الفعلي أعلى.</p>}
    </div>}
    <label className="flex min-h-11 items-center gap-2 text-sm font-semibold">
      <input type="checkbox" checked={!!finOps.providerManagedWebSearch} aria-describedby={heading + '-search ' + heading + '-help'}
        disabled={!meteringEnabled && !finOps.providerManagedWebSearch}
        onChange={event => onChange({ ...finOps, providerManagedWebSearch: event.target.checked || undefined })} />
      السماح ببحث الويب المصرّح به عبر OpenAI دون تعرفة محلية
    </label>
    <div id={heading + '-search'} className="space-y-1 text-xs leading-relaxed">
      <p className="text-slate-700">قد تُحتسب رسوم على الطلبات مجهولة التكلفة. لا يفعّل هذا الخيار أي نموذج أو صلاحية جديدة.</p>
      {warning && <p role="status" className="font-semibold text-amber-900">{warning}</p>}
    </div>
    <div id={heading + '-help'} className="space-y-1 text-xs leading-relaxed">
      {!meteringEnabled && <a className="inline-block py-2 font-semibold text-blue-800 underline" href="#ai-settings-metering">فعّل تسجيل الاستهلاك لاستخدام هذين الخيارين</a>}
      {error && <p role="alert" className="font-semibold text-rose-700">{error}</p>}
    </div>
  </section>;
}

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
    {value.monthlyEstimateUsd && <p className="text-xs text-slate-700">
      تنطبق النسب على التقدير الشهري وأي سقف مالي مضبوط. يرسل مدار تنبيهًا عند بلوغ التقدير الشهري كاملًا حتى لو لم تضف أي نسبة.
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
      {dashboard.alerts.map(alert => <li key={alert.id}>{alert.source === 'monthly-estimate'
        ? <>بلغ الإنفاق المسجّل {alert.threshold.toLocaleString('ar')}٪ من التقدير الشهري بالدولار. هذا التنبيه لا يوقف الطلبات.</>
        : <>بلغ الإنفاق والمحجوز {alert.threshold.toLocaleString('ar')}٪ من حد الميزانية {periods[alert.period]} <bdi>{alert.currency}</bdi>.</>}</li>)}
    </ul>}
    {!!dashboard?.forecasts.length && <ul aria-label="توقعات الإنفاق" className="divide-y divide-slate-200 rounded-lg border border-slate-200">
      {dashboard.forecasts.map(forecast => <Forecast key={forecast.currency + forecast.period} forecast={forecast} />)}
    </ul>}
  </section>;
}

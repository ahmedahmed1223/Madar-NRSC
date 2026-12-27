import { GregorianDateField } from '../common/GregorianDateReadback';
import { useId, useState } from 'react';
import { aiServiceTextTariffs, aiServiceProviders, type AiServicePreferences } from '../../shared/aiServicePreferences';
import { useSettingsFormGuard } from '../../hooks/useSettingsFormGuard';

type Rules = AiServicePreferences['monetaryBudgets'];
type Tariffs = NonNullable<AiServicePreferences['textTariffs']>;
type Rate = Tariffs[number];
type Period = 'daily' | 'monthly';
export type AiSpendSnapshot = {
  status: 'available' | 'unverified';
  budgets: { currency: string; period: Period; limit: string; spent: string; held: string;
    unresolved: string; remaining: string; resetsAt: string; blocked: boolean }[];
};

const periodNames: Record<Period, string> = { daily: 'يومي', monthly: 'شهري' };
const providerNames = { openai: 'OpenAI', gemini: 'Gemini', openrouter: 'OpenRouter', anthropic: 'Anthropic', deepseek: 'DeepSeek', ollama: 'Ollama', custom: 'مزوّد مخصّص' };
const field = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600';
const button = 'min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60';
const timestamp = new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
const starter = (): Rate => ({
  provider: 'openai', modelId: '', currency: 'USD', priceRef: '', pricedAt: '', validUntil: '',
  inputPerMillion: '', outputPerMillion: '',
});

export function AiMonetaryBudgetFields({ value, spend, onChange }: {
  value: Rules; spend?: AiSpendSnapshot; onChange: (value: Rules) => void;
}) {
  const heading = useId();
  const chooseCap = (period: Period, amount: string) => {
    const USD = { ...value.USD };
    if (amount === '') delete USD[period]; else USD[period] = amount;
    onChange(Object.keys(USD).length ? { USD } : {});
  };
  return <section className="space-y-3 border-t border-slate-200 pt-4" aria-labelledby={heading}>
    <h3 id={heading} className="text-sm font-bold">ميزانية الإنفاق بالدولار</h3>
    <p className="text-xs leading-relaxed text-slate-700"><strong>يُلزم مدار المؤسسة بأي حدّ تدخله هنا.</strong> اترك الحقلين فارغين للاكتفاء بالتنبيه. الصفر يوقف الطلبات. يتطلب ضبط سقف مالي تعرفة سارية وحدًا أعلى مثبتًا لتكلفة المحاولة. تتجدّد الحدود بتوقيت UTC.</p>
    <div className="grid gap-2 sm:grid-cols-2">
      {(['daily', 'monthly'] as const).map(period => <label key={period} className="grid gap-1 text-sm font-semibold">
        الحد {periodNames[period] === 'يومي' ? 'اليومي' : 'الشهري'}
        <input className={field} dir="ltr" inputMode="decimal" placeholder="غير محدد"
          maxLength={31} value={value.USD?.[period] ?? ''} onChange={event => chooseCap(period, event.target.value)} />
      </label>)}
    </div>
    {spend?.status === 'unverified' && <p role="status" className="text-xs text-amber-800">تعذّر التحقق من إجمالي الميزانية الحالي.</p>}
    {!!spend?.budgets.length && <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 px-3">
      {spend.budgets.map(item => <li key={item.currency + item.period} className="space-y-1 py-2">
        <p className="text-sm font-semibold">الرصيد {periodNames[item.period]} <bdi className="tabular-nums">{item.remaining} {item.currency}</bdi></p>
        <p className="text-xs text-slate-700">محسوب <bdi>{item.spent}</bdi> · محجوز <bdi>{item.held}</bdi> · غير محسوم <bdi>{item.unresolved}</bdi> · يجدد {timestamp.format(new Date(item.resetsAt))} UTC</p>
        {item.blocked && <p className="text-xs font-semibold text-amber-800">توقفت الطلبات لهذه الميزانية إلى أن يُحسم تجاوز الحد.</p>}
      </li>)}
    </ul>}
  </section>;
}

export function AiTextTariffFields({ value, inherited = [], onChange }: {
  value: Tariffs | null; inherited?: Tariffs; onChange: (value: Tariffs | null) => void;
}) {
  const heading = useId();
  const rows = value ?? inherited;
  const [editor, setEditor] = useState<{ index: number; rate: Rate }>();
  const [error, setError] = useState('');
  useSettingsFormGuard(!!editor, false, () => { setEditor(undefined); setError(''); });
  const update = <Key extends keyof Rate>(key: Key, value: Rate[Key]) =>
    setEditor(current => current && { ...current, rate: { ...current.rate, [key]: value } });

  function prepare() {
    if (!editor) return;
    const { rate, index } = editor;
    const row = { ...rate, maxChargePerAttempt: rate.maxChargePerAttempt || undefined };
    const next = index < 0 ? [...rows, row] : rows.map((current, position) => position === index ? row : current);
    if (!aiServiceTextTariffs.safeParse(next).success) {
      setError('راجع المبالغ والمعرّفات وتواريخ الصلاحية. لا تتداخل مدد تعريفتين لنفس المزوّد والنموذج.');
      return;
    }
    onChange(next);
    setEditor(undefined);
    setError('');
  }

  return <section aria-labelledby={heading} className="space-y-3 border-t border-slate-200 pt-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 id={heading} className="text-sm font-bold">تسعير النماذج</h3>
      {!editor && <button type="button" className={button} onClick={() => setEditor({ index: -1, rate: starter() })}>إضافة تعرفة نموذج</button>}
    </div>
    <p className="text-xs leading-relaxed text-slate-700">
      {value === null ? 'تسري تعريفات الخادم حتى تحفظ تعريفاتك من مدار.' : 'تسري التعريفات المحفوظة من مدار حسب تاريخ صلاحيتها.'}
      {' '}يمكن ضبط أسعار الإدخال والإخراج لكل مليون وحدة. استخدم سقف المحاولة فقط عندما يضمن المزوّد هذا الحد للاستخدام المسموح.
    </p>
    {!rows.length && <p className="text-xs text-slate-700">لا توجد تعرفات مسجّلة.</p>}
    {!!rows.length && <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 px-3">
      {rows.map((rate, index) => <li key={rate.provider + '/' + rate.modelId + '/' + rate.priceRef + index}
        className="flex flex-wrap items-center justify-between gap-2 py-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold">{providerNames[rate.provider]} · <bdi className="break-all">{rate.modelId}</bdi></p>
          <p className="text-xs text-slate-700">حد المحاولة {rate.maxChargePerAttempt ? <bdi>{rate.maxChargePerAttempt} {rate.currency}</bdi> : 'غير محدد'} · حتى <bdi>{rate.validUntil.slice(0, 10)}</bdi></p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} aria-label={'تعديل تعرفة ' + rate.modelId} disabled={!!editor}
            onClick={() => setEditor({ index, rate })}>تعديل</button>
          <button type="button" className={button} aria-label={'إزالة تعرفة ' + rate.modelId} disabled={!!editor}
            onClick={() => onChange(rows.filter((_, position) => position !== index))}>إزالة من المسودة</button>
        </div>
      </li>)}
    </ul>}
    {editor && <div className="space-y-3 rounded-lg border border-slate-200 p-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid gap-1 text-xs font-semibold">المزوّد
          <select className={field} value={editor.rate.provider} onChange={event => update('provider', event.target.value as Rate['provider'])}>
            {aiServiceProviders.map(provider => <option key={provider} value={provider}>{providerNames[provider]}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-xs font-semibold">معرّف النموذج
          <input className={field} dir="ltr" value={editor.rate.modelId} onChange={event => update('modelId', event.target.value)} />
        </label>
        <label className="grid gap-1 text-xs font-semibold">العملة
          <input className={field} dir="ltr" maxLength={3} value={editor.rate.currency} onChange={event => update('currency', event.target.value.toUpperCase())} />
        </label>
        <label className="grid gap-1 text-xs font-semibold">مرجع التعرفة
          <input className={field} dir="ltr" value={editor.rate.priceRef} onChange={event => update('priceRef', event.target.value)} />
        </label>
        {([['pricedAt', 'تاريخ بدء التعرفة'], ['validUntil', 'تاريخ نهاية التعرفة']] as const).map(([key, label]) =>
          <label key={key} className="grid gap-1 text-xs font-semibold">{label} UTC
            <GregorianDateField className={field} type="datetime-local" dir="ltr" value={editor.rate[key].slice(0, 16)}
              onChange={event => update(key, event.target.value ? event.target.value + ':00.000Z' : '')} />
          </label>)}
        {([['inputPerMillion', 'سعر مليون وحدة إدخال'], ['outputPerMillion', 'سعر مليون وحدة إخراج'],
          ['maxChargePerAttempt', 'أقصى تكلفة للمحاولة']] as const).map(([key, label]) =>
          <label key={key} className="grid gap-1 text-xs font-semibold">{label}
            <input className={field} dir="ltr" inputMode="decimal" maxLength={31} value={editor.rate[key] ?? ''}
              onChange={event => update(key, event.target.value)} />
          </label>)}
      </div>
      {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} onClick={prepare}>إدراج التعرفة في المسودة</button>
        <button type="button" className={button} onClick={() => { setEditor(undefined); setError(''); }}>إلغاء تعديل التعرفة</button>
      </div>
    </div>}
    {value !== null && !editor && <button type="button" className={button} onClick={() => onChange(null)}>استخدام تعرفات الخادم</button>}
  </section>;
}

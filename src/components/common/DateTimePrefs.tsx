import { useSettingsFormGuard } from '../../hooks/useSettingsFormGuard';
import { FormSaveBar } from './FormSaveBar';
import React, { useEffect, useState } from 'react';
import { Check, RotateCcw } from 'lucide-react';
import {
  DEFAULT_DATE_SETTINGS,
  DateTimeSettings,
  appLocale,
  formatDay,
  getDateSettings,
  onDateFormat,
  sanitizeDateSettings,
  validZone,
} from '../../shared/dateFormat';
import { apiService } from '../../services/api';
import { deviceDiffersFromStation } from '../../shared/dates';
import { confirmSaved } from '../../services/confirmSave';
import { SINGLETON_ID } from '../../shared/collections';

type Option<V> = { value: V; label: string; hint?: string };

function Choice<K extends keyof DateTimeSettings>({
  field,
  title,
  options,
  draft,
  onPick,
  disabled,
}: {
  field: K;
  title: string;
  options: Option<DateTimeSettings[K]>[];
  draft: DateTimeSettings;
  onPick: (patch: Partial<DateTimeSettings>) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset className="space-y-1.5" disabled={disabled}>
      <legend className="text-xs font-bold text-slate-700 mb-1">{title}</legend>
      <div role="radiogroup" aria-label={title} className="flex flex-wrap gap-1.5">
        {options.map((o) => {
          const on = draft[field] === o.value;
          return (
            <button
              key={String(o.value)}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => onPick({ [field]: o.value } as Partial<DateTimeSettings>)}
              className={`px-3 py-1.5 rounded-xl border text-xs text-right disabled:opacity-60 ${
                on ? 'border-blue-500 bg-blue-50 text-blue-800 font-bold ring-1 ring-blue-200' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <span className="block">{o.label}</span>
              {o.hint && <span className="block text-2xs font-normal text-slate-500 tabular-nums">{o.hint}</span>}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

/**
 * «التاريخ والوقت» for the whole station: digits, calendar, clock, date style and whether
 * everyone works in the station's time zone. Saved on the server; applies to every colleague.
 */
export const StationDateTimeSettings: React.FC<{ canEdit: boolean }> = ({ canEdit }) => {
  const settings = apiService.getSettings() as any;
  const [draft, setDraft] = useState<DateTimeSettings>(() => sanitizeDateSettings(settings?.dateTime));
  const [baseline, setBaseline] = useState(draft);
  const [now, setNow] = useState(() => new Date());
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string }>();
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  useSettingsFormGuard(canEdit && dirty, saving);
  useEffect(() => onDateFormat(() => {
    if (saving || dirty) return;
    const current = getDateSettings();
    setDraft(current);
    setBaseline(current);
  }), [saving, dirty]);
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  const zone = validZone(settings?.defaultTimezone);
  const pick = (patch: Partial<DateTimeSettings>) => { setFeedback(undefined); setDraft(d => ({ ...d, ...patch })); };
  const time = (p: DateTimeSettings, withSeconds = p.clockSeconds) =>
    now.toLocaleTimeString(appLocale(p), {
      ...(p.timeBasis === 'station' && zone ? { timeZone: zone } : {}),
      hour: '2-digit',
      minute: '2-digit',
      ...(withSeconds ? { second: '2-digit' } : {}),
    });
  const day = (p: DateTimeSettings) =>
    now.toLocaleDateString(appLocale(p), {
      ...(p.timeBasis === 'station' && zone ? { timeZone: zone } : {}),
      weekday: 'long',
      ...(p.dateStyle === 'numeric' ? { day: '2-digit', month: '2-digit', year: 'numeric' } : { day: 'numeric', month: 'long', year: 'numeric' }),
    });

  const save = async () => {
    if (saving || !dirty || !canEdit) return;
    setSaving(true);
    setFeedback(undefined);
    try {
      apiService.saveSettings({ dateTime: draft });
      if (await confirmSaved('settings', SINGLETON_ID, 'حُفظت إعدادات التاريخ والوقت وتُطبَّق على كل الزملاء')) {
        setBaseline(draft);
        setFeedback({ ok: true, text: 'أكّد الخادم حفظ التاريخ والوقت.' });
      } else {
        setFeedback({ ok: false, text: 'لم يؤكد الخادم الحفظ. القيم المدخلة متاحة لإعادة المحاولة.' });
      }
    } catch (error) {
      setFeedback({ ok: false, text: error instanceof Error ? error.message : 'تعذّر حفظ إعدادات الوقت.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
        <p className="text-2xs font-bold text-slate-500 mb-1">معاينة التاريخ والساعة</p>
        <p className="text-lg font-bold text-slate-900 tabular-nums">{time(draft)}</p>
        <p className="text-sm font-bold text-slate-700">{day(draft)}</p>
        {zone && deviceDiffersFromStation(zone, now) && <div className="mt-2 text-sm">
          {([['المحطة', zone], ['الجهاز', Intl.DateTimeFormat().resolvedOptions().timeZone]] as const).map(([label, timeZone]) =>
            <p key={label}>{label} · <bdi>{timeZone}</bdi> · {now.toLocaleString(appLocale(draft), { timeZone, dateStyle: 'short', timeStyle: 'short' })}</p>)}
        </div>}
        <p className="text-xs text-slate-500 tabular-nums mt-0.5">
          آخر تحديث: {now.toLocaleString(appLocale(draft), { ...(draft.timeBasis === 'station' && zone ? { timeZone: zone } : {}), day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
        </p>
      </div>

      <Choice
        field="timeBasis"
        title="التوقيت المعتمد"
        draft={draft}
        onPick={pick}
        disabled={!canEdit || saving}
        options={[
          { value: 'station', label: 'توقيت المحطة الموحد', hint: zone ? `كل الأجهزة تعرض وتُدخل الأوقات بتوقيت ${zone}` : 'حدد المنطقة الزمنية للمحطة أولاً' },
          { value: 'device', label: 'توقيت جهاز كل زميل', hint: 'مع تنبيه عند اختلافه عن المحطة' },
        ]}
      />
      <Choice
        field="calendar"
        title="تقويم العرض"
        draft={draft}
        onPick={pick}
        disabled={!canEdit || saving}
        options={[
          { value: 'gregory', label: 'ميلادي (الافتراضي)', hint: formatDay(now, { ...draft, calendar: 'gregory' }) },
          { value: 'islamic-umalqura', label: 'هجري (أم القرى)', hint: formatDay(now, { ...draft, calendar: 'islamic-umalqura' }) },
          { value: 'system', label: 'حسب النظام', hint: formatDay(now, { ...draft, calendar: 'system' }) },
        ]}
      />
      <p className="text-xs leading-5 text-slate-600">
        {draft.calendar === 'system' && 'يعرض كل متصفّح التاريخ بتقويم الجهاز مع أرقام المحطة. '}
        يغيّر التقويم طريقة عرض التاريخ فقط. تحدّد المنطقة الزمنية التوقيت المعتمد، وقد يظهر منتقي التاريخ في المتصفّح بالميلادي حتى عند العرض بالهجري.
      </p>
      <Choice
        field="dateStyle"
        title="صيغة التاريخ"
        draft={draft}
        onPick={pick}
        disabled={!canEdit || saving}
        options={[
          { value: 'long', label: 'اسم الشهر', hint: formatDay(now, { ...draft, dateStyle: 'long' }) },
          { value: 'numeric', label: 'أرقام', hint: formatDay(now, { ...draft, dateStyle: 'numeric' }) },
        ]}
      />
      <Choice
        field="hourCycle"
        title="نظام الساعة"
        draft={draft}
        onPick={pick}
        disabled={!canEdit || saving}
        options={[
          { value: 'h23', label: '24 ساعة', hint: time({ ...draft, hourCycle: 'h23' }, false) },
          { value: 'h12', label: '12 ساعة (ص/م)', hint: time({ ...draft, hourCycle: 'h12' }, false) },
        ]}
      />
      <Choice
        field="digits"
        title="الأرقام"
        draft={draft}
        onPick={pick}
        disabled={!canEdit || saving}
        options={[
          { value: 'latn', label: 'لاتينية', hint: '0123456789' },
          { value: 'arab', label: 'عربية مشرقية', hint: '٠١٢٣٤٥٦٧٨٩' },
        ]}
      />
      <Choice
        field="clockSeconds"
        title="الثواني في الساعة"
        draft={draft}
        onPick={pick}
        disabled={!canEdit || saving}
        options={[
          { value: true, label: 'إظهار الثواني' },
          { value: false, label: 'ساعات ودقائق فقط' },
        ]}
      />

      {!canEdit && <p className="text-sm text-slate-600">تعديل هذه الإعدادات متاح لمدير النظام.</p>}
      {feedback && !feedback.ok && <p role="alert" className="text-sm text-rose-800">{feedback.text}</p>}
      {canEdit && <FormSaveBar saving={saving} status={feedback?.ok ? feedback.text : dirty ? 'تعديلات بانتظار الحفظ' : undefined}>
        <button type="button" disabled={saving} onClick={() => pick(DEFAULT_DATE_SETTINGS)}
          className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50">
          <RotateCcw size={16} aria-hidden="true" /> القيم الافتراضية
        </button>
        <button type="button" disabled={!dirty || saving} onClick={save}
          className="inline-flex min-h-11 items-center gap-1 rounded-lg bg-blue-700 px-4 text-sm font-bold text-white hover:bg-blue-800 disabled:opacity-50">
          <Check size={16} aria-hidden="true" /> حفظ للجميع
        </button>
        <button type="button" disabled={!dirty || saving} onClick={() => { setDraft(baseline); setFeedback(undefined); }}
          className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
          إلغاء التغييرات
        </button>
      </FormSaveBar>}
    </div>
  );
};

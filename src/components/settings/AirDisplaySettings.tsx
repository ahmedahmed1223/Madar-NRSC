import { FormSaveBar } from '../common/FormSaveBar';
import { useState } from 'react';
import { Save } from 'lucide-react';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { SINGLETON_ID } from '../../shared/collections';
import { airDisplayDefault, type AirDisplayMode } from '../../shared/airDisplay';
import { useFormDraft } from '../../hooks/useFormDraft';
import { useSettingsFormGuard } from '../../hooks/useSettingsFormGuard';
import { AirScriptPanel } from '../onair/AirScriptPanel';

export function AirDisplaySettings() {
  const [values, setValues] = useState(() => ({ onAirDisplayMode: airDisplayDefault(apiService.getSettings(), 'onAir'), studioDisplayMode: airDisplayDefault(apiService.getSettings(), 'studio'), allowOfflineScriptEdits: !!apiService.getSettings().allowOfflineScriptEdits }));
  const [baseline, setBaseline] = useState(values);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [width, setWidth] = useState(1920);
  const [sample, setSample] = useState('نشرة المساء من استديو MADAR 2\nموعد اللقاء الساعة 20:30\nنعود بعد الفاصل');
  const [target, setTarget] = useState<'onAirDisplayMode' | 'studioDisplayMode'>('studioDisplayMode');
  const draft = useFormDraft(`air-display:${apiService.getCurrentUser().id}`, true, values, setValues);
  const dirty = JSON.stringify(values) !== JSON.stringify(baseline);
  function discard() {
    draft.clearDraft(baseline);
    setValues(baseline);
    setError('');
    setSaved(false);
  }
  useSettingsFormGuard(dirty, saving, discard);
  return <section className="py-4 space-y-4" aria-label="إعدادات عرض الهواء">
    <h2 className="text-lg font-bold">عرض الهواء</h2>
    <form onSubmit={async e => {
      e.preventDefault(); if (saving) return;
      const latest = apiService.getSettings();
      if (!!latest.allowOfflineScriptEdits !== baseline.allowOfflineScriptEdits) { setError('تغير خيار التعديل المحلي؛ أعد فتح الإعدادات'); return; }
      if (airDisplayDefault(latest, 'onAir') !== baseline.onAirDisplayMode || airDisplayDefault(latest, 'studio') !== baseline.studioDisplayMode) { setError('تغيرت خيارات العرض لدى زميل آخر؛ أعد فتح الإعدادات لمراجعتها.'); return; }
      setSaving(true); setSaved(false); setError('');
      try {
        apiService.saveSettings({
          ...(values.onAirDisplayMode !== baseline.onAirDisplayMode && { onAirDisplayMode: values.onAirDisplayMode }),
          ...(values.studioDisplayMode !== baseline.studioDisplayMode && { studioDisplayMode: values.studioDisplayMode }),
          ...(values.allowOfflineScriptEdits !== baseline.allowOfflineScriptEdits && { allowOfflineScriptEdits: values.allowOfflineScriptEdits }),
        });
        const result = await dataStore.awaitWrite('settings', SINGLETON_ID);
        if (!result.ok) throw new Error(result.message || 'لم يؤكد الخادم الحفظ');
        setBaseline(values); draft.clearDraft(); setSaved(true);
      } catch (err) { setError(err instanceof Error ? err.message : 'تعذر حفظ الإعدادات'); }
      finally { setSaving(false); }
    }} className="space-y-4">
      <fieldset disabled={saving} className="grid sm:grid-cols-2 gap-4">
        {([{ key: 'onAirDisplayMode', label: 'عرض الكنترول الافتراضي' }, { key: 'studioDisplayMode', label: 'عرض الاستديو الافتراضي' }] as const).map(item => <label key={item.key} className="block text-sm">{item.label}<select aria-label={item.label} value={values[item.key]} onChange={e => { setTarget(item.key); setValues(old => ({ ...old, [item.key]: e.target.value as AirDisplayMode })); setSaved(false); }} className="mt-1 w-full min-h-11 px-3 border border-slate-300 rounded-lg bg-white"><option value="OPERATIONAL">تشغيلي</option><option value="TEXT">نص المذيع</option></select></label>)}
      </fieldset>
      <section className="space-y-2" aria-label="معاينة العرض">
        <div className="flex flex-wrap gap-3 items-center">
          <label>معاينة <select className="border p-2 rounded-lg" value={target} onChange={e => setTarget(e.target.value as typeof target)}><option value="studioDisplayMode">الاستديو</option><option value="onAirDisplayMode">الكنترول</option></select></label>
          <label>مقاس الشاشة <select className="border p-2 rounded-lg" dir="ltr" value={width} onChange={e => setWidth(Number(e.target.value))}><option value={1920}>1920 × 1080</option><option value={1280}>1280 × 720</option></select></label>
        </div>
        <label className="block text-sm">نص التجربة المحلي<textarea className="block w-full max-w-xl rounded-lg border p-2" value={sample} rows={3} maxLength={600} onChange={e => setSample(e.target.value)} /></label>
        <svg viewBox={`0 0 ${width} ${width * 9 / 16}`} className="w-full max-w-3xl bg-slate-950 rounded-lg" aria-label="مثال نص المذيع">
          <foreignObject x="0" y="0" width={width} height={width * 9 / 16}>
            <div className="p-12 text-white" dir="rtl">
              <p className="text-3xl text-emerald-300 mb-6">{target === 'studioDisplayMode' ? 'الاستديو' : 'الكنترول'} · معاينة محلية</p>
              {values[target] === 'OPERATIONAL' && <p className="mb-8 text-4xl">الحالي · نشرة المساء 00:45 · التالي · الفاصل</p>}
              <AirScriptPanel script={sample} live={false} segmentId="local-preview" />
            </div>
          </foreignObject>
        </svg>
        <p className="text-sm">تُعتمد التغييرات عند حفظ إعدادات العرض فقط. {values.studioDisplayMode !== baseline.studioDisplayMode && 'يتغير عرض الاستديو. '} {values.onAirDisplayMode !== baseline.onAirDisplayMode && 'يتغير عرض الكنترول.'}</p>
      </section>
      <label className="flex items-center gap-2 min-h-11 text-sm"><input type="checkbox" disabled={saving} checked={!!values.allowOfflineScriptEdits} onChange={e => { setValues(old => ({ ...old, allowOfflineScriptEdits: e.target.checked })); setSaved(false); }}/>السماح بتعديل نصوص النسخة المحلية وموجز إعداد الحلقة</label>
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      <FormSaveBar draft={draft} saving={saving} status={saved ? 'حُفظت إعدادات العرض' : undefined}>
        <button type="submit" disabled={!dirty || saving} className="min-h-11 px-4 rounded-lg bg-blue-600 text-white inline-flex items-center gap-2 disabled:opacity-50">
          <Save className="w-4 h-4" aria-hidden="true" />{saving ? 'جارٍ الحفظ…' : 'حفظ إعدادات العرض'}
        </button>
        <button type="button" disabled={!dirty || saving} onClick={discard}
          className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">إلغاء التغييرات</button>
        <button type="button" disabled={saving} onClick={() => { setValues({ onAirDisplayMode: 'OPERATIONAL', studioDisplayMode: 'TEXT', allowOfflineScriptEdits: false }); setError(''); setSaved(false); }}
          className="min-h-11 px-3 text-blue-700">استعادة العرض الافتراضي</button>
      </FormSaveBar>
    </form>
  </section>;
}

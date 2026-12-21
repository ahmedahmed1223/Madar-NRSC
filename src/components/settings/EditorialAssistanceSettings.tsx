import { useState } from 'react';
import { apiService } from '../../services/api';
import { confirmSaved } from '../../services/confirmSave';
import { useSettingsFormGuard } from '../../hooks/useSettingsFormGuard';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { stationsOf } from '../../shared/stations';
import { assistanceFor, type EditorialAssistance } from '../../shared/editorialAssistance';
import { SINGLETON_ID } from '../../shared/collections';

export function EditorialAssistanceSettings() {
  const stations = stationsOf(apiService.getSettings());
  const read = (): EditorialAssistance => apiService.getSettings().editorialAssistance ?? {};
  const [base, setBase] = useState(read);
  const [draft, setDraft] = useState(base);
  const [station, setStation] = useState(stations[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const dirty = JSON.stringify(base) !== JSON.stringify(draft);
  const discard = () => { const current = read(); setBase(current); setDraft(current); setMessage(''); };
  useSettingsFormGuard(dirty, busy, discard);
  useUnsavedChangesGuard(dirty);
  if (!station) return null;
  const values = assistanceFor(draft, station);
  const change = (delta: Partial<typeof values>) => {
    setDraft({ ...draft, [station]: { ...values, ...delta } });
    setMessage('');
  };
  async function save() {
    if (!dirty || busy) return;
    if (JSON.stringify(read()) !== JSON.stringify(base)) {
      setMessage('تغيّرت الإعدادات في جلسة أخرى. ألغِ تعديلاتك لقراءة القيم الحديثة.'); return;
    }
    setBusy(true); setMessage('');
    try {
      apiService.saveSettings({ editorialAssistance: draft });
      if (await confirmSaved('settings', SINGLETON_ID, 'حُفظت إعدادات المصادر والبرقيات')) discard();
      else setMessage('لم يؤكد الخادم الحفظ. راجع الاتصال ثم حدّث الإعدادات.');
    } catch { setMessage('تعذّر حفظ الخيارات. راجع الصلاحيات والاتصال.'); }
    finally { setBusy(false); }
  }
  return <fieldset disabled={busy} className="grid gap-3 rounded-xl border border-slate-300 p-4 text-sm dark:border-slate-600">
    <legend className="px-2 font-bold">أدلة الأخبار وفرز البرقيات</legend>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="grid gap-1">المحطة
        <select className="min-h-11 rounded-lg border bg-white px-2 dark:bg-slate-900" value={station} onChange={e => setStation(e.target.value)}>
          {stations.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>
      <label className="grid gap-1">الحد الأدنى لمواد الملخص الموثّق
        <select className="min-h-11 rounded-lg border bg-white px-2 dark:bg-slate-900" value={values.minimumSources}
          onChange={e => change({ minimumSources: Number(e.target.value) })}>
          {[2, 3, 4, 5, 6].map(n => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
    </div>
    <label className="flex items-center gap-2"><input type="checkbox" checked={values.wireSuggestions}
      onChange={e => change({ wireSuggestions: e.target.checked })} />اقتراح الأولوية أو التغطية للبرقيات الجديدة</label>
    <p>تستخدم الاقتراحات كلمات المتابعة وتصنيفات المصدر محليًا. لا تُرسل البرقية إلى مزوّد خارجي.</p>
    {message && <p role="alert">{message}</p>}
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={!dirty} onClick={() => void save()} className="min-h-10 rounded-lg bg-blue-700 px-3 text-white disabled:opacity-50">حفظ خيارات الأدلة والبرقيات</button>
      <button type="button" disabled={!dirty} onClick={discard} className="min-h-10 px-3 disabled:opacity-50">إلغاء التغييرات</button>
    </div>
  </fieldset>;
}

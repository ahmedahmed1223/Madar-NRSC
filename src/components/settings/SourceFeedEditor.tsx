import { stationsOf } from '../../shared/stations';
import { departmentOptionLabel, departmentsOf } from '../../shared/departments';
import React, { useRef, useState } from 'react';
import { Rss, Loader2, CheckCircle2, AlertTriangle } from 'lucide-react';
import type { NewsSource } from '../../types';
import { apiService } from '../../services/api';

interface SourceFeedEditorProps {
  source: NewsSource;
  onSave: (source: Partial<NewsSource>) => boolean | Promise<boolean>;
  onClose: () => void;
}

/** Attaches an RSS/Atom feed to a news source; the server polls it into the wire desk. */
export const SourceFeedEditor: React.FC<SourceFeedEditorProps> = ({ source, onSave, onClose }) => {
  const [feedUrl, setFeedUrl] = useState(source.feedUrl || '');
  const [mode, setMode] = useState<'web' | 'feed'>(source.monitorTransport || 'feed');
  const [recipient, setRecipient] = useState<'' | 'user' | 'department'>(source.monitorRule?.recipient || '');
  const [destination, setDestination] = useState(source.monitorRule?.id || '');
  const [keywords, setKeywords] = useState(source.monitorRule?.keywords?.join('، ') || '');
  const [urgentOnly, setUrgentOnly] = useState(!!source.monitorRule?.urgentOnly);
  const users = apiService.getUsers().filter(user => user.isActive !== false);
  const settings = apiService.getSettings();
  const stations = stationsOf(settings);
  const departments = departmentsOf(settings).filter(department => !department.archived);
  const [enabled, setEnabled] = useState(source.feedEnabled ?? true);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const busy = useRef(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; sample?: string[]; sampleText?: string[] } | null>(null);

  const validUrl = /^https?:\/\/\S+$/i.test(feedUrl.trim());

  const handleTest = async () => {
    setTesting(true);
    setResult(null);
    try {
      const r = await apiService.testFeed(feedUrl.trim(), mode);
      setResult({ ok: true, text: `${mode === 'web' ? 'صفحة قابلة للقراءة' : 'خلاصة صالحة'}${r.title ? `: ${r.title}` : ''} (${r.itemCount} مادة)`, sample: r.sample, sampleText: r.sampleText });
    } catch (err: any) {
      setResult({ ok: false, text: err?.message || 'تعذر قراءة الخلاصة' });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    if (busy.current || testing) return;
    const url = feedUrl.trim();
    if (url && !validUrl) return;
    const words = keywords.split(/[,،]/).map(word => word.trim()).filter(Boolean);
    if (recipient && (!destination || words.length > 20 || words.some(word => word.length > 80))) {
      setSaveError('اختر المستلم وحدد حتى 20 كلمة مفتاحية، بحد أقصى 80 حرفًا للكلمة');
      return;
    }
    busy.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      if (await onSave({ id: source.id, feedUrl: url || undefined, feedEnabled: !!url && enabled, monitorTransport: mode,
        monitorRule: recipient ? { recipient, id: destination, keywords: words, urgentOnly: mode === 'feed' && urgentOnly } : null })) onClose();
      else setSaveError('لم يؤكد الخادم الحفظ؛ الرابط باقٍ لإعادة المحاولة');
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'تعذر حفظ الخلاصة');
    } finally { busy.current = false; setSaving(false); }
  };

  return (
    <div className="mt-2 p-3 bg-white border border-blue-200 rounded-xl space-y-2">
      <label className="grid gap-1 text-sm font-semibold">نوع المتابعة
        <select className="min-h-11 w-full rounded-lg border border-slate-300 px-3" value={mode} disabled={saving || testing}
          onChange={event => { setMode(event.target.value === 'web' ? 'web' : 'feed'); setResult(null); }}>
          <option value="feed">خلاصة RSS أو Atom (وكالة أو موقع أو منصة)</option>
          <option value="web">تغيّر محتوى صفحة ويب عامة</option>
        </select>
      </label>
      <label htmlFor={`feed-url-${source.id}`} className="flex items-center gap-1.5 font-bold text-slate-700">
        <Rss className="w-3.5 h-3.5 text-orange-500" />
        {mode === 'web' ? 'رابط صفحة الويب' : 'رابط خلاصة RSS / Atom'}
      </label>
      <input
        id={`feed-url-${source.id}`}
        type="url"
        dir="ltr"
        value={feedUrl}
        disabled={saving || testing}
        onChange={(e) => {
          setFeedUrl(e.target.value);
          setResult(null);
        }}
        placeholder={mode === 'web' ? 'https://agency.example/news' : 'https://agency.example/rss.xml'}
        className="w-full min-h-11 px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs font-mono focus:outline-hidden focus:ring-2 focus:ring-blue-500"
      />
      <label className="flex items-center gap-2 text-slate-600">
        <input type="checkbox" disabled={saving || testing} checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        {mode === 'web' ? 'تسجيل التغييرات بعد القراءة الأولى' : 'جلب المواد تلقائيًا إلى شاشة المصادر'}
      </label>
      <fieldset disabled={saving || testing || !enabled} className="grid gap-2 border-t border-slate-200 pt-2 sm:grid-cols-2">
        <legend className="text-sm font-bold text-slate-900">قاعدة تنبيه المصدر</legend>
        <label className="grid gap-1 text-sm">إرسال التنبيه إلى
          <select className="min-h-11 w-full rounded-lg border border-slate-300 px-3" value={recipient}
            onChange={event => { setRecipient(event.target.value as typeof recipient); setDestination(''); }}>
            <option value="">لا تنبيه مخصص</option><option value="user">موظف</option><option value="department">قسم</option>
          </select>
        </label>
        {recipient && <>
          <label className="grid gap-1 text-sm">{recipient === 'user' ? 'الموظف المستلم' : 'القسم المستلم'}
            <select className="min-h-11 w-full rounded-lg border border-slate-300 px-3" value={destination} onChange={event => setDestination(event.target.value)}>
              <option value="">اختر المستلم</option>
              {recipient === 'user' ? users.map(user => <option key={user.id} value={user.id}>{user.fullName}{user.stationId ? ' — ' + (stations.find(station => station.id === user.stationId)?.name || user.stationId) : ''}</option>)
                : departments.map(department => <option key={department.id} value={department.id}>{departmentOptionLabel(department, departments, stations, users)}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">كلمات مفتاحية مفصولة بفاصلة
            <input className="min-h-11 w-full rounded-lg border border-slate-300 px-3" value={keywords} onChange={event => setKeywords(event.target.value)} placeholder="اتركه فارغًا لمتابعة كل المواد الجديدة" />
          </label>
          {mode === 'feed' && <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={urgentOnly} onChange={event => setUrgentOnly(event.target.checked)} /> العواجل فقط
          </label>}
        </>}
      </fieldset>
      {result && (
        <div className={`p-2 rounded-lg text-2xs ${result.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-700'}`}>
          <div className="flex items-center gap-1.5 font-bold">
            {result.ok ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertTriangle className="w-3.5 h-3.5" />}
            {result.text}
          </div>
          {result.sample && result.sample.length > 0 && (
            <ul className="list-disc pr-5 mt-1 space-y-0.5">
              {result.sample.map((t, i) => (
                <li key={i} className="wrap-anywhere"><strong>{t}</strong>
                  {result.sampleText && <p className="mt-1 whitespace-pre-line" dir="auto">{result.sampleText[i] || 'وصل العنوان دون نص من المصدر.'}</p>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {saveError && <p role="alert" className="text-xs text-rose-700">{saveError}</p>}
      <div className="flex flex-wrap items-center gap-2 justify-end">
        <button type="button" disabled={saving || testing} onClick={onClose} className="min-h-11 px-3 py-1.5 text-slate-600 hover:bg-slate-100 rounded-lg">
          إلغاء
        </button>
        <button
          type="button"
          onClick={handleTest}
          disabled={!validUrl || testing || saving}
          className="min-h-11 px-3 py-1.5 border border-slate-300 rounded-lg font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1"
        >
          {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          اختبار الرابط
        </button>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving || testing || (!!feedUrl.trim() && !validUrl)}
          className="min-h-11 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-bold disabled:opacity-50"
        >
          {saving ? 'جارٍ الحفظ...' : saveError ? 'إعادة محاولة الحفظ' : 'حفظ'}
        </button>
      </div>
    </div>
  );
};

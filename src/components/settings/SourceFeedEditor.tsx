import { stationsOf } from '../../shared/stations';
import { youtubeChannelFeed } from '../../shared/youtubeFeed';
import { isSocialChannel, socialChannelUrl, socialLabels } from '../../shared/socialSources';
import { departmentOptionLabel, departmentsOf } from '../../shared/departments';
import React, { useRef, useState } from 'react';
import { Rss, Loader2, CheckCircle2, AlertTriangle } from 'lucide-react';
import type { NewsSource } from '../../types';
import { apiService } from '../../services/api';
import { SearchableSelect } from '../common/SearchableSelect';

interface SourceFeedEditorProps {
  source: NewsSource;
  onSave: (source: Partial<NewsSource>) => boolean | Promise<boolean>;
  onClose: () => void;
}

/** Attaches an RSS/Atom feed to a news source; the server polls it into the wire desk. */
export const SourceFeedEditor: React.FC<SourceFeedEditorProps> = ({ source, onSave, onClose }) => {
  const savedChannel = source.monitorTransport !== 'web' && source.feedUrl ? youtubeChannelFeed(source.feedUrl) : null;
  const [feedUrl, setFeedUrl] = useState(savedChannel?.channelId ?? source.feedUrl ?? '');
  const [mode, setMode] = useState<NonNullable<NewsSource['monitorTransport']> | 'youtube'>(savedChannel ? 'youtube' : source.monitorTransport || 'feed');
  const [reliefWebAppName, setReliefWebAppName] = useState(source.reliefWebAppName ?? '');
  const [webWatchMinBlocks, setWebWatchMinBlocks] = useState(source.webWatchMinBlocks ?? 1);
  const [webWatchMode, setWebWatchMode] = useState<'page' | 'links'>(source.webWatchMode === 'links' ? 'links' : 'page');
  const [owner, setOwner] = useState(source.channelOwner ?? 'public');
  const [recipient, setRecipient] = useState<'' | 'user' | 'department'>(source.monitorRule?.recipient || '');
  const [destination, setDestination] = useState(source.monitorRule?.id || '');
  const [keywords, setKeywords] = useState(source.monitorRule?.keywords?.join('، ') || '');
  const [urgentOnly, setUrgentOnly] = useState(!!source.monitorRule?.urgentOnly);
  const users = apiService.getUsers().filter(user => user.isActive !== false);
  const settings = apiService.getSettings();
  const stations = stationsOf(settings);
  const departments = departmentsOf(settings).filter(department => !department.archived);
  const [enabled, setEnabled] = useState(source.feedEnabled ?? !isSocialChannel(mode));
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const busy = useRef(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; sample?: string[]; sampleText?: string[] } | null>(null);

  const transport = mode === 'youtube' ? 'feed' : mode;
  const social = isSocialChannel(mode) ? mode : undefined;
  const url = mode === 'reliefweb' ? 'https://response.reliefweb.int/palestine/reports' : social ? socialChannelUrl(social, feedUrl) ?? '' :
    mode === 'youtube' ? youtubeChannelFeed(feedUrl)?.feedUrl ?? '' : feedUrl.trim();
  const auto = enabled && mode !== 'whatsapp';
  const needsTest = !!url && auto && (mode === 'x' || mode === 'telegram' || mode === 'reliefweb') &&
    (!source.feedEnabled || source.feedUrl !== url || source.monitorTransport !== mode || (mode === 'reliefweb' && source.reliefWebAppName !== reliefWebAppName.trim())) && !result?.ok;
  const example = social && { x: 'https://x.com/newsroom', telegram: 'https://t.me/newsroom', whatsapp: 'https://whatsapp.com/channel/0029…' }[social];
  const validUrl = /^https?:\/\/\S+$/i.test(url);
  const invalidChannel = mode === 'youtube' && !!feedUrl.trim() && !validUrl;

  const handleTest = async () => {
    if (!validUrl || saving || testing) return;
    setTesting(true);
    setResult(null);
    try {
      const r = await apiService.testFeed(url, transport, mode === 'web' ? webWatchMode : undefined, mode === 'reliefweb' ? reliefWebAppName.trim() : undefined);
      setResult({ ok: true, text: mode === 'telegram' ? 'للبوت وصول إلى القناة ' + r.title :
        `${mode === 'web' ? 'صفحة قابلة للقراءة' : 'خلاصة صالحة'}${r.title ? `: ${r.title}` : ''} (${r.itemCount} مادة)`, sample: r.sample, sampleText: r.sampleText });
    } catch (err: any) {
      setResult({ ok: false, text: err?.message || 'تعذر قراءة الخلاصة' });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    if (busy.current || testing) return;
    if ((mode !== 'reliefweb' && feedUrl.trim() && !validUrl) || needsTest) return;
    const words = keywords.split(/[,،]/).map(word => word.trim()).filter(Boolean);
    if (auto && recipient && (!destination || words.length > 20 || words.some(word => word.length > 80))) {
      setSaveError('اختر المستلم وحدد حتى 20 كلمة مفتاحية، بحد أقصى 80 حرفًا للكلمة');
      return;
    }
    busy.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      if (await onSave({ id: source.id, feedUrl: url || undefined, feedEnabled: !!url && auto, monitorTransport: url ? transport : 'feed',
        ...(url && mode === 'web' ? { webWatchMode, webWatchMinBlocks: webWatchMode === 'page' ? webWatchMinBlocks : undefined } : {}),
        ...(mode === 'reliefweb' ? { reliefWebAppName: reliefWebAppName.trim() || undefined } : {}),
        channelOwner: url && (social || mode === 'youtube') ? owner : undefined,
        monitorRule: recipient && url && (!social || auto) ? { recipient, id: destination, keywords: words, urgentOnly: transport === 'feed' && urgentOnly } : null })) onClose();
      else setSaveError('لم يؤكد الخادم الحفظ؛ الرابط باقٍ لإعادة المحاولة');
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'تعذر حفظ الخلاصة');
    } finally { busy.current = false; setSaving(false); }
  };

  return (
    <div className="mt-2 p-3 bg-white border border-blue-200 rounded-xl space-y-2">
      <label className="grid gap-1 text-sm font-semibold">نوع المتابعة
        <select className="min-h-11 w-full rounded-lg border border-slate-300 px-3" value={mode} disabled={saving || testing}
          onChange={event => {
            const next = event.target.value as typeof mode;
            if (isSocialChannel(next) || isSocialChannel(mode)) {
              setEnabled(false);
              setFeedUrl('');
            }
            if (mode === 'youtube' && next === 'feed' && validUrl) setFeedUrl(url);
            setMode(next);
            setResult(null);
            setSaveError(null);
          }}>
          <option value="feed">خلاصة RSS أو Atom (وكالة أو موقع أو منصة)</option>
          <option value="youtube">فيديوهات قناة يوتيوب (YouTube)</option>
          <option value="x">منشورات حساب X</option>
          <option value="telegram">قناة تيليجرام</option>
          <option value="whatsapp">قناة واتساب · رصد يدوي</option>
          <option value="reliefweb">ReliefWeb · تقارير فلسطين</option>
          <option value="web">تغيّر محتوى صفحة ويب عامة</option>
        </select>
      </label>
      {mode === 'web' && <label className="grid gap-1 text-sm font-semibold">ما الذي تريد رصده في الصفحة؟
        <select className="min-h-11 rounded-lg border border-slate-300 px-3" value={webWatchMode} disabled={saving || testing}
          onChange={event => { setWebWatchMode(event.target.value === 'links' ? 'links' : 'page'); setResult(null); setSaveError(null); }}>
          <option value="page">التغيّر في نص الصفحة</option>
          <option value="links">روابط جديدة في صفحة الفهرس</option>
        </select>
      </label>}
      {mode === 'web' && webWatchMode === 'page' && <label className="grid gap-1 text-sm font-semibold">الحد الأدنى للفقرات المتغيّرة
        <select className="min-h-11 rounded-lg border border-slate-300 px-3" value={webWatchMinBlocks} disabled={saving || testing}
          onChange={e => setWebWatchMinBlocks(Number(e.target.value))}>
          {[1, 2, 3, 5, 10].map(count => <option key={count} value={count}>{count}</option>)}
        </select>
        <small className="font-normal text-slate-600">تتراكم التعديلات النصية، ويظهر التصحيح الرقمي أو الحذف ولو في فقرة واحدة.</small>
      </label>}
      {(social || mode === 'youtube') && <label className="grid gap-1 text-sm font-semibold">ملكية المصدر
        <select className="min-h-11 rounded-lg border border-slate-300 px-3" value={owner} disabled={saving || testing}
          onChange={event => setOwner(event.target.value === 'organization' ? 'organization' : 'public')}>
          <option value="public">مصدر عام لجهة أخرى</option>
          <option value="organization">من حسابات المؤسسة</option>
        </select>
      </label>}
      {mode === 'reliefweb' ? <label className="grid gap-1 text-sm font-semibold">اسم تطبيق ReliefWeb المعتمد
        <input dir="ltr" maxLength={128} className="min-h-11 rounded-lg border border-slate-300 px-3" value={reliefWebAppName}
          onChange={e => { setReliefWebAppName(e.target.value); setResult(null); }} disabled={saving || testing} />
        <small className="font-normal text-slate-600">يُراقب أحدث التقارير المنشورة عن فلسطين. استخدم اسم التطبيق المعتمد من ReliefWeb، وليس مفتاح نشر.</small>
      </label> : <>
      <label htmlFor={`feed-url-${source.id}`} className="flex items-center gap-1.5 font-bold text-slate-700">
        <Rss className="w-3.5 h-3.5 text-orange-500" />
        {social ? 'رابط ' + socialLabels[social] : mode === 'youtube' ? 'معرّف قناة يوتيوب أو رابط القناة' : mode === 'web' ? 'رابط صفحة الويب' : 'رابط خلاصة RSS / Atom'}
      </label>
      <input
        id={`feed-url-${source.id}`}
        type={mode === 'youtube' ? 'text' : 'url'}
        aria-describedby={mode === 'youtube' ? `youtube-help-${source.id}` : undefined}
        aria-invalid={invalidChannel || undefined}
        dir="ltr"
        value={feedUrl}
        disabled={saving || testing}
        onChange={(e) => {
          if (social) setEnabled(false);
          setFeedUrl(e.target.value);
          setResult(null);
        }}
        placeholder={example || (mode === 'youtube' ? 'https://www.youtube.com/channel/UC…' : mode === 'web' ? 'https://agency.example/news' : 'https://agency.example/rss.xml')}
        className="w-full min-h-11 px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs font-mono focus:outline-hidden focus:ring-2 focus:ring-blue-500"
      />
      </>}
      {mode === 'youtube' && <p id={`youtube-help-${source.id}`} aria-live="polite"
        className={`text-xs ${invalidChannel ? 'text-rose-700' : 'text-slate-600'}`}>
        {invalidChannel && (feedUrl.includes('@') ? <>اسم المستخدم <bdi dir="ltr">@handle</bdi> غير مدعوم. </> : 'تعذّر تحديد القناة. ')}
        أدخل معرّف القناة المكوّن من 24 حرفًا ويبدأ بـ <bdi dir="ltr">UC</bdi> أو رابط <bdi dir="ltr">https://www.youtube.com/channel/UC…</bdi>.
      </p>}
      {social && <div className="space-y-1 text-xs leading-relaxed text-slate-600">
        {mode === 'whatsapp' ? 'احفظ رابط القناة العامة، ثم افتحها من «المصادر» واختر «رصد يدوي» لإدخال عنوان المنشور ونصه ورابطه. لا يتصل مدار بحساب واتساب ولا يجلب منشورات القنوات تلقائيًا. الربط الرسمي لرقم أعمال يستقبل الرسائل الموجّهة إلى ذلك الرقم، ولا يقرأ القنوات العامة.' :
          mode === 'x' ? 'الجلب التلقائي وفحص الحساب يستخدمان واجهة X وقد يترتب عليهما رسوم. اترك الخيار مغلقًا للرصد اليدوي.' :
          'يتطلب الجلب التلقائي بوت مصادر مخصصًا عضوًا في القناة العامة. تصل المنشورات الجديدة فقط. استخدم الرصد اليدوي لبقية القنوات.'}
        {mode === 'x' && <a className="block font-bold text-blue-700 underline" href="#x-source-settings">إعداد ربط X وخطوات الاختبار</a>}
        {mode === 'telegram' && <a className="block font-bold text-blue-700 underline" href="#telegram-source-bot-settings">إعداد بوت المصادر وخطوات الربط</a>}
        {feedUrl.trim() && !validUrl && <p className="text-rose-700" role="alert">أدخل رابط الحساب أو القناة العامة نفسها، دون رابط دعوة أو منشور.</p>}
        {validUrl && <a className="block font-bold text-blue-700 underline" href={url} target="_blank" rel="noopener noreferrer">فتح المصدر في نافذة جديدة</a>}
      </div>}
      {mode !== 'whatsapp' && <label className="flex min-h-10 items-center gap-2 text-slate-600">
        <input type="checkbox" disabled={saving || testing} checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        {mode === 'x' ? 'تفعيل الجلب التلقائي من X مع قبول تكلفة الاستخدام' : mode === 'web' ? 'تسجيل التغييرات بعد القراءة الأولى' : 'جلب المواد تلقائيًا إلى شاشة المصادر'}
      </label>}
      {(!social || auto) && <fieldset disabled={saving || testing || !enabled} className="grid gap-2 border-t border-slate-200 pt-2 sm:grid-cols-2">
        <legend className="text-sm font-bold text-slate-900">قاعدة تنبيه المصدر</legend>
        <label className="grid gap-1 text-sm">إرسال التنبيه إلى
          <select className="min-h-11 w-full rounded-lg border border-slate-300 px-3" value={recipient}
            onChange={event => { setRecipient(event.target.value as typeof recipient); setDestination(''); }}>
            <option value="">لا تنبيه مخصص</option><option value="user">موظف</option><option value="department">قسم</option>
          </select>
        </label>
        {recipient && <>
          <div className="grid gap-1 text-sm">
            <label htmlFor={`feed-to-${source.id}`}>{recipient === 'user' ? 'الموظف المستلم' : 'القسم المستلم'}</label>
            <SearchableSelect key={recipient} id={`feed-to-${source.id}`} label={recipient === 'user' ? 'الموظف المستلم' : 'القسم المستلم'}
              className="w-full rounded-lg border border-slate-300 px-3" value={destination} onChange={setDestination}
              options={[{ value: '', label: 'اختر المستلم', fixed: true }, ...(recipient === 'user'
                ? users.map(user => ({ value: user.id, label: user.fullName + (user.stationId ? ' — ' + (stations.find(station => station.id === user.stationId)?.name || user.stationId) : '') }))
                : departments.map(department => ({ value: department.id, label: departmentOptionLabel(department, departments, stations, users) })))]} />
          </div>
          <label className="grid gap-1 text-sm">كلمات مفتاحية مفصولة بفاصلة
            <input className="min-h-11 w-full rounded-lg border border-slate-300 px-3" value={keywords} onChange={event => setKeywords(event.target.value)} placeholder="اتركه فارغًا لمتابعة كل المواد الجديدة" />
          </label>
          {transport === 'feed' && <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={urgentOnly} onChange={event => setUrgentOnly(event.target.checked)} /> العواجل فقط
          </label>}
        </>}
      </fieldset>}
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
      {needsTest && <p className="text-xs text-slate-600">اختبر الاتصال بنجاح قبل حفظ الجلب التلقائي أو أوقف الجلب للحفظ كمصدر يدوي.</p>}
      <div className="flex flex-wrap items-center gap-2 justify-end">
        <button type="button" disabled={saving || testing} onClick={onClose} className="min-h-11 px-3 py-1.5 text-slate-600 hover:bg-slate-100 rounded-lg">
          إلغاء
        </button>
        {(!social || auto) && <button
          type="button"
          onClick={handleTest}
          disabled={!validUrl || testing || saving}
          className="min-h-11 px-3 py-1.5 border border-slate-300 rounded-lg font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1"
        >
          {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          {mode === 'x' ? 'اختبار X مع استهلاك الرصيد' : 'اختبار الرابط'}
        </button>}
        <button
          type="button"
          onClick={handleSave}
          disabled={saving || testing || needsTest || (!!feedUrl.trim() && !validUrl)}
          className="min-h-11 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-bold disabled:opacity-50"
        >
          {saving ? 'جارٍ الحفظ...' : saveError ? 'إعادة محاولة الحفظ' : 'حفظ'}
        </button>
      </div>
    </div>
  );
};

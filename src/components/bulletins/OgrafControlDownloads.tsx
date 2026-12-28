import { useEffect, useRef, useState } from 'react';
import { Check, Copy, FileDown, FolderDown, MonitorDown, Send, X } from 'lucide-react';
import { action, control, primary as workspacePrimary, surface } from '../monitorRoom/styles';
import { dataStore } from '../../services/dataStore';
import { copyTextToClipboard } from '../../services/clipboard';
import { controlRundownFile, controlWindowsFile, issueControlCode, revokeControlFollow, saveControlFile } from '../../services/ografControlDownloads';
import type { Bulletin, BulletinStory } from '../../shared/bulletins';
import { rundownTimingIssue, selectOgrafStories } from './ografRundownReadiness';

type Kind = 'rundown' | 'windows' | 'handoff' | 'disconnect';
const style = 'inline-flex min-h-11 sm:min-h-9 min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-60 [&>svg]:shrink-0';
export function OgrafControlDownloads({ bulletin, stories, workspace = false }: { bulletin: Bulletin; stories: BulletinStory[]; workspace?: boolean }) {
  const primary = workspace ? workspacePrimary + ' grow' : style + ' bg-blue-700 text-white enabled:hover:bg-blue-800 dark:bg-blue-300 dark:text-slate-950 dark:enabled:hover:bg-blue-200';
  const secondary = workspace ? action + ' w-full' : style + ' border border-slate-300 bg-white text-slate-800 enabled:hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 dark:enabled:hover:bg-slate-800';
  const subtle = workspace ? 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-2 text-sm font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-2 disabled:opacity-50' : style + ' text-slate-700 enabled:hover:underline dark:text-slate-200';
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState<Kind>();
  const [error, setError] = useState('');
  const [follow, setFollow] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => { setFollow(false); setNotice(''); }, [bulletin.id]);
  const [handoff, setHandoff] = useState<Awaited<ReturnType<typeof issueControlCode>>>();
  const [seconds, setSeconds] = useState(0);
  const [copyStatus, setCopyStatus] = useState<'copied' | 'manual'>();
  useEffect(() => {
    if (!handoff) return;
    const update = () => {
      const remaining = Math.max(0, Math.ceil((handoff.deadline - Date.now()) / 1000));
      setSeconds(remaining);
      if (!remaining) {
        setHandoff(undefined);
        setError('انتهت مهلة التسليم. أنشئ رمزًا جديدًا عند الحاجة.');
      }
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [handoff]);
  const approved = selectOgrafStories(bulletin, stories);
  const timingIssue = rundownTimingIssue(approved);
  const cueCount = approved.reduce((sum, story) => sum + (story.approvedOgraf ? 1 : 0)
    + (story.ografInstances?.filter(item => !item.hidden).length ?? 0), 0);
  const secure = typeof window !== 'undefined' && window.location.protocol === 'https:';
  const key = JSON.stringify([bulletin.id, bulletin.updatedAt, approved.map(story => [story.id, story.updatedAt])]);
  useEffect(() => {
    setError('');
    setPending(undefined);
    setHandoff(undefined);
    return () => { active.current?.abort(); active.current = null; };
  }, [key]);

  const download = async (kind: Kind) => {
    if (active.current) { active.current.abort(); return; }
    const request = new AbortController();
    active.current = request;
    setPending(kind);
    setError('');
    setNotice('');
    try {
      if (kind === 'disconnect') {
        const result = await revokeControlFollow(bulletin.id, request.signal);
        request.signal.throwIfAborted();
        setHandoff(current => current?.follow ? undefined : current);
        setNotice(result.revoked ? 'أُلغيت متابعة هذه النشرة من جلستك.' : 'لا توجد متابعة نشطة لهذه النشرة من جلستك.');
      } else if (kind === 'windows') {
        const file = await controlWindowsFile(request.signal);
        request.signal.throwIfAborted();
        saveControlFile(file, 'MadarGraphics.exe');
      } else {
        const selection = {
          bulletinId: bulletin.id, version: dataStore.confirmedRow('bulletins', bulletin.id)?.v ?? 0,
          stories: approved.map(story => ({ id: story.id, version: dataStore.confirmedRow('bulletinStories', story.id)?.v ?? 0 })),
        };
        const changed = () => !selection.version || dataStore.hasPendingWrite('bulletins', bulletin.id) ||
          dataStore.confirmedRow('bulletins', bulletin.id)?.v !== selection.version ||
          stories.some(story => dataStore.hasPendingWrite('bulletinStories', story.id)) ||
          selection.stories.some(row => !row.version || dataStore.confirmedRow('bulletinStories', row.id)?.v !== row.version);
        if (changed()) throw new Error('انتظر اكتمال حفظ النشرة والقصص ثم أعد التنزيل.');
        if (kind === 'handoff') {
          setHandoff(undefined);
          setCopyStatus(undefined);
          const next = await issueControlCode(selection, request.signal, follow);
          request.signal.throwIfAborted();
          if (changed()) throw new Error('تغيّرت النشرة أثناء تجهيز الرمز. راجع القصص ثم أعد التسليم.');
          setHandoff(next);
          return;
        }
        const file = await controlRundownFile(selection, request.signal);
        request.signal.throwIfAborted();
        if (changed()) throw new Error('تغيّرت النشرة أثناء تجهيز الملف. راجع القصص ثم أعد التنزيل.');
        saveControlFile(file, 'rundown-' + bulletin.id.replace(/[^a-zA-Z0-9_-]/g, '_') + '.madar.json');
      }
    } catch (e) {
      if (!request.signal.aborted) setError(e instanceof Error && /^[\u0600-\u06ff]/.test(e.message)
        ? e.message : 'تعذّر التنزيل. تحقّق من اتصالك وصلاحية الوصول ثم أعد المحاولة.');
    } finally {
      if (active.current === request) { active.current = null; setPending(undefined); }
    }
  };
  return <div role="group" aria-label="تنزيلات كنترول الجرافيك"
    className={workspace ? surface + ' midone-work-surface flex min-w-0 flex-wrap items-center gap-2 p-3 text-sm [overflow-wrap:anywhere] sm:p-4'
      : 'flex min-w-0 basis-full flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs text-slate-800 [overflow-wrap:anywhere] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100'}>
    <div className={workspace ? 'flex w-full min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-slate-200 pb-2' : 'min-w-0 grow py-1'}>
      {workspace ? <h2 className="flex items-center gap-2 text-base font-bold">
        <FolderDown aria-hidden size={18} className="text-blue-700" />قائمة التشغيل والتسليم
      </h2> : <strong className="text-sm">قائمة تشغيل الجرافيك</strong>}
      <p className={workspace ? 'text-xs leading-5 text-slate-600' : 'mt-0.5 text-slate-600 dark:text-slate-300'}>{approved.length
        ? <>القصص المعتمدة بجرافيك <bdi className="font-bold tabular-nums">{approved.length}</bdi> · الظهورات <bdi className="font-bold tabular-nums">{cueCount}</bdi></>
        : 'يتاح الملف عند اعتماد قصة تحتوي على جرافيك ظاهر، ويمكن تسليمها برمز مؤقت.'}</p>
      {timingIssue && <p role="alert" className="text-rose-700 dark:text-rose-300">{timingIssue}</p>}
    </div>
    <button type="button" className={primary} onClick={() => void download('rundown')}
      disabled={!approved.length || !!timingIssue || (!!pending && pending !== 'rundown')} title="لفتح القصص المعتمدة وتصاميمها في برنامج الكنترول دون اتصال">
      {pending === 'rundown' ? <X size={16} aria-hidden /> : <FileDown size={16} aria-hidden />}
      {pending === 'rundown' ? 'إلغاء تجهيز الملف' : 'تنزيل ملف الكنترول'}
    </button>
    {secure && <div className={workspace ? 'min-w-0 grow basis-48 text-xs leading-5' : 'min-w-0'}>
      <label className={workspace ? 'flex min-h-11 cursor-pointer items-center gap-2 text-sm font-semibold' : 'flex min-h-9 items-center gap-2 font-bold'}>
        <input type="checkbox" checked={follow} disabled={!!pending} onChange={event => {
          setFollow(event.target.checked); setHandoff(undefined); setNotice('');
        }} />
        متابعة تغييرات النشرة
      </label>
      <small className={workspace ? 'text-xs text-slate-600' : undefined}>رمز الاستلام صالح ٩٠ ثانية {follow ? 'لبدء المتابعة' : 'لتسليم واحد'}.</small>
      {follow && <p className="max-w-80 pb-1 leading-relaxed">يتلقى الكنترول التحديثات المعتمدة حتى ٤ ساعات. إنشاء رمز متابعة جديد يوقف المتابعة السابقة من جلستك. يراجع المشغّل التغييرات قبل تطبيقها.</p>}
    </div>}
    <div className={workspace ? 'min-w-0 grow' : 'min-w-0'}>
      <button type="button" className={secondary} onClick={() => void download('handoff')}
        disabled={!approved.length || !!timingIssue || (!!pending && pending !== 'handoff')} title={follow ? 'ربط برنامج الكنترول بتحديثات هذه النشرة' : 'لتسليم الجرافيك المعتمد لهذه النشرة مرة واحدة خلال 90 ثانية'}>
        {pending === 'handoff' ? <X size={16} aria-hidden /> : <Send size={16} aria-hidden />}
        {pending === 'handoff' ? 'إلغاء تجهيز الرمز' : handoff ? 'استبدال رمز التسليم' : follow ? 'إنشاء رمز متابعة' : 'إنشاء رمز للكنترول'}
      </button>
    </div>
    <button type="button" className={subtle} onClick={() => void download('windows')} disabled={!!pending && pending !== 'windows'}
      title="تنزيل برنامج مدار المحمول لويندوز دون تثبيت">
      {pending === 'windows' ? <X size={16} aria-hidden /> : <MonitorDown size={16} aria-hidden />}
      {pending === 'windows' ? 'إلغاء تنزيل البرنامج' : 'برنامج الكنترول لويندوز'}
    </button>
    <a className={subtle} href="https://github.com/ahmedahmed1223/Madar-NRSC/releases/download/v10.3.0/MadarGraphics-OGraf-Windows-x64.zip"
      rel="noopener noreferrer" target="_blank" title="حزمة ويندوز الكاملة لفتح قوائم التشغيل بعد التحقق من بصمة كل ملف. تبدأ الجلسة بمعاينة محلية خارج الهواء.">
      <MonitorDown size={16} aria-hidden />كنترول OGraf لويندوز (64 بت)
    </a>
    {secure && <button type="button" className={subtle} disabled={!!pending} onClick={() => void download('disconnect')}>إيقاف المتابعة من جلستي</button>}
    {notice && <span role="status">{notice}</span>}
    {handoff && <div className="flex w-full min-w-0 flex-wrap items-center gap-2 border-t border-slate-200 pt-2 dark:border-slate-700">
      <p className="w-full leading-relaxed">اختر «استلام برمز» في برنامج الكنترول والصق الرمز. {handoff.follow
        ? <>يستطيع حامله بدء متابعة جرافيك «{bulletin.title}» خلال 90 ثانية. إخفاء الرمز لا يوقف المتابعة.</>
        : <>يستطيع حامله استلام جرافيك «{bulletin.title}» مرة واحدة خلال 90 ثانية.</>}</p>
      <button type="button" className={primary} onClick={async event => {
        if (Date.now() >= handoff.deadline) return;
        const trigger = event.currentTarget;
        const copied = await copyTextToClipboard(handoff.code, trigger);
        if (!trigger.isConnected || Date.now() >= handoff.deadline) return;
        setCopyStatus(copied ? 'copied' : 'manual');
      }}>{copyStatus === 'copied' ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}نسخ الرمز</button>
      <span className="grow tabular-nums" role="timer">{seconds} ث متبقية</span>
      <button type="button" className={subtle} onClick={() => setHandoff(undefined)}><X size={16} aria-hidden />إخفاء الرمز</button>
      {copyStatus && <span role="status" className="w-full">{copyStatus === 'copied' ? 'نُسخ الرمز. الصقه الآن في برنامج الكنترول.' : 'حدّد الرمز وانسخه يدويًا.'}</span>}
      <details className="w-full min-w-0" open={copyStatus === 'manual'}>
        <summary className="cursor-pointer py-2 font-medium">إظهار الرمز للنسخ اليدوي</summary>
        <input type="text" aria-label="رمز تسليم الجرافيك" autoComplete="off" spellCheck={false} dir="ltr" readOnly
          value={handoff.code} onFocus={event => event.currentTarget.select()}
          className={workspace ? control + ' font-mono text-sm' : 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 font-mono text-sm dark:border-slate-600 dark:bg-slate-950'} />
      </details>
    </div>}
    {error && <span role="alert" className="w-full py-1 text-red-700 dark:text-red-300">{error}</span>}
  </div>;
}

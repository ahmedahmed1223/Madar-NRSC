import { useEffect, useRef, useState } from 'react';
import { Copy, FileDown, MonitorDown, Send, X } from 'lucide-react';
import { dataStore } from '../../services/dataStore';
import { copyTextToClipboard } from '../../services/clipboard';
import { controlRundownFile, controlWindowsFile, issueControlCode, saveControlFile } from '../../services/ografControlDownloads';
import { nextApprovalStep, type Bulletin, type BulletinStory } from '../../shared/bulletins';

type Kind = 'rundown' | 'windows' | 'handoff';
const style = 'inline-flex min-h-11 sm:min-h-9 items-center justify-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60';

export function OgrafControlDownloads({ bulletin, stories }: { bulletin: Bulletin; stories: BulletinStory[] }) {
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState<Kind>();
  const [error, setError] = useState('');
  const [handoff, setHandoff] = useState<Awaited<ReturnType<typeof issueControlCode>>>();
  const [seconds, setSeconds] = useState(0);
  const [copyStatus, setCopyStatus] = useState('');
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
  const approved = stories.filter(story => !story.deletedAt && !story.floated && !story.killed &&
    story.status === 'APPROVED' && story.approvedAt && story.approvedById && !nextApprovalStep(bulletin, story) &&
    (story.approvedOgraf || story.ografInstances?.some(item => !item.hidden)));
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
    try {
      if (kind === 'windows') {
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
          setCopyStatus('');
          const next = await issueControlCode(selection, request.signal);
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
  return <div role="group" aria-label="تنزيلات كنترول الجرافيك" className="flex min-w-0 flex-wrap items-center gap-1.5">
    <button type="button" className={style} onClick={() => void download('rundown')}
      disabled={!approved.length || (!!pending && pending !== 'rundown')} title="ملف القصص المعتمدة وتصاميمها لفتحه في برنامج الكنترول المحلي">
      {pending === 'rundown' ? <X size={16} aria-hidden /> : <FileDown size={16} aria-hidden />}
      {pending === 'rundown' ? 'إلغاء تجهيز الملف' : 'تنزيل ملف الكنترول'}
    </button>
    <button type="button" className={style} onClick={() => void download('handoff')}
      disabled={!approved.length || (!!pending && pending !== 'handoff')} title="لتسليم الجرافيك المعتمد لهذه النشرة مرة واحدة خلال 90 ثانية">
      {pending === 'handoff' ? <X size={16} aria-hidden /> : <Send size={16} aria-hidden />}
      {pending === 'handoff' ? 'إلغاء تجهيز الرمز' : handoff ? 'استبدال رمز التسليم' : 'إنشاء رمز للكنترول'}
    </button>
    <button type="button" className={style} onClick={() => void download('windows')} disabled={!!pending && pending !== 'windows'}
      title="تنزيل برنامج مدار للجرافيك على ويندوز">
      {pending === 'windows' ? <X size={16} aria-hidden /> : <MonitorDown size={16} aria-hidden />}
      {pending === 'windows' ? 'إلغاء تنزيل البرنامج' : 'برنامج الكنترول لويندوز'}
    </button>
    {handoff && <div className="flex w-full min-w-0 flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800">
      <p className="w-full">الصق الرمز في برنامج مدار الموثوق فقط. يستطيع حامله استلام جرافيك «{bulletin.title}» مرة واحدة خلال 90 ثانية.</p>
      <button type="button" className={style} onClick={async event => {
        if (Date.now() >= handoff.deadline) return;
        const copied = await copyTextToClipboard(handoff.code, event.currentTarget);
        setCopyStatus(copied ? 'نُسخ الرمز. الصقه الآن في برنامج الكنترول.' : 'حدّد الرمز وانسخه يدويًا.');
      }}><Copy size={16} aria-hidden />نسخ الرمز</button>
      <input type="text" aria-label="رمز تسليم الجرافيك" autoComplete="off" spellCheck={false} dir="ltr" readOnly
        value={handoff.code} onFocus={event => event.currentTarget.select()}
        className="min-h-11 min-w-0 flex-1 basis-52 rounded-lg border border-slate-300 bg-white px-2 font-mono text-xs" />
      <span className="tabular-nums">{seconds} ث متبقية</span>
      <button type="button" className={style} onClick={() => setHandoff(undefined)}><X size={16} aria-hidden />إخفاء الرمز</button>
      {copyStatus && <span role="status" className="text-sm">{copyStatus}</span>}
    </div>}
    {!approved.length && <span className="text-xs text-slate-600">يتاح الملف عند اعتماد قصة بجرافيك ظاهر.</span>}
    {error && <span role="alert" className="text-xs text-red-700 dark:text-red-300">{error}</span>}
  </div>;
}

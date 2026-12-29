import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, Download, ExternalLink, FileDown, FilePlus2, MonitorDown, SlidersHorizontal } from 'lucide-react';
import { downloadMadarControl } from '../../services/controlInstaller';
import { saveControlFile } from '../../services/ografControlDownloads';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { byRank, STORY_TYPES } from '../../shared/bulletins';
import { approvedEpisode, approvedStory, narration, presenterCue, prompterAccess, reviewed, visible, type ReaderVisibility } from '../../shared/prompterCopy';
import type { RundownSegment } from '../../types';
import { sanitizeHtml } from '../../utils/sanitizeHtml';

type ReaderSegment = Pick<RundownSegment, 'id' | 'title' | 'scriptText' | 'script'> & { notApproved?: boolean; presenterNote?: string };
type ReaderCopy = { showId?: string; userId: string; activeId?: string; kind: 'bulletin' | 'episode' };
export const webPath = '/prompter/index.html';
const action = 'flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-start text-sm font-semibold hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-amber-300 disabled:opacity-50';

function readerText(source: string) {
  if (!/[<&]/.test(source)) return source.trim();
  const template = document.createElement('template');
  template.innerHTML = sanitizeHtml(source);
  const body = template.content;
  body.querySelectorAll('template, [hidden], [aria-hidden="true"], [data-comment], .sr-only, .hidden').forEach(node => node.remove());
  body.querySelectorAll<HTMLElement>('[style]').forEach(node => {
    const { display, visibility, opacity } = node.style;
    if (display === 'none' || visibility === 'hidden' || opacity === '0') node.remove();
  });
  body.querySelectorAll('br, p, div, li, h1, h2, h3, h4, h5, h6').forEach(node => node.after('\n'));
  return (body.textContent || '').replace(/\u00a0/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

export function spokenText(source: string) {
  return narration(readerText(source));
}

// Resolve the current, scoped records again on handoff. The on-screen reader may
// still hold an older copy while a correction is waiting for approval.
function readerScript({ showId, userId, kind, activeId }: ReaderCopy) {
  const user = apiService.getCurrentUser();
  if (!showId || user?.id !== userId || !prompterAccess(key => RbacService.hasPermission(user, key),
    module => RbacService.canUseModule(user, module), kind)) {
    throw new Error('نقل النص غير متاح لحسابك. يمكنك فتح كنترول فارغ.');
  }
  const station = user.stationId;
  const segments: ReaderSegment[] = [];
  let title: string;
  if (kind === 'bulletin') {
    const b = apiService.getBulletins().find(row => row.id === showId);
    if (!b || !visible(b, station) || !reviewed(b as ReaderVisibility)) throw new Error('النشرة غير متاحة للقراءة.');
    title = b.title;
    for (const s of apiService.getBulletinStories(b.id).slice().sort(byRank)) {
      const type = STORY_TYPES.find(t => t.id === s.type);
      if (type && visible(s, station)) segments.push({ id: s.id, title: s.slug, scriptText: type.read ? s.script : '',
        presenterNote: s.presenterNote, notApproved: !approvedStory(b, s) });
    }
  } else {
    const ep = apiService.getEpisodes().find(row => row.id === showId);
    const program = ep && apiService.getProgramById(ep.programId);
    if (!ep || !program || !visible(program, station) || !visible(ep, station) || !reviewed(ep) || !approvedEpisode(ep)) {
      throw new Error('يتاح نقل نص الحلقة بعد اعتمادها للعرض.');
    }
    title = ep.title;
    for (const s of (ep.rundown ?? ep.rundownSegments ?? []) as (RundownSegment & ReaderVisibility)[]) {
      if (s.episodeId && s.episodeId !== ep.id) throw new Error('راجع ارتباط الفقرات بالحلقة.');
      if (visible(s, station) && String(s.segmentType) !== 'GROUP') segments.push({ ...s, notApproved: !reviewed(s) });
    }
  }
  const active = segments.findIndex(s => s.id === activeId);
  if (!segments[active]) throw new Error('لا توجد فقرة معروضة لإرسالها.');
  if (segments.length > 500) throw new Error('يتسع القارئ لـ 500 فقرة كحد أقصى.');
  const name = spokenText(title);
  if (name.length > 300) throw new Error('يتجاوز عنوان النص 300 حرف.');
  let length = 0;
  const items = segments.map((segment, index) => {
    const id = segment.id;
    const fallback = 'فقرة ' + (index + 1);
    const heading = segment.notApproved ? fallback : spokenText(segment.title) || fallback;
    if (!id?.trim() || id.length > 256 || heading.length > 300) throw new Error('راجع معرّف الفقرة ' + (index + 1) + ' وطول عنوانها.');
    const text = segment.notApproved ? '⟨القصة بانتظار اعتماد محرر النشرة⟩' :
      spokenText(segment.scriptText ?? segment.script ?? '');
    if (text.length > 40_000) throw new Error('يتجاوز نص الفقرة ' + (index + 1) + ' حد 40 ألف حرف.');
    length += text.length;
    if (length > 500_000) throw new Error('يتجاوز مجموع النصوص 500 ألف حرف.');
    return { id, title: heading, text,
      ...(kind === 'bulletin' && !segment.notApproved && text ? presenterCue(segment.presenterNote) : {}) };
  });
  if (!items.some((item, index) => item.text && !segments[index].notApproved)) {
    throw new Error('لا يوجد نص معتمد للقراءة بعد.');
  }
  return { version: 1, title: name || 'الملقّن', active, items };
}

/** The modal and the navigation entry offer the same site-bound desktop package. */
export function PrompterSetup({ compact = false, disabled = false, onDownloaded, onError, hideHint }: {
  compact?: boolean; disabled?: boolean; onDownloaded?: () => void; onError?: (message: string) => void; hideHint?: boolean;
}) {
  const request = useRef<AbortController | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState('');
  const report = onError ?? setError;
  useLayoutEffect(() => () => request.current?.abort(), []);
  const download = async () => {
    if (disabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setDownloading(true);
    report('');
    try {
      await downloadMadarControl('prompter', controller.signal);
      if (!controller.signal.aborted) onDownloaded?.();
    } catch (err) {
      if (!controller.signal.aborted) report(err instanceof Error && /^[\u0600-\u06ff]/.test(err.message)
        ? err.message : 'تعذّر تنزيل برنامج الملقّن. أعد المحاولة أو افتح نسخة الويب.');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setDownloading(false);
    }
  };
  const style = compact ? action :
    'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-50';
  return <>
    <a href={webPath + '?install=1'} target="_blank" rel="noopener noreferrer" className={style}>
      <Download size={17} aria-hidden /> تثبيت الملقّن
    </a>
    <button type="button" disabled={disabled || downloading} className={style} onClick={() => void download()}>
      <MonitorDown size={17} aria-hidden /> {downloading ? 'جارٍ تجهيز الحزمة…' : 'تنزيل برنامج القارئ لويندوز'}
    </button>
    {!hideHint && <p className={compact ? 'px-3 text-xs leading-5 text-zinc-300' : 'basis-full text-sm leading-6 text-slate-600'}>
      فكّ ضغط الحزمة وشغّل <bdi dir="ltr">MadarPrompter.exe</bdi> بجوار <bdi dir="ltr">madar-origin.json</bdi> ليتعرّف على موقع مدار تلقائيًا.
    </p>}
    {error && <p role="alert" className={compact ? 'px-3 pb-2 text-sm text-red-300' : 'basis-full text-sm text-red-800'}>{error}</p>}
  </>;
}

export function PrompterControl(copy: ReaderCopy) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const latest = useRef(copy);
  const request = useRef<AbortController | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<'web'>();
  const [error, setError] = useState('');
  useLayoutEffect(() => { latest.current = copy; });
  useLayoutEffect(() => () => request.current?.abort(), []);
  useLayoutEffect(() => {
    if (!open) return;
    const outside = (e: Event) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    // WebKit can leave focus on the reading surface after a tap. Dismiss only
    // this open panel before the enclosing prompter handles the same key.
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open]);

  const run = async (kind: 'file' | 'web') => {
    if (request.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setError('');
    const finish = (message = '') => {
      if (signal.aborted) return;
      controller.abort();
      request.current = null;
      setBusy(undefined);
      setError(message);
      setOpen(!!message);
    };
    try {
      const script = readerScript(copy);
      if (kind === 'file') {
        saveControlFile(new Blob([JSON.stringify(script)], { type: 'application/json' }), 'Madar.prompter.json');
        return finish();
      }
      if (!crypto.randomUUID) return finish('يتطلب فتح النص اتصال HTTPS. يمكنك تنزيل ملف النص وفتحه محليًا.');
      const nonce = crypto.randomUUID();
      const origin = window.location.origin;
      const target = window.open(webPath + '#load=' + nonce, '_blank');
      if (!target) return finish('حظر المتصفح فتح الكنترول. اسمح بالنوافذ المنبثقة لهذا الموقع وأعد المحاولة.');
      setBusy(kind);
      const deadline = Date.now() + 12_000;
      const expire = () => finish('انتهت مهلة انتظار الكنترول. أعد المحاولة أو نزّل ملف النص.');
      const timer = window.setTimeout(expire, 12_000);
      signal.addEventListener('abort', () => window.clearTimeout(timer));
      window.addEventListener('message', event => {
        if (event.origin !== origin || event.source !== target || event.data?.type !== 'madar:prompter:ready' || event.data.nonce !== nonce) return;
        if (Date.now() >= deadline || target.closed) return expire();
        try {
          if (JSON.stringify(readerScript(latest.current)) !== JSON.stringify(script)) {
            return finish('تغيّرت نسخة القراءة أثناء فتح الكنترول. راجع الفقرة وأعد المحاولة.');
          }
          target.postMessage({ type: 'madar:prompter:load', nonce, script }, origin);
          finish();
        } catch { finish('تعذّر تسليم النص للكنترول. أعد المحاولة.'); }
      }, { signal });
    } catch (e) {
      finish(e instanceof Error && /^[\u0600-\u06ff]/.test(e.message) ? e.message : 'تعذّرت العملية. أعد المحاولة.');
    }
  };

  const empty = !copy.activeId;
  return <div ref={root} className="relative shrink-0">
    <button ref={trigger} type="button" aria-expanded={open} aria-controls={open ? id : undefined}
      className="inline-flex items-center gap-1.5 rounded-md border border-zinc-600 bg-zinc-800 px-2.5 text-xs font-bold text-zinc-100 hover:bg-zinc-700"
      onClick={() => setOpen(!open)}>
      <SlidersHorizontal size={16} aria-hidden /> تحكم القارئ <ChevronDown size={14} aria-hidden />
    </button>
    {open && <div id={id} role="group" aria-label="تحكم القارئ"
      className="absolute start-0 top-full z-40 mt-1 grid max-h-[max(10rem,calc(100dvh-14rem))] w-72 max-w-[calc(100vw-1.5rem)] gap-1 overflow-y-auto rounded-xl border border-zinc-600 bg-zinc-950 p-2 text-white shadow-xl">
      <button type="button" disabled={!!busy || empty} className={action + ' bg-amber-400 text-black enabled:hover:bg-amber-300'} onClick={() => void run('web')}>
        <ExternalLink size={17} aria-hidden /> فتح كنترول الويب من هنا
      </button>
      <p className="px-3 text-xs leading-5 text-zinc-300">{empty ? 'لا توجد فقرات لنقلها.' : 'يفتح نسخة من النص في تبويب جديد عند الفقرة الحالية. لا تتحدّث النسخة تلقائيًا.'}</p>
      <button type="button" disabled={!!busy || empty} className={action} onClick={() => void run('file')}>
        <FileDown size={17} aria-hidden /> تنزيل ملف النص <bdi className="text-xs text-zinc-300">JSON</bdi>
      </button>
      <PrompterSetup compact disabled={!!busy} onDownloaded={() => setOpen(false)} onError={setError} />
      <a href={webPath} target="_blank" rel="noopener noreferrer" className={action + ' border-t border-zinc-700'}>
        <FilePlus2 size={17} aria-hidden /> فتح كنترول فارغ لاستيراد ملف
      </a>
      {busy && <p role="status" className="px-3 text-xs text-amber-300">بانتظار جاهزية الكنترول…</p>}
      {error && <p role="alert" className="px-3 pb-2 text-sm text-red-300">{error}</p>}
    </div>}
  </div>;
}

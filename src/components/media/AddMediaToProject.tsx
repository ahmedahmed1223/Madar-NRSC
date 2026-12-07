import { Film, RefreshCcw } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../../services/http';
import { navigateTo } from '../../services/uiEvents';
import { newId } from '../../shared/ids';
import { MAX_MEDIA_PROJECT_CLIPS, mediaProjectInputSchema, type MediaProject, type MediaProjectClip } from '../../shared/mediaProjects';
import { loadPrivateMediaProjects, savePrivateMediaProject } from './mediaProjectApi';

type Source = Omit<Extract<MediaProjectClip, { source: 'library' }>, 'id' | 'startMs' | 'endMs'>
  | Omit<Extract<MediaProjectClip, { source: 'archive' }>, 'id' | 'startMs' | 'endMs'>;

const button = 'inline-flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50';
const primary = 'inline-flex min-h-11 items-center justify-center rounded-lg bg-blue-700 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50';
const field = 'min-h-11 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm text-slate-900 focus-visible:ring-2 focus-visible:ring-blue-500';
const label = 'grid min-w-0 gap-1 text-sm font-semibold';
const canAdd = (project: MediaProject) => project.clips.length < MAX_MEDIA_PROJECT_CLIPS;

export function AddMediaToProject({ source, durationSeconds, startAtMs = 0, actionLabel = 'إضافة إلى مشروع مونتاج' }: {
  source: Source;
  durationSeconds?: number;
  startAtMs?: number;
  actionLabel?: string;
}) {
  const formId = useId();
  const titleId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const destination = useRef<HTMLSelectElement>(null);
  const inFlight = useRef(false);
  const [open, setOpen] = useState(false);
  const [projects, setProjects] = useState<MediaProject[]>();
  const [selected, setSelected] = useState('');
  const [start, setStart] = useState('0');
  const [end, setEnd] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [reloadRequired, setReloadRequired] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const durationMs = durationSeconds !== undefined && Number.isFinite(durationSeconds) && durationSeconds > 0
    ? Math.floor(durationSeconds * 1000) : undefined;
  const project = projects?.find(item => item.id === selected);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void loadPrivateMediaProjects(controller.signal).then(({ items }) => {
      if (controller.signal.aborted) return;
      setProjects(items);
      setSelected(current => items.some(item => item.id === current && canAdd(item)) ? current : '');
    }).catch(reason => {
      if (!controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : 'تعذّر تحميل المشاريع الخاصة.');
        setReloadRequired(true);
      }
    });
    return () => controller.abort();
  }, [open, attempt]);

  // Focus once the list first becomes available. A reload keeps the time fields intact.
  useEffect(() => {
    if (open && projects?.some(canAdd) && document.activeElement === trigger.current) destination.current?.focus();
  }, [open, projects]);

  function finish() {
    setOpen(false);
    requestAnimationFrame(() => trigger.current?.focus());
  }

  function show() {
    if (open) { finish(); return; }
    setError(''); setNotice(''); setReloadRequired(false);
    setProjects(undefined);
    setStart(String(startAtMs / 1000));
    setEnd(durationMs === undefined || durationMs <= startAtMs ? '' : String(durationMs / 1000));
    setOpen(true);
  }

  function reload() {
    setError(''); setReloadRequired(false); setProjects(undefined);
    setAttempt(value => value + 1);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!project || !canAdd(project) || reloadRequired || inFlight.current) return;
    const startMs = start.trim() ? Math.round(Number(start) * 1000) : NaN;
    const endMs = end.trim() ? Math.round(Number(end) * 1000) : NaN;
    const clip: MediaProjectClip = { ...source, id: newId('clip'), startMs, endMs };
    const input = mediaProjectInputSchema.safeParse({
      title: project.title, version: project.version, clips: [...project.clips, clip],
    });
    if (!input.success || (durationMs !== undefined && endMs > durationMs)) {
      setError('أدخل بداية ونهاية صالحتين ضمن مدة المادة. يجب أن تأتي النهاية بعد البداية.');
      return;
    }
    inFlight.current = true;
    setBusy(true); setError('');
    try {
      const saved = await savePrivateMediaProject(project.id, input.data);
      setNotice('أُضيف المقطع إلى «' + saved.title + '».');
      finish();
    } catch (reason) {
      const conflict = reason instanceof ApiError && (reason.status === 409 || reason.status === 404);
      setReloadRequired(conflict);
      setError(conflict ? 'تغيّر المشروع. أعد تحميل المشاريع ثم راجع الوجهة والتوقيت.' :
        (reason instanceof Error ? reason.message : 'تعذّر إضافة المقطع.'));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return <div className="min-w-0 space-y-2">
    <button ref={trigger} type="button" className={button} aria-expanded={open} aria-controls={formId} disabled={busy} onClick={show}>
      <Film size={17} aria-hidden="true" />{actionLabel}
    </button>
    {notice && <p role="status" className="text-sm font-semibold text-emerald-800">{notice}</p>}
    {open && <form id={formId} aria-labelledby={titleId} aria-busy={busy} onSubmit={submit}
      className="min-w-0 space-y-3 rounded-lg border border-slate-300 bg-slate-50 p-3">
      <h4 id={titleId} className="font-bold text-slate-900">إضافة مقطع إلى مشروع خاص</h4>
      {!projects && !error && <p role="status" className="text-sm text-slate-700">جارٍ تحميل مشاريعك الخاصة…</p>}
      {projects && !projects.some(canAdd) && <div className="space-y-2 text-sm text-slate-700">
        <p>{projects.length ? 'بلغت المشاريع الخاصة المتاحة الحد الأقصى للمقاطع.' : 'لا يوجد مشروع خاص محفوظ لإضافة المقطع إليه.'}</p>
        <button type="button" className={button} onClick={() => navigateTo.emit('/media-projects')}>فتح مشاريع المونتاج</button>
      </div>}
      {projects?.some(canAdd) && <>
        <label className={label}>المشروع الخاص
          <select ref={destination} className={field} value={selected} disabled={busy || reloadRequired} required onChange={event => setSelected(event.target.value)}>
            <option value="">اختر مشروعًا محفوظًا</option>
            {projects.map(item => <option key={item.id} value={item.id} disabled={!canAdd(item)}>
              {item.title}{!canAdd(item) ? ' · مكتمل' : ''}
            </option>)}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className={label}>البداية بالثواني<input type="number" className={field} min="0" step=".001" disabled={busy}
            value={start} required onChange={event => setStart(event.target.value)} /></label>
          <label className={label}>النهاية بالثواني<input type="number" className={field} min=".001" step=".001" disabled={busy}
            max={durationMs === undefined ? undefined : durationMs / 1000} value={end} required onChange={event => setEnd(event.target.value)} /></label>
        </div>
      </>}
      {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
      <div className="flex flex-wrap gap-2">
        {projects?.some(canAdd) && <button type="submit" className={primary} disabled={!project || busy || reloadRequired}>
          {busy ? 'جارٍ الإضافة…' : 'إضافة المقطع'}
        </button>}
        {reloadRequired && <button type="button" className={button} onClick={reload}>
          <RefreshCcw size={16} aria-hidden="true" />إعادة تحميل المشاريع
        </button>}
        <button type="button" className={button} disabled={busy} onClick={finish}>إلغاء</button>
      </div>
    </form>}
  </div>;
}

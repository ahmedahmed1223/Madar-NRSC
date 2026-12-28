import { useEffect, useRef, useState } from 'react';
import { dataStore } from '../../services/dataStore';
import { fetchControlRundown } from '../../services/ografControlDownloads';
import type { Bulletin, BulletinStory } from '../../shared/bulletins';
import { OgrafCueList, type useOgrafNames } from './OgrafRundownSummary';
import { checkedPreview, rundownBreakdown, rundownTimingIssue, selectOgrafStories } from './ografRundownReadiness';

type Props = { bulletin: Bulletin; stories: BulletinStory[] } & ReturnType<typeof useOgrafNames>;

export async function readOgrafPreview(bulletin: Bulletin, stories: BulletinStory[], signal: AbortSignal) {
  const approved = selectOgrafStories(bulletin, stories);
  const timingIssue = rundownTimingIssue(approved);
  if (timingIssue) throw new Error(timingIssue);
  const version = dataStore.confirmedRow('bulletins', bulletin.id)?.v;
  const rows = approved.map(story => ({ id: story.id, version: dataStore.confirmedRow('bulletinStories', story.id)?.v }));
  const changed = () => !version || dataStore.hasPendingWrite('bulletins', bulletin.id) || dataStore.confirmedRow('bulletins', bulletin.id)?.v !== version ||
    stories.some(story => dataStore.hasPendingWrite('bulletinStories', story.id)) ||
    rows.some(row => !row.version || dataStore.confirmedRow('bulletinStories', row.id)?.v !== row.version);
  if (!rows.length || changed()) throw new Error('انتظر اكتمال حفظ النشرة والقصص ثم أعد التحقق.');
  const data = await fetchControlRundown({ bulletinId: bulletin.id, version, stories: rows }, signal, false);
  signal.throwIfAborted();
  if (changed()) throw new Error('تغيّرت النشرة أثناء التحقق. راجع القصص ثم أعد المحاولة.');
  return { rows: checkedPreview(data, approved), external: data.designs.some(design => design.format !== 'madar-template-v1'),
    selection: { bulletinId: bulletin.id, version: data.version, snapshot: data.snapshot }, changed };
}

function Preview({ bulletin, stories, names, previewScope }: Omit<Props, 'loadNames'>) {
  const active = useRef<AbortController | null>(null);
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof readOgrafPreview>>>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => () => active.current?.abort(), []);
  const verify = async () => {
    if (active.current) return;
    const request = new AbortController();
    active.current = request;
    setBusy(true);
    setPreview(undefined);
    setError('');
    try {
      const next = await readOgrafPreview(bulletin, stories, request.signal);
      if (!request.signal.aborted) setPreview(next);
    } catch (e) {
      if (!request.signal.aborted) setError(e instanceof Error && /^[\u0600-\u06ff]/.test(e.message)
        ? e.message : 'تعذّر التحقق من الترتيب. راجع الاتصال وصلاحية الوصول ثم أعد المحاولة.');
    } finally {
      active.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  };
  return <div className="space-y-1">
    <button type="button" onClick={() => void verify()} disabled={busy}
      className="min-h-11 rounded-lg border border-slate-300 px-3 font-bold text-blue-800 hover:bg-blue-50 focus-visible:outline-2 disabled:opacity-60 sm:min-h-9 dark:border-slate-600 dark:text-blue-300 dark:hover:bg-slate-800">
      {busy ? 'جارٍ التحقق…' : preview || error ? 'إعادة التحقق من الترتيب' : 'تحقّق من ترتيب قائمة التشغيل'}
    </button>
    {error && <p role="alert" className="text-rose-700 dark:text-rose-300">{error}</p>}
    {preview && <>
      <p role="status">تحقّق الخادم من ترتيب قائمة التشغيل · القصص {preview.rows.length} · الظهورات {preview.rows.reduce((n, row) => n + row.cues.length, 0)}</p>
      {preview.external && <p className="text-amber-800 dark:text-amber-300">يحتوي الترتيب على قالب خارجي. يحتاج ملف الكنترول المحلي إلى قوالب مدار الأصلية.</p>}
      <ol aria-label="ترتيب قائمة التشغيل المتحقق منه" className="max-h-72 list-decimal space-y-2 overflow-auto ps-6">
        {preview.rows.map(row => <li key={row.storyId}>
          <strong><bdi>{row.slug}</bdi></strong>
          <OgrafCueList cues={row.cues} names={names} previewScope={previewScope} />
        </li>)}
      </ol>
    </>}
  </div>;
}

export function OgrafReadinessPanel({ bulletin, stories, names, loadNames, previewScope }: Props) {
  const [open, setOpen] = useState(false);
  const { counts, omissions } = rundownBreakdown(bulletin, stories);
  const timingIssue = rundownTimingIssue(selectOgrafStories(bulletin, stories));
  if (!counts.eligible && !omissions.length) return null;
  const saving = dataStore.hasPendingWrite('bulletins', bulletin.id) ||
    stories.some(story => dataStore.hasPendingWrite('bulletinStories', story.id));
  return <details dir="rtl" className="min-w-0 basis-full px-2 text-start text-xs text-slate-800 [overflow-wrap:anywhere] dark:text-slate-100"
    onToggle={event => {
      setOpen(event.currentTarget.open);
      if (event.currentTarget.open) loadNames();
    }}>
    <summary className="cursor-pointer py-2 font-bold tabular-nums text-blue-800 dark:text-blue-300">
      مراجعة الترتيب · <span className="inline-block">{timingIssue ? 'تعذّر الترتيب بسبب التوقيت' : 'مؤهّل مبدئيًا ' + counts.eligible}</span>
      {' '}<span className="inline-block">· بانتظار الاعتماد {counts.pending}</span>
      {' '}<span className="inline-block">· مستبعد {counts.excluded}</span>
      {' '}<span className="inline-block">· مخفي {counts.hidden}</span>
    </summary>
    {open && <div className={'grid gap-3 pb-2 ' + (counts.eligible && omissions.length ? 'md:grid-cols-2' : '')}>
      {timingIssue ? <p role="alert">{timingIssue}</p> : saving ? <p role="status">بانتظار تأكيد حفظ النشرة والقصص قبل التحقق.</p> : counts.eligible > 0 &&
        <Preview key={JSON.stringify([bulletin.updatedAt, stories.map(story => [story.id, story.updatedAt, story.rank])])}
          bulletin={bulletin} stories={stories} names={names} previewScope={previewScope} />}
      {omissions.length > 0 && <div className="min-w-0 space-y-1 rounded-lg bg-slate-50 p-2 dark:bg-slate-900">
        <strong className="block">خارج ترتيب الكنترول</strong>
        <ul className="max-h-60 space-y-2 overflow-auto">
          {omissions.map(({ story, reason, cues }) => <li key={story.id}>
            <strong><bdi>{story.slug}</bdi></strong>{reason && <> · {reason}</>}
            <OgrafCueList cues={cues} names={names} />
          </li>)}
        </ul>
      </div>}
    </div>}
  </details>;
}

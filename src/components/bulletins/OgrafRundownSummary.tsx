import { lazy, Suspense, useEffect, useState } from 'react';
import { listApprovedGraphics } from '../../services/graphicsStudioDraftsApi';
import { ografTimingError, primaryOgrafLayer } from '../../shared/ografInstances';
import { graphicTime, type GraphicVideo } from './ografInstanceDraft';
import { storyCues, type RundownCue, type RundownGraphics } from './ografRundownReadiness';

const CuePreview = lazy(() => import('./OgrafCuePreview'));

// Share one metadata request across expanded rows. Never open a package to obtain its name.
export function useOgrafNames(scope?: string) {
  const [requested, setRequested] = useState<string>();
  const [result, setResult] = useState<{ scope: string; names: Map<string, string> }>();
  useEffect(() => {
    if (!scope || scope !== requested) return;
    const request = new AbortController();
    void listApprovedGraphics(request.signal).then(({ items }) => {
      if (!request.signal.aborted) setResult({ scope, names: new Map(items.map(item => [item.id + ':' + item.revision, item.name])) });
    }).catch(() => { if (!request.signal.aborted) setRequested(undefined); });
    return () => request.abort();
  }, [scope, requested]);
  return { names: scope && result?.scope === scope ? result.names : undefined, loadNames: () => setRequested(scope), previewScope: scope };
}

type PreviewProps = { previewScope?: string; getVideos?: () => GraphicVideo[]; duration?: number };
export function OgrafCueList({ cues, names, previewScope, getVideos, duration }: PreviewProps & { cues: RundownCue[]; names?: Map<string, string> }) {
  const [active, setActive] = useState<string>();
  const selected = previewScope && active ? cues.find(cue => !cue.hidden && JSON.stringify([previewScope, cue]) === active) : undefined;
  return <ol className="list-decimal space-y-1 ps-5 marker:tabular-nums">
    {cues.map((cue, index) => {
      const { id, reference, values, layer, hidden, ...timing } = cue;
      const name = names?.get(reference.candidateId + ':' + reference.revision);
      const text = values.map(value => value.text).join(' · ');
      return <li key={id} className="min-w-0 [overflow-wrap:anywhere]">
        <strong>{id === 'primary' && 'القالب الأساسي · '}<bdi>{name || text || 'قالب مثبت'}</bdi></strong>
        {name && text && <bdi className="block">{text}</bdi>}
        <span className="block text-slate-600 dark:text-slate-300">
          مراجعة {reference.revision} · طبقة {layer ?? primaryOgrafLayer} · {graphicTime(timing)}
          {hidden && <strong> · مخفي</strong>}
          {previewScope && !hidden && <button type="button" className="ms-2 min-h-9 font-bold text-blue-800 underline dark:text-blue-300"
            aria-label={'معاينة الجرافيك ' + (index + 1)} aria-haspopup="dialog"
            onClick={e => { e.stopPropagation(); setActive(JSON.stringify([previewScope, cue])); }}>معاينة</button>}
        </span>
        {selected === cue && <Suspense fallback={<span role="status">فتح المعاينة…</span>}>
          <CuePreview cue={cue} name={name} videos={getVideos?.()} duration={duration} close={() => setActive(undefined)} />
        </Suspense>}
      </li>;
    })}
  </ol>;
}

export function OgrafRundownSummary({ source, duration, reason, names, loadNames, previewScope, getVideos }: PreviewProps & {
  source: RundownGraphics;
  reason?: string;
  names?: Map<string, string>;
  loadNames?: () => void;
}) {
  const items = source.ografInstances ?? [];
  const total = items.length + Number(!!source.approvedOgraf);
  if (!total || import.meta.env.VITE_MADAR_GRAPHICS_STUDIO_DRAFTS === 'false') return null;
  const hidden = items.filter(item => item.hidden).length;
  const error = ografTimingError(items, duration, source.approvedOgraf ? source.approvedOgrafUsage : null);
  return <details dir="rtl" className="min-w-0 max-w-full text-start text-xs text-slate-700 dark:text-slate-200"
    onToggle={event => { if (event.currentTarget.open) loadNames?.(); }}>
    <summary className="cursor-pointer py-1 font-bold text-blue-800 dark:text-blue-300">جرافيك · {total}{hidden ? ' · مخفي ' + hidden : ''}</summary>
    {reason && <p className="font-bold">خارج ترتيب الكنترول · {reason}</p>}
    {error && <p className="text-amber-800 dark:text-amber-300">{error}</p>}
    <OgrafCueList cues={storyCues(source)} names={names} previewScope={previewScope} duration={duration} getVideos={getVideos} />
  </details>;
}

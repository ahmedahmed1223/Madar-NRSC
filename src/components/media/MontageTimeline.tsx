import { Play, Redo2, Undo2 } from 'lucide-react';
import { useRef, useState } from 'react';
import type { MediaProjectClip } from '../../shared/mediaProjects';
import { montageTimecode, type MontageSegment } from './montageTime';

interface TimelineProps {
  segments: MontageSegment[];
  position: number;
  activeId?: string;
  readOnly: boolean;
  canUndo: boolean;
  canRedo: boolean;
  titleFor: (clip: MediaProjectClip) => string;
  canPreview: (clip: MediaProjectClip) => boolean;
  onSeek: (ms: number) => void;
  onPlayClip: (index: number) => void;
  onPlaySequence: () => void;
  onMove: (id: string, target: string, after: boolean) => void;
  onUndo: () => void;
  onRedo: () => void;
}

const tool = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-blue-600';

export function MontageTimeline({
  segments, position, activeId, readOnly, canUndo, canRedo, titleFor, canPreview,
  onSeek, onPlayClip, onPlaySequence, onMove, onUndo, onRedo,
}: TimelineProps) {
  const [zoom, setZoom] = useState(1);
  const dragging = useRef<string | undefined>(undefined);
  const [targetId, setTargetId] = useState('');
  const total = segments.at(-1)?.end ?? 0;
  const tracks = total ? segments.filter(segment => segment.end > segment.start) : [];
  const markers = [0, .25, .5, .75, 1];
  const progress = total ? Math.min(position, total) / total * 100 : 0;

  return <section aria-label="الخط الزمني" className="min-w-0 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="font-bold text-slate-900">الخط الزمني</h2>
      <p className="text-xs text-slate-700"><bdi>{segments.length}</bdi> مقطع · <bdi className="tabular-nums">{montageTimecode(total)}</bdi></p>
      <div className="ms-auto flex min-w-0 flex-wrap items-center gap-1.5">
        {!readOnly && <>
          <button type="button" className={tool} aria-label="تراجع عن تعديل المقاطع" title="تراجع" disabled={!canUndo} onClick={onUndo}><Undo2 size={16} aria-hidden="true" /></button>
          <button type="button" className={tool} aria-label="إعادة تعديل المقاطع" title="إعادة" disabled={!canRedo} onClick={onRedo}><Redo2 size={16} aria-hidden="true" /></button>
        </>}
        <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700">
          تكبير
          <select className={tool} aria-label="تكبير الخط الزمني" value={zoom} onChange={event => setZoom(Number(event.target.value))}>
            <option value={1}>ملاءمة</option><option value={2}>×2</option><option value={4}>×4</option>
          </select>
        </label>
        <button type="button" className={tool} disabled={!segments.length || segments.some(({ clip }) => !canPreview(clip))}
          onClick={onPlaySequence}><Play size={15} aria-hidden="true" />معاينة التسلسل</button>
      </div>
    </div>
    {total > 0 && <div dir="ltr" className="min-w-0 overflow-x-auto overscroll-x-contain rounded-lg border border-slate-200 bg-white p-2">
      <div className="relative grid gap-1" style={{ minWidth: `${zoom * 100}%` }}>
        <div className="flex justify-between text-2xs font-medium tabular-nums text-slate-700" aria-hidden="true">
          {markers.map(marker => <span key={marker}>{montageTimecode(total * marker)}</span>)}
        </div>
        <input type="range" min={0} max={total} step={1} value={Math.min(total, position)} aria-label="موضع التشغيل في الخط الزمني"
          aria-valuetext={montageTimecode(position)} className="m-0 min-h-8 w-full cursor-ew-resize accent-blue-700"
          onChange={event => onSeek(event.currentTarget.valueAsNumber)} />
        <div className="relative flex min-w-0 overflow-hidden rounded-md">
          {tracks.map(segment => {
            const { clip } = segment;
            const index = segments.indexOf(segment);
            return (
              <button key={clip.id} type="button"
                className={'min-h-11 min-w-0 truncate border-e border-white px-1 text-xs font-semibold focus-visible:outline-2 focus-visible:-outline-offset-2 ' +
                  (activeId === clip.id ? 'bg-blue-700 text-white' : 'bg-blue-100 text-blue-900 hover:bg-blue-200') +
                  (targetId === clip.id ? ' outline-2 -outline-offset-2 outline-blue-800' : '')}
                style={{ flex: `${clip.endMs - clip.startMs} 0 0%` }}
                aria-label={'تشغيل المقطع ' + (index + 1) + ' من الخط الزمني'}
                title={titleFor(clip)} aria-pressed={activeId === clip.id} disabled={!canPreview(clip)}
                draggable={!readOnly} onClick={() => onPlayClip(index)}
                onDragStart={event => {
                  if (readOnly) { event.preventDefault(); return; }
                  dragging.current = clip.id;
                  event.dataTransfer.setData('text/plain', clip.id);
                  event.dataTransfer.effectAllowed = 'move';
                }}
                onDragOver={event => {
                  if (!dragging.current || dragging.current === clip.id || readOnly) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'move';
                  setTargetId(clip.id);
                }}
                onDragLeave={() => setTargetId('')}
                onDragEnd={() => { dragging.current = undefined; setTargetId(''); }}
                onDrop={event => {
                  if (!dragging.current || readOnly) return;
                  event.preventDefault();
                  const { left, width } = event.currentTarget.getBoundingClientRect();
                  onMove(dragging.current, clip.id, event.clientX > left + width / 2);
                  dragging.current = undefined;
                  setTargetId('');
                }}>
                <span dir="auto">{titleFor(clip)}</span>
              </button>
            );
          })}
          <span className="pointer-events-none absolute inset-y-0 w-0.5 bg-blue-900" style={{ insetInlineStart: `min(calc(100% - 2px), ${progress}%)` }} aria-hidden="true" />
        </div>
      </div>
    </div>}
  </section>;
}

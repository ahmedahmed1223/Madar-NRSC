import { useEffect, useRef, useState } from 'react';
import { Pause, Play, RotateCcw } from 'lucide-react';
import type { OgrafInstance } from '../../shared/ografInstances';
import type { ApprovedDefinition } from './ApprovedOgrafFields';
import { GraphicsCanvas } from '../media/GraphicsCanvas';
import { ografCanvasSizes } from '../../shared/ografTemplateDocument';

export function OgrafSequence({ items, primary, definitions }: {
  items: OgrafInstance[]; primary?: OgrafInstance; definitions: Record<string, ApprovedDefinition | null>;
}) {
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const offset = useRef(0);
  const timed = (primary ? [primary, ...items] : items).filter(i => !i.hidden && i.startMs !== undefined && i.durationMs)
    .sort((a, b) => a.layer - b.layer).map(item => ({
      item, doc: definitions[item.reference.candidateId + ':' + item.reference.revision]?.document,
      start: item.startMs!, end: item.startMs! + item.durationMs!,
    }));
  const ratio = timed[0]?.doc?.aspectRatio;
  const ready = ratio && timed.every(entry => entry.doc?.aspectRatio === ratio);
  const end = Math.max(0, ...timed.map(entry => entry.end));
  const seek = (ms: number) => { offset.current = ms; setTime(ms); };
  useEffect(() => { setPlaying(false); seek(0); }, [items, primary, ready]);
  useEffect(() => {
    if (!playing || !ready) return;
    const start = performance.now() - (offset.current >= end ? 0 : offset.current);
    let frame = 0;
    const step = () => {
      const now = Math.floor(performance.now() - start);
      seek(Math.min(now, end));
      if (now < end) frame = requestAnimationFrame(step);
      else setPlaying(false);
    };
    step();
    return () => cancelAnimationFrame(frame);
  }, [playing, end, ready]);
  if (!timed.length) return null;
  if (!ready) return <p>تحتاج المعاينة المتزامنة إلى تصاميم مدار جاهزة بالأبعاد نفسها. يمكنك معاينة كل قالب من صفّه.</p>;
  const { width, height } = ografCanvasSizes[ratio];
  return <details className="rounded-lg border border-slate-200 p-2" onToggle={e => { if (!e.currentTarget.open) setPlaying(false); }}>
    <summary className="cursor-pointer py-2 font-bold">معاينة التتابع خارج الهواء · {timed.length} عناصر مؤقّتة</summary>
    <div className="relative mx-auto rounded-lg bg-slate-900" style={{ maxWidth: width / height * 42 + 'vh', aspectRatio: width + '/' + height }}>
      {timed.map(({ doc, item, start, end }) => doc && start <= time && time < end &&
        <div key={item.id} className="absolute inset-0">
          <GraphicsCanvas transparent document={doc} values={item.values.map(v => ({ ...v, text: v.text.trim() })).filter(v => v.text)}
            animate={!window.matchMedia('(prefers-reduced-motion: reduce)').matches}
            timeMs={Math.min(time - start, Math.max(...doc.layers.map(l => l.endMs)) - 1)} />
        </div>)}
    </div>
    <div className="flex items-center gap-2">
      <button type="button" className="grid size-11 place-items-center" aria-label={playing ? 'إيقاف التتابع مؤقتًا' : 'تشغيل التتابع'}
        onClick={() => setPlaying(!playing)}>{playing ? <Pause size={17}/> : <Play size={17}/>}</button>
      <button type="button" className="grid size-11 place-items-center" aria-label="إعادة التتابع للبداية"
        onClick={() => { setPlaying(false); seek(0); }}><RotateCcw size={16}/></button>
      <input type="range" dir="ltr" className="min-w-0 flex-1" min={0} max={end} value={time} aria-label="موضع معاينة التتابع"
        onChange={e => { setPlaying(false); seek(e.target.valueAsNumber); }} />
      <span dir="ltr" className="tabular-nums">{(time / 1000).toFixed(1)} / {(end / 1000).toFixed(1)} s</span>
    </div>
  </details>;
}

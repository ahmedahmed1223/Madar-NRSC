import { ografTimingError, type OgrafInstance } from '../../shared/ografInstances';
import { graphicTime } from './ografInstanceDraft';

export function OgrafRundownSummary({ items = [], primary, duration }: {
  items?: OgrafInstance[];
  primary: boolean;
  duration?: number;
}) {
  const total = items.length + Number(primary);
  if (!total || import.meta.env.VITE_MADAR_GRAPHICS_STUDIO_DRAFTS === 'false') return null;
  const hidden = items.filter(item => item.hidden).length;
  const error = ografTimingError(items, duration);
  return <details className="min-w-0 max-w-full text-xs text-slate-700">
    <summary className="cursor-pointer py-1 font-bold text-blue-800">جرافيك · {total}{hidden ? ' · مخفي ' + hidden : ''}</summary>
    {error && <p className="text-amber-800">{error}</p>}
    {primary && <p>القالب الأساسي</p>}
    <ol className="space-y-1">
      {items.map((item, i) => <li key={item.id} className="[overflow-wrap:anywhere]">
        <span className="font-bold">{i + 1}. {item.values.map(value => value.text).join(' · ') || 'مراجعة ' + item.reference.revision}</span>
        <span className="block">طبقة {item.layer} · {graphicTime(item)}{item.hidden && ' · مخفي'}</span>
      </li>)}
    </ol>
  </details>;
}

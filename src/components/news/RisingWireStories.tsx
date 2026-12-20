import { useEffect, useMemo, useState } from 'react';
import { ExternalLink, TrendingUp } from 'lucide-react';
import { editorialDefaults } from '../../shared/editorialDefaults';
import { publicWireLink, risingDraft, risingWires } from '../../shared/wireClustering';
import { apiService } from '../../services/api';
import type { WireItem } from '../../types';

export type WireDraftHandler = (wire: WireItem, options?: { breaking: boolean; sources: string[] }) => void;

export function RisingWireStories({ wires, stationId, onDraft, onReview, canBreak }: {
  wires: WireItem[]; stationId?: string; onDraft?: WireDraftHandler; onReview?: (id: string) => void; canBreak?: boolean;
}) {
  const { wireSourceMinimum, wireWindowMinutes } = editorialDefaults(apiService.getSettings(), stationId);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!wireSourceMinimum) return;
    const timer = window.setInterval(() => { if (!document.hidden) setTick(t => t + 1); }, 30_000);
    return () => window.clearInterval(timer);
  }, [wireSourceMinimum]);
  const clusters = useMemo(() => risingWires(wires, Date.now(), wireSourceMinimum, wireWindowMinutes),
    [wires, wireSourceMinimum, wireWindowMinutes, tick]);
  if (!clusters.length) return null;
  const button = 'inline-flex min-h-11 items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:border-amber-600';
  return <section aria-label="القصص المتصاعدة" className="max-h-80 space-y-2 overflow-y-auto">
    {clusters.map(reports => {
      const { wire, sources } = risingDraft(reports);
      return <article key={wire.id} className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-slate-900">
        <p className="flex flex-wrap items-center gap-2 text-xs font-bold text-amber-900">
          <TrendingUp className="size-4" aria-hidden="true" />قصة متصاعدة · {reports.length} مصادر خلال {wireWindowMinutes} دقيقة
        </p>
        <h3 className="font-semibold">{wire.title}</h3>
        <details>
          <summary className="cursor-pointer text-xs font-semibold">مقارنة البرقيات وروابطها الأصلية</summary>
          <ul className="mt-2 divide-y divide-amber-200">{reports.map(report => {
            const link = publicWireLink(report.link);
            return <li key={report.id} className="py-2 text-sm [overflow-wrap:anywhere]">
              <a href={link ?? '/wires/' + encodeURIComponent(report.id)} rel="noopener noreferrer" target="_blank"
                className="inline-flex items-center gap-1 font-semibold text-blue-800 underline">
                {report.sourceName}<ExternalLink className="size-3.5" aria-hidden="true" />
              </a> · {report.title}
              {report.summary && <p className="mt-1 text-xs">{report.summary.slice(0, 350)}</p>}
            </li>;
          })}</ul>
        </details>
        {(onDraft || onReview) && <>
          <p className="text-xs text-slate-700">تقارب التغطية لا يؤكد صحة الخبر. راجع الأرقام ونسبة المعلومات إلى مصادرها.</p>
          <div className="flex flex-wrap gap-2">
            {onDraft && <button type="button" className={button} onClick={() => onDraft(wire, { breaking: false, sources })}>تحويل إلى مسودة خبر</button>}
            {onDraft && canBreak && <button type="button" className={button} onClick={() => onDraft(wire, { breaking: true, sources })}>تحويل إلى مسودة عاجل</button>}
            {onReview && <button type="button" className={button} onClick={() => onReview(wire.id)}>فكرة متابعة من {wire.sourceName}</button>}
          </div>
        </>}
      </article>;
    })}
  </section>;
}

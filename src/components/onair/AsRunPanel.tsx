import { GregorianDateField } from '../common/GregorianDateReadback';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import React, { useState } from 'react';
import { ChevronLeft, ChevronRight, History } from 'lucide-react';
import type { User } from '../../types';
import { apiService } from '../../services/api';
import { useLiveData } from '../../hooks/useLiveData';
import { asRunForDay, asRunVariance, type AsRunShow } from '../../shared/asrun';
import { arabicDate, addDaysIso, localDateString } from '../../shared/dates';
import { mmss, plainText } from '../../shared/bulletins';
import { ExportMenu, docContext } from '../common/ExportMenu';
import { asRunDoc } from '../../services/documents/builders';
import { dataStore } from '../../services/dataStore';
import { COLLECTIONS } from '../../shared/collections';
import { segmentGuests } from '../../shared/episodePlan';
import { downloadBroadcastArchive } from '../../services/broadcastArchiveExport';
import { notify } from '../../services/notify';
import { AsRunFollowUp } from './AsRunFollowUp';
import { useUiStyle } from '../../hooks/useUiStyle';

const addDays = addDaysIso;
const clock = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString(appLocale(), { ...zoneOptions(), hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—');
const signed = (n: number | null) => (n === null ? '—' : `${n > 0 ? '+' : n < 0 ? '-' : ''}${mmss(Math.abs(n))}`);
const tone = (n: number | null) => (n === null || Math.abs(n) < 30 ? 'text-slate-600' : n > 0 ? 'text-rose-700' : 'text-amber-700');

function VarianceSummary({ show }: { show: AsRunShow }) {
  const { net, overruns, underruns } = asRunVariance(show);
  if (net === null && !overruns.length && !underruns.length) return null;
  return <section aria-label="أكبر فروق التوقيت" className="grid gap-2 border-b border-slate-200 p-3 text-sm sm:grid-cols-3">
    {net !== null && <p className="font-bold">صافي الفرق عن الخطة <bdi dir="ltr">{signed(net)}</bdi></p>}
    {([['أكبر الزيادات', overruns], ['أكبر الاختصارات', underruns]] as const).map(([title, rows]) => rows.length > 0 &&
      <div key={title}><h4 className="font-semibold">{title}</h4>
        <ul>{rows.map(row => <li key={row.segmentId + row.startedAt}>
          {row.title} · <bdi dir="ltr" className={tone(row.diffSeconds)}>{signed(row.diffSeconds)}</bdi>
          <span className="text-xs text-slate-600"> · {row.operatorName ? 'شغّلها ' + row.operatorName : 'مشغّل الفقرة غير مسجّل'}</span>
        </li>)}</ul>
      </div>)}
  </section>;
}

/** What actually aired on a day, segment by segment, against the plan. */
export const AsRunPanel: React.FC<{ currentUser: User }> = ({ currentUser }) => {
  const { isClassic } = useUiStyle();
  useLiveData(['onAir', 'episodes', 'bulletins', 'bulletinStories', 'offlineAirSessions', 'newsCorrections'], 5000);
  const [day, setDay] = useState(localDateString());
  const [exporting, setExporting] = useState<string | null>(null);
  const states = apiService.getOnAirStates();
  const rundownShows = apiService.getAirShows();
  const shows = asRunForDay(states, rundownShows, day);
  const offline = dataStore.get<any[]>(COLLECTIONS.offlineAirSessions.storageKey, []).filter(row => localDateString(new Date(row.importedAt)) === day);
  const exportRun = async (id: string) => {
    const state = states.find(row => row.episodeId === id && row.status === 'ENDED');
    if (!state || exporting) return;
    setExporting(id);
    try {
      const show = rundownShows.find(row => row.id === id);
      const fallback = (show?.rundown || []).map(segment => ({
        id: segment.id, title: segment.title, plannedSeconds: Number(segment.durationSeconds) || 0,
        script: plainText(segment.scriptText || segment.script || ''), newsId: segment.newsId,
        guestNames: segmentGuests(segment).map(guest => guest.guestName).filter(Boolean),
      }));
      await downloadBroadcastArchive(state, fallback, apiService.getNewsCorrections());
    } catch {
      notify({ type: 'error', message: 'تعذر تجهيز حزمة أرشيف البث.' });
    } finally {
      setExporting(null);
    }
  };

  if (isClassic) {
    return (
      <div className="space-y-4" data-testid="asrun">
        {offline.length > 0 && <section aria-label="سجلات التشغيل المحلي المستوردة" className="border-b border-slate-200 pb-4"><h3 className="font-bold">سجلات تشغيل محلي مستوردة</h3>{offline.map(row => <details key={row.id} className="py-2"><summary className="cursor-pointer min-h-11">{row.showId} · {row.actorName} · استيراد {clock(row.importedAt)}</summary><p className="text-sm">الأوقات مُبلّغ عنها من الجهاز المحلي، وليست أوامر بث مشتركة.</p><ol className="text-sm space-y-1">{row.events.map((event: any) => <li key={event.id}>{event.sequence}. {event.action} · {event.segmentId} · {clock(new Date(event.at).toISOString())}</li>)}</ol></details>)}</section>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => setDay(addDays(day, -1))} aria-label="اليوم السابق" className="p-2 rounded-lg border border-slate-200 bg-white">
              <ChevronRight className="w-4 h-4" />
            </button>
            <span className="text-sm font-bold text-slate-800 min-w-[9rem] text-center">{arabicDate(day)}</span>
            <button type="button" onClick={() => setDay(addDays(day, 1))} aria-label="اليوم التالي" className="p-2 rounded-lg border border-slate-200 bg-white">
              <ChevronLeft className="w-4 h-4" />
            </button>
            <GregorianDateField type="date" aria-label="التاريخ" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} className="px-2 py-1.5 border border-slate-200 rounded-lg text-xs bg-white" />
          </div>
          <ExportMenu items={[{ id: 'asrun', label: 'سجل البث الفعلي لليوم', hint: `${shows.length} بث — الأوقات الفعلية مقابل المخطط`, build: () => asRunDoc(shows, day, docContext()) }]} />
        </div>

        {shows.length === 0 ? (
          <div className="bg-white p-10 text-center rounded-2xl border border-dashed border-slate-300 text-xs text-slate-500 flex flex-col items-center gap-2">
            <History className="w-8 h-8 text-slate-300" />
            لم يُسجَّل بث في {arabicDate(day)}. يُسجَّل كل ما يُشغَّل من «وضع الهواء» تلقائياً.
          </div>
        ) : (
          shows.map((s) => {
            const archived = states.find(state => state.episodeId === s.id && state.startedAt === s.startedAt && state.status === 'ENDED');
            return (
            <section key={`${s.id}-${s.startedAt}`} aria-label={`${s.programName} — ${s.title}`} className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
              <div className="p-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                <span className="font-mono font-bold text-slate-800" dir="ltr">{clock(s.startedAt)}</span>
                <strong className="text-slate-800">{s.programName ? `${s.programName}: ` : ''}{s.title}</strong>
                {s.status === 'LIVE' && <span className="px-2 py-0.5 rounded bg-red-600 text-white text-2xs font-bold">على الهواء</span>}
                <span className="text-slate-500">
                  الفعلي <b className="font-mono" dir="ltr">{s.actualSeconds === null ? '—' : mmss(s.actualSeconds)}</b> مقابل <b className="font-mono" dir="ltr">{mmss(s.plannedSeconds)}</b>
                </span>
                {s.startDelaySeconds !== null && (
                  <span className={tone(s.startDelaySeconds)}>
                    البداية <b className="font-mono" dir="ltr">{signed(s.startDelaySeconds)}</b> عن الموعد
                  </span>
                )}
                {s.operatorName && <span className="text-slate-500">التشغيل: {s.operatorName}</span>}
                {s.status === 'ENDED' && <button type="button" disabled={!!exporting} className="rounded-md border border-slate-300 bg-white px-2 py-1 min-h-9 font-semibold text-blue-700 disabled:opacity-60" onClick={() => void exportRun(s.id)}>{exporting === s.id ? 'جارٍ تجهيز الحزمة…' : 'تنزيل أرشيف البث ZIP'}</button>}
              </div>
              <VarianceSummary show={s} />
              <div className="overflow-x-auto">
                <table className="w-full text-xs min-w-[640px]">
                  <thead className="text-2xs text-slate-500">
                    <tr>
                      <th className="p-2 text-right">البداية</th>
                      <th className="p-2 text-right">النهاية</th>
                      <th className="p-2 text-right">الفقرة / القصة</th>
                      <th className="p-2 text-center">المخطط</th>
                      <th className="p-2 text-center">الفعلي</th>
                      <th className="p-2 text-center">الفرق</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.rows.map((r, i) => (
                      <tr key={`${r.segmentId}-${i}`} className="border-t border-slate-100">
                        <td className="p-2 font-mono" dir="ltr">{clock(r.startedAt)}</td>
                        <td className="p-2 font-mono" dir="ltr">{clock(r.endedAt)}</td>
                        <td className="p-2 font-bold text-slate-800">{r.title}</td>
                        <td className="p-2 text-center font-mono" dir="ltr">{r.plannedSeconds === null ? '—' : mmss(r.plannedSeconds)}</td>
                        <td className="p-2 text-center font-mono" dir="ltr">{r.actualSeconds === null ? '—' : mmss(r.actualSeconds)}</td>
                        <td className={`p-2 text-center font-mono font-bold ${tone(r.diffSeconds)}`} dir="ltr">{signed(r.diffSeconds)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {archived && <AsRunFollowUp state={archived} user={currentUser} formatTime={clock} />}
            </section>
            );
          })
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4" data-testid="asrun">
      {offline.length > 0 && (
        <section aria-label="سجلات التشغيل المحلي المستوردة" className="rounded-2xl border border-slate-200/90 bg-white px-4 py-2 shadow-2xs">
          <h3 className="font-bold text-slate-900 pt-1">سجلات تشغيل محلي مستوردة</h3>
          {offline.map(row => (
            <details key={row.id} className="py-2 border-t border-slate-100 first-of-type:border-t-0">
              <summary className="cursor-pointer min-h-11 flex items-center text-sm font-medium text-slate-800">{row.showId} · {row.actorName} · استيراد {clock(row.importedAt)}</summary>
              <p className="text-sm text-slate-600 mt-1">الأوقات مُبلّغ عنها من الجهاز المحلي، وليست أوامر بث مشتركة.</p>
              <ol className="text-sm space-y-1 mt-1.5 text-slate-700">{row.events.map((event: any) => <li key={event.id}>{event.sequence}. {event.action} · {event.segmentId} · {clock(new Date(event.at).toISOString())}</li>)}</ol>
            </details>
          ))}
        </section>
      )}
      <div className="rounded-2xl border border-slate-200/90 bg-white p-3 shadow-2xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1">
            <button type="button" onClick={() => setDay(addDays(day, -1))} aria-label="اليوم السابق" className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 grid place-items-center rounded-lg border border-transparent hover:border-slate-200 hover:bg-white text-slate-700">
              <ChevronRight className="w-4 h-4" />
            </button>
            <span className="text-xs sm:text-sm font-bold text-slate-800 min-w-[8.5rem] text-center px-2">{arabicDate(day)}</span>
            <button type="button" onClick={() => setDay(addDays(day, 1))} aria-label="اليوم التالي" className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 grid place-items-center rounded-lg border border-transparent hover:border-slate-200 hover:bg-white text-slate-700">
              <ChevronLeft className="w-4 h-4" />
            </button>
          </div>
          <GregorianDateField type="date" aria-label="التاريخ" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} className="min-h-11 sm:min-h-9 px-3 py-1.5 border border-slate-200 rounded-xl text-xs bg-white font-mono" />
        </div>
        <ExportMenu items={[{ id: 'asrun', label: 'سجل البث الفعلي لليوم', hint: `${shows.length} بث — الأوقات الفعلية مقابل المخطط`, build: () => asRunDoc(shows, day, docContext()) }]} />
      </div>

      {shows.length === 0 ? (
        <div className="bg-white p-10 text-center rounded-2xl border border-dashed border-slate-300/90 shadow-2xs text-xs text-slate-500 flex flex-col items-center gap-2.5">
          <span className="h-11 w-11 rounded-2xl bg-slate-100 grid place-items-center text-slate-400">
            <History className="w-5 h-5" aria-hidden="true" />
          </span>
          <span>لم يُسجَّل بث في {arabicDate(day)}. يُسجَّل كل ما يُشغَّل من «وضع الهواء» تلقائياً.</span>
        </div>
      ) : (
        shows.map((s) => {
          const archived = states.find(state => state.episodeId === s.id && state.startedAt === s.startedAt && state.status === 'ENDED');
          return (
          <section key={`${s.id}-${s.startedAt}`} aria-label={`${s.programName} — ${s.title}`} className="bg-white border border-slate-200/90 rounded-2xl shadow-2xs overflow-hidden">
            <div className="p-3.5 bg-slate-50/80 border-b border-slate-200 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
              <span className="font-mono font-bold text-slate-800 tabular-nums" dir="ltr">{clock(s.startedAt)}</span>
              <strong className="text-slate-900">{s.programName ? `${s.programName}: ` : ''}{s.title}</strong>
              {s.status === 'LIVE' && <span className="px-2.5 py-0.5 rounded-lg bg-red-600 text-white text-2xs font-bold">على الهواء</span>}
              <span className="text-slate-600 tabular-nums">
                الفعلي <b className="font-mono text-slate-900" dir="ltr">{s.actualSeconds === null ? '—' : mmss(s.actualSeconds)}</b> مقابل <b className="font-mono text-slate-900" dir="ltr">{mmss(s.plannedSeconds)}</b>
              </span>
              {s.startDelaySeconds !== null && (
                <span className={`${tone(s.startDelaySeconds)} tabular-nums`}>
                  البداية <b className="font-mono" dir="ltr">{signed(s.startDelaySeconds)}</b> عن الموعد
                </span>
              )}
              {s.operatorName && <span className="text-slate-600">التشغيل: {s.operatorName}</span>}
              {s.status === 'ENDED' && <button type="button" disabled={!!exporting} className="ms-auto rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3 py-1.5 min-h-11 sm:min-h-9 font-semibold text-blue-700 disabled:opacity-60" onClick={() => void exportRun(s.id)}>{exporting === s.id ? 'جارٍ تجهيز الحزمة…' : 'تنزيل أرشيف البث ZIP'}</button>}
            </div>
            <VarianceSummary show={s} />
            <div className="overflow-x-auto">
              <table className="w-full text-xs min-w-[640px]">
                <thead className="bg-slate-50/50 text-2xs text-slate-500">
                  <tr>
                    <th className="p-2.5 text-right font-semibold">البداية</th>
                    <th className="p-2.5 text-right font-semibold">النهاية</th>
                    <th className="p-2.5 text-right font-semibold">الفقرة / القصة</th>
                    <th className="p-2.5 text-center font-semibold">المخطط</th>
                    <th className="p-2.5 text-center font-semibold">الفعلي</th>
                    <th className="p-2.5 text-center font-semibold">الفرق</th>
                  </tr>
                </thead>
                <tbody>
                  {s.rows.map((r, i) => (
                    <tr key={`${r.segmentId}-${i}`} className="border-t border-slate-100">
                      <td className="p-2.5 font-mono tabular-nums" dir="ltr">{clock(r.startedAt)}</td>
                      <td className="p-2.5 font-mono tabular-nums" dir="ltr">{clock(r.endedAt)}</td>
                      <td className="p-2.5 font-bold text-slate-800">{r.title}</td>
                      <td className="p-2.5 text-center font-mono tabular-nums" dir="ltr">{r.plannedSeconds === null ? '—' : mmss(r.plannedSeconds)}</td>
                      <td className="p-2.5 text-center font-mono tabular-nums" dir="ltr">{r.actualSeconds === null ? '—' : mmss(r.actualSeconds)}</td>
                      <td className={`p-2.5 text-center font-mono font-bold tabular-nums ${tone(r.diffSeconds)}`} dir="ltr">{signed(r.diffSeconds)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {archived && <AsRunFollowUp state={archived} user={currentUser} formatTime={clock} />}
          </section>
          );
        })
      )}
    </div>
  );
};

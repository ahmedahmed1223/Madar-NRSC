import { useLiveData } from '../../hooks/useLiveData';
import { apiService } from '../../services/api';
import { airingSummary, type BroadcastArchiveItem, type BroadcastWithArchive } from '../../shared/broadcastArchive';
import { departmentName, departmentsOf } from '../../shared/departments';
import { stationName, stationsOf } from '../../shared/stations';
import { ReportBarChart } from './ReportBarChart';
import { DistributionChart, type DistributionRow } from './AnalyticCharts';
import { useUiStyle } from '../../hooks/useUiStyle';

type AiringGroup = ReturnType<typeof airingSummary>[number];

function airedBy(
  groups: AiringGroup[],
  dimension: 'stationId' | 'departmentId',
  label: (id: string | undefined) => string,
) {
  const counts = new Map<string | undefined, number>();
  for (const group of groups) {
    const id = group[dimension];
    counts.set(id, (counts.get(id) ?? 0) + group.aired);
  }
  return Array.from(counts, ([id, value]) => ({
    id: JSON.stringify([id]), label: label(id), value,
  })).sort((a, b) => b.value - a.value);
}

export function AiringOutcomes({ accepts }: { accepts: (state: BroadcastWithArchive, item: BroadcastArchiveItem) => boolean }) {
  const { style: uiStyle } = useUiStyle();
  useLiveData(['onAir', 'settings'], 30_000);
  const settings = apiService.getSettings();
  const stations = stationsOf(settings);
  const departments = departmentsOf(settings);
  const groups = airingSummary(apiService.getOnAirStates(), accepts);
  const stationLabel = (id?: string) => id ? stationName(stations, id) : 'غير محددة';
  const departmentLabel = (id?: string) => id
    ? departments.find(department => department.id === id)?.name || departmentName(id)
    : 'غير محدد';
  const totals = groups.reduce((total, row) => ({
    aired: total.aired + row.aired,
    deferred: total.deferred + row.deferred,
    killed: total.killed + row.killed,
    notAired: total.notAired + row.prepared - row.aired - row.deferred - row.killed,
  }), { aired: 0, deferred: 0, killed: 0, notAired: 0 });
  const outcomeRows: DistributionRow[] = [
    { id: 'aired', label: 'أُذيعت', value: totals.aired, tone: 'emerald' },
    { id: 'deferred', label: 'مؤجلة', value: totals.deferred, tone: 'amber' },
    { id: 'killed', label: 'مسقطة', value: totals.killed, tone: 'rose' },
    { id: 'not-aired', label: 'لم تُذع', value: totals.notAired, tone: 'slate' },
  ];
  return (
    <section aria-label="المُعدّ والمذاع فعليًا" className="rounded-xl border border-slate-200 bg-white p-4">
      <h2 className="text-sm font-bold text-slate-900">المُعدّ والمذاع فعليًا</h2>
      <p className="mt-1 text-xs text-slate-600">تعتمد الأرقام على الرانداون المحفوظ عند إغلاق البث، وتستبعد الفواصل.</p>
      {groups.length === 0 ? <p className="mt-3 text-sm text-slate-600">لا توجد سجلات بث موثقة ضمن نطاق العرض.</p> : (
        <>
          <div className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <div className="min-w-0">
              {uiStyle === 'midone' && <div className="no-print"><DistributionChart title="نتائج الفقرات المُعدّة" unit="عدد الفقرات" rows={outcomeRows} /></div>}
              <div className={uiStyle === 'midone' ? 'hidden print:block' : undefined}><ReportBarChart title="نتائج الفقرات المُعدّة" rows={outcomeRows} /></div>
            </div>
            <ReportBarChart title="عدد الفقرات المذاعة حسب المحطة" rows={airedBy(groups, 'stationId', stationLabel)} />
            <ReportBarChart title="عدد الفقرات المذاعة حسب القسم" rows={airedBy(groups, 'departmentId', departmentLabel)} />
          </div>
          <div className="mt-3 overflow-x-auto print:overflow-visible" role="region" tabIndex={0} aria-label="نتائج البث حسب المحطة والقسم">
            <table className="min-w-[40rem] w-full text-start text-xs print:min-w-0">
              <thead><tr className="border-b border-slate-200 text-slate-600">
                {['المحطة', 'القسم', 'المُعدّ', 'المذاع', 'مؤجل', 'مسقط', 'لم يُذع', 'نسبة البث'].map(label => <th key={label} scope="col" className="px-2 py-2 text-start">{label}</th>)}
              </tr></thead>
              <tbody>{groups.map(row => (
                <tr key={JSON.stringify([row.stationId, row.departmentId])} className="border-b border-slate-100">
                  <th scope="row" className="px-2 py-2 text-start">{stationLabel(row.stationId)}</th>
                  <td className="px-2 py-2">{departmentLabel(row.departmentId)}</td>
                  {[row.prepared, row.aired, row.deferred, row.killed, row.prepared - row.aired - row.deferred - row.killed, `${Math.round(100 * row.aired / row.prepared)}%`]
                    .map((value, index) => <td key={index} className="px-2 py-2"><bdi>{value}</bdi></td>)}
                </tr>
              ))}</tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

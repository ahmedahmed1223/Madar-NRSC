import { ArrowUpLeft, ChartNoAxesColumn } from 'lucide-react';
import { MetricSparkline } from '../reports/AnalyticCharts';
import { useUiStyle } from '../../hooks/useUiStyle';
import { ChangingCount } from '../common/ChangingCount';

interface DashboardMetric {
  label: string;
  period: string;
  value: number;
  note: string;
  tone: string;
  onSelect?: () => void;
  trend?: readonly (number | null)[];
  trendLabel?: string;
}

/** A ruled overview whose columns fit the available workspace, including a collapsed rail. */
export function DashboardMetrics({ label, metrics }: { label: string; metrics: DashboardMetric[] }) {
  const { isClassic, style } = useUiStyle();
  if (!metrics.length) return null;
  const columns = metrics.length === 3
    ? '@[21rem]/metrics:grid-cols-2 @[33rem]/metrics:grid-cols-3'
    : metrics.length > 1 ? '@[21rem]/metrics:grid-cols-2 @[43rem]/metrics:grid-cols-4' : '';
  return (
    <section aria-label={label} className="midone-dashboard-metrics @container/metrics">
      <ul className={`midone-dashboard-metric-grid grid grid-cols-1 ${isClassic ? 'gap-px overflow-hidden rounded-xl border border-slate-200 bg-slate-200' : 'gap-px overflow-hidden rounded-2xl border border-slate-200 bg-slate-200 shadow-2xs'} ${metrics.length === 2 ? '@[21rem]/metrics:grid-cols-2' : columns}`}>
        {metrics.map((metric) => {
          const Cell = metric.onSelect ? 'button' : 'div';
          return (
            <li key={metric.label} className={`midone-dashboard-metric-tile min-w-0 ${metrics.length === 3 ? 'last:@[21rem]/metrics:col-span-2 last:@[33rem]/metrics:col-span-1' : ''}`}>
              <Cell
                type={metric.onSelect ? 'button' : undefined}
                onClick={metric.onSelect}
                className={isClassic
                  ? `print-text h-full w-full min-w-0 bg-white px-4 py-3 text-start ${metric.onSelect ? 'hover:bg-slate-50 focus-visible:bg-blue-50 focus-visible:outline-offset-[-2px]' : ''}`
                  : `midone-dashboard-metric-cell print-text h-full w-full min-w-0 dashboard-metric bg-white px-3 py-2.5 text-start transition-colors sm:px-4 sm:py-3 ${metric.onSelect ? 'hover:bg-blue-50 focus-visible:bg-blue-50 focus-visible:outline-offset-[-2px]' : ''}`}
              >
                <span className="midone-dashboard-metric-label flex items-start justify-between gap-2">
                  {style === 'midone' ? <span className="midone-dashboard-metric-period"><ChartNoAxesColumn className="size-5" aria-hidden="true" /><span>{metric.period}</span></span> : <span className="min-w-0 text-xs font-semibold text-slate-800">
                    {metric.label} <span className="font-normal text-slate-600">({metric.period})</span>
                  </span>}
                  {metric.onSelect && <ArrowUpLeft className="mt-0.5 size-3.5 shrink-0 text-blue-700" aria-hidden="true" />}
                </span>
                <ChangingCount className={`midone-dashboard-metric-value mt-1 block font-mono text-2xl ${isClassic ? 'font-semibold' : 'font-bold'} tabular-nums leading-tight ${metric.tone}`} value={metric.value} />
                {style === 'midone' && <span className="midone-dashboard-metric-name text-sm font-bold text-slate-800">{metric.label}</span>}
                {style === 'midone' && metric.trend?.some(value => value != null && value !== 0) && metric.trendLabel && <MetricSparkline values={metric.trend} label={metric.trendLabel} />}
                <span className="midone-dashboard-metric-note mt-1 block text-2xs leading-relaxed text-slate-600">{metric.note}</span>
              </Cell>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

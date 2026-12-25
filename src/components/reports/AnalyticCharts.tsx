import { useId, useState } from 'react';

export type ChartTone = 'blue' | 'emerald' | 'amber' | 'rose' | 'violet' | 'slate';
export interface ChartSeries { id: string; label: string; tone?: ChartTone }
export interface ChartPoint { id: string; label: string; values: readonly (number | null)[] }
interface PlotProps { title: string; points: readonly ChartPoint[]; series: readonly ChartSeries[]; unit?: string; className?: string; description?: string }
export interface DistributionRow { id: string; label: string; value: number; tone?: ChartTone }
const tones: readonly ChartTone[] = ['blue', 'emerald', 'amber', 'violet', 'rose', 'slate'];
const color = (tone?: ChartTone, index = 0) => `var(--color-${tone ?? tones[index % tones.length]}-600)`;
const number = new Intl.NumberFormat('ar', { maximumFractionDigits: 2 });
const finite = (value: number | null | undefined): value is number => typeof value === 'number' && Number.isFinite(value);
const formatted = (value: number | null | undefined) => finite(value) ? number.format(value) : 'غير متاح';
const W = 360, H = 136, PAD = 8;
const panel = 'midone-panel min-w-0 scroll-mt-16 rounded-xl border border-slate-200 bg-white p-3 sm:p-4';

/** A zero is measured data; null/undefined is missing and creates a line gap. */
export function chartDomain(points: readonly ChartPoint[], seriesIndices: readonly number[], stacked = false): { min: number; max: number; hasData: boolean } {
  let min = 0, max = 0, hasData = false;
  for (const point of points) {
    let sum = 0;
    for (const index of seriesIndices) {
      const value = point.values[index];
      if (!finite(value)) continue;
      hasData = true;
      if (stacked) sum += Math.max(0, value);
      else { min = Math.min(min, value); max = Math.max(max, value); }
    }
    if (stacked) max = Math.max(max, sum);
  }
  // Keep the zero baseline visible; never divide by zero or manufacture data.
  return { min, max: min === max ? min + 1 : max, hasData };
}

function segments(points: readonly ChartPoint[], index: number, x: (i: number) => number, y: (v: number) => number) {
  const result: { x: number; y: number }[][] = [];
  let current: { x: number; y: number }[] = [];
  points.forEach((point, i) => {
    if (finite(point.values[index])) current.push({ x: x(i), y: y(point.values[index]!) });
    else if (current.length) { result.push(current); current = []; }
  });
  if (current.length) result.push(current);
  return result;
}
const pathFor = (segment: { x: number; y: number }[]) => segment.map((point, i) => `${i ? 'L' : 'M'} ${point.x} ${point.y}`).join(' ');

function Legend({ series, shown, toggle }: { series: readonly ChartSeries[]; shown: readonly number[]; toggle: (id: string) => void }) {
  return <div role="group" aria-label="سلاسل الرسم البياني" className="flex min-w-0 flex-wrap gap-1.5">
    {series.map((item, i) => <button type="button" key={item.id} aria-pressed={shown.includes(i)} aria-disabled={shown.includes(i) && shown.length === 1 ? true : undefined} title={shown.includes(i) && shown.length === 1 ? 'يجب إظهار سلسلة واحدة على الأقل' : undefined} onClick={() => toggle(item.id)} className="inline-flex min-h-11 min-w-0 items-center gap-1.5 rounded-md sm:pointer-fine:min-h-9 border border-slate-200 px-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 aria-pressed:border-blue-400 aria-pressed:bg-blue-50 aria-pressed:text-blue-900">
      <span className="size-2.5 shrink-0 rounded-sm" style={{ backgroundColor: color(item.tone, i) }} aria-hidden="true" /><span className="[overflow-wrap:anywhere]">{item.label}</span>
    </button>)}
  </div>;
}

function PlotChart({ title, points, series, unit, className = '', description, kind, area, stacked }: PlotProps & { kind: 'trend' | 'comparison'; area?: boolean; stacked?: boolean }) {
  const heading = useId();
  const [hidden, setHidden] = useState<string[]>([]);
  const [selected, setSelected] = useState<string>();
  const activeSeries = series.map((_, i) => i).filter(i => !hidden.includes(series[i].id));
  const shown = activeSeries.length ? activeSeries : series.map((_, i) => i);
  const useStack = !!stacked && kind === 'comparison' && points.every(p => shown.every(i => !finite(p.values[i]) || p.values[i]! >= 0));
  const domain = chartDomain(points, shown, useStack);
  const active = Math.max(0, points.findIndex(p => p.id === selected));
  const activeIndex = selected && points.some(p => p.id === selected) ? active : Math.max(0, points.length - 1);
  const point = points[activeIndex];
  const x = (i: number) => kind === 'comparison' ? W - PAD - (i + 0.5) * (W - 2 * PAD) / Math.max(1, points.length) : points.length === 1 ? W / 2 : W - PAD - i * (W - 2 * PAD) / (points.length - 1);
  const y = (value: number) => H - PAD - (value - domain.min) / (domain.max - domain.min) * (H - 2 * PAD);
  const ticks = [domain.max, domain.min + (domain.max - domain.min) / 2, domain.min];
  const toggle = (id: string) => setHidden(prev => prev.includes(id) ? prev.filter(existing => existing !== id) : shown.length <= 1 ? prev : [...prev, id]);
  const middle = Math.floor((points.length - 1) / 2);
  const labelIndices = [...new Set([0, ...(points.length > 3 ? [middle] : []), points.length - 1])];
  return <figure aria-labelledby={heading} className={`${panel} space-y-3 ${className}`} data-analytic-chart={kind}>
    <figcaption id={heading} className="scroll-mt-3"><span className="font-bold text-sm text-slate-900">{title}</span>{unit && <span className="ms-2 text-xs text-slate-600">{unit}</span>}{description && <p className="mt-1 text-xs leading-relaxed text-slate-600">{description}</p>}</figcaption>
    {series.length > 0 && points.length > 0 && <Legend series={series} shown={shown} toggle={toggle} />}
    {domain.hasData && point ? <>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-2" dir="rtl">
        <div className="min-w-0">
          <svg aria-hidden="true" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block h-36 w-full overflow-visible" style={{ direction: 'ltr' }}>
            {ticks.map((tick, index) => <line key={index} x1={PAD} x2={W-PAD} y1={y(tick)} y2={y(tick)} stroke="var(--color-slate-200)" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />)}
            <line x1={PAD} x2={W-PAD} y1={y(0)} y2={y(0)} stroke="var(--color-slate-400)" vectorEffect="non-scaling-stroke" />
            {kind === 'trend' ? shown.map(i => <g key={series[i].id}>
              {segments(points, i, x, y).map((segment, j) => <g key={j}>
                {area && segment.length > 1 && <path d={`${pathFor(segment)} L ${segment.at(-1)!.x} ${y(0)} L ${segment[0].x} ${y(0)} Z`} fill={color(series[i].tone, i)} opacity="0.09" />}
                <path d={pathFor(segment)} fill="none" stroke={color(series[i].tone, i)} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" />
                {segment.map((coord, k) => <circle key={k} cx={coord.x} cy={coord.y} r="2.4" fill={color(series[i].tone, i)} />)}
              </g>)}
            </g>) : points.map((p, j) => {
              const groupWidth = Math.min(45, ((W - PAD * 2) / points.length) * 0.78);
              const width = useStack ? groupWidth : groupWidth / shown.length;
              let heightSum = 0;
              return <g key={p.id}>{shown.map((i, order) => {
                const value = p.values[i];
                if (!finite(value) || value === 0) return null;
                const base = useStack ? heightSum : 0;
                if (useStack) heightSum += value;
                return <rect key={series[i].id} x={x(j) - groupWidth / 2 + (useStack ? 0 : order * width) + 0.5} y={Math.min(y(base), y(base + value))} width={Math.max(0.5, width - (useStack ? 1 : 1.5))} height={Math.abs(y(base + value) - y(base))} rx="1" fill={color(series[i].tone, i)} opacity={activeIndex === j ? 1 : 0.82} />;
              })}</g>;
            })}
            <line x1={x(activeIndex)} x2={x(activeIndex)} y1={PAD} y2={H-PAD} stroke="var(--color-slate-500)" strokeDasharray="2 3" vectorEffect="non-scaling-stroke" pointerEvents="none" />
            {points.map((p, i) => { const width = (W - PAD * 2) / Math.max(1, points.length - (kind === 'trend' ? 1 : 0)); return <rect key={p.id} x={Math.max(0, x(i)-width/2)} y={0} width={Math.min(W, x(i)+width/2)-Math.max(0,x(i)-width/2)} height={H} fill="transparent" onPointerEnter={() => setSelected(p.id)} onClick={() => setSelected(p.id)} />; })}
          </svg>
          <div className="flex min-w-0 justify-between gap-1 py-1 text-[0.6875rem] text-slate-600" aria-hidden="true">{labelIndices.map(i => <span key={points[i].id} className="min-w-0 max-w-1/3 truncate" title={points[i].label}>{points[i].label}</span>)}</div>
        </div>
        <div aria-hidden="true" className="flex h-36 flex-col justify-between py-0.5 text-end text-[0.6875rem] tabular-nums text-slate-600">{ticks.map((v,i) => <span key={i}>{number.format(v)}</span>)}</div>
      </div>
      <div className="space-y-2 rounded-lg bg-slate-50 p-2">
        <label className="grid gap-1 text-xs font-semibold sm:flex sm:items-center">تفاصيل {kind === 'trend' ? 'النقطة' : 'المجموعة'}<select aria-label={kind === 'trend' ? 'اختيار نقطة الاتجاه' : 'اختيار مجموعة المقارنة'} className="min-h-11 min-w-0 max-w-full rounded-lg border border-slate-200 bg-white px-2 text-sm font-normal" value={point.id} onChange={event => setSelected(event.target.value)}>{points.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
        <dl className="grid min-w-0 gap-1.5 sm:grid-cols-2" aria-label="قيم النقطة المحددة">{shown.map(i => <div key={series[i].id} className="flex min-w-0 flex-wrap items-center justify-between gap-1 text-xs"><dt className="flex min-w-0 items-center gap-1.5"><span aria-hidden="true" className="size-2 shrink-0 rounded-sm" style={{ backgroundColor: color(series[i].tone, i) }} />{series[i].label}</dt><dd className="font-bold tabular-nums">{formatted(point.values[i])}</dd></div>)}</dl>
      </div>
    </> : <p role="status" className="rounded-lg bg-slate-50 px-3 py-6 text-center text-sm text-slate-600">لا توجد بيانات قابلة للرسم ضمن النطاق المعروض.</p>}
    {points.length > 0 && series.length > 0 && <details className="border-t border-slate-200 pt-1.5">
      <summary className="min-h-11 cursor-pointer py-2 text-xs font-semibold text-blue-800">عرض قيم الرسم في جدول</summary>
      {series.length > 3 && <p className="px-1 pb-2 text-xs text-slate-600">إذا لم تظهر كل الأعمدة، مرّر الجدول أفقياً باللمس أو بأسهم لوحة المفاتيح بعد تحديده.</p>}
      <div className="max-w-full min-w-0 overflow-x-auto" {...(series.length > 3 ? { role:'region', 'aria-label':'جدول القيم القابل للتمرير أفقياً', tabIndex:0 } : {})}>
        <table className={'w-full text-xs ' + (series.length <= 3 ? 'table-fixed min-w-0' : 'min-w-max')}><thead><tr className="border-b border-slate-200 text-slate-700"><th scope="col" className="px-1 py-2 text-start [overflow-wrap:anywhere] sm:px-2">الفترة / المجموعة</th>{series.map(s => <th key={s.id} scope="col" className="px-1 py-2 text-end [overflow-wrap:anywhere] sm:px-2">{s.label}</th>)}</tr></thead><tbody>{points.map(p => <tr key={p.id} className="border-b border-slate-100"><th scope="row" className="px-1 py-2 text-start font-normal [overflow-wrap:anywhere] sm:px-2">{p.label}</th>{series.map((s,i) => <td key={s.id} className="px-1 py-2 text-end tabular-nums [overflow-wrap:anywhere] sm:px-2">{formatted(p.values[i])}</td>)}</tr>)}</tbody></table>
      </div>
    </details>}
  </figure>;
}

export function TrendChart(props: PlotProps & { area?: boolean }) { return <PlotChart {...props} kind="trend" />; }
export function ComparisonChart(props: PlotProps & { stacked?: boolean }) { return <PlotChart {...props} kind="comparison" />; }

/** Donuts are only for nonnegative, mutually exclusive parts of one total. */
export function DistributionChart({ title, rows, unit, className = '', description }: { title: string; rows: readonly DistributionRow[]; unit?: string; className?: string; description?: string }) {
  const heading = useId();
  const [selected, setSelected] = useState<string>();
  const valid = rows.filter(row => finite(row.value) && row.value >= 0);
  const total = valid.reduce((sum, row) => sum + row.value, 0);
  const active = valid.find(row => row.id === selected);
  let offset = 0;
  return <figure aria-labelledby={heading} className={`${panel} space-y-3 ${className}`} data-analytic-chart="distribution">
    <figcaption id={heading} className="scroll-mt-3"><span className="font-bold text-sm text-slate-900">{title}</span>{unit && <span className="ms-2 text-xs text-slate-600">{unit}</span>}{description && <p className="mt-1 text-xs text-slate-600">{description}</p>}</figcaption>
    {total > 0 && valid.length === rows.length ? <div className="grid min-w-0 items-center gap-3 sm:grid-cols-[minmax(7rem,0.8fr)_minmax(0,1.2fr)]">
      <div className="relative mx-auto aspect-square w-full max-w-40"><svg aria-hidden="true" viewBox="0 0 120 120" className="w-full h-full"><circle cx="60" cy="60" r="46" strokeWidth="14" stroke="var(--color-slate-100)" fill="none" />{valid.map((row,i) => { const share = row.value / total * 100; const start = offset; offset += share; return row.value > 0 ? <circle key={row.id} cx="60" cy="60" r="46" fill="none" stroke={color(row.tone,i)} opacity={active && active.id !== row.id ? 0.28 : 1} strokeWidth="14" pathLength="100" strokeDasharray={`${share} ${100-share}`} strokeDashoffset={-start} transform="rotate(-90 60 60)" onPointerEnter={() => setSelected(row.id)} onClick={() => setSelected(row.id)} /> : null; })}</svg><div className="pointer-events-none absolute inset-[25%] flex flex-col items-center justify-center text-center"><strong className="text-xl font-bold tabular-nums text-slate-900">{number.format(active?.value ?? total)}</strong><span className="text-[0.6875rem] text-slate-600 [overflow-wrap:anywhere]">{active ? active.label : 'الإجمالي'}</span></div></div>
      <ul className="min-w-0 space-y-1" aria-label="أجزاء الإجمالي">{valid.map((row,i) => <li key={row.id}><button type="button" aria-pressed={active?.id === row.id} className="flex min-h-11 w-full min-w-0 flex-wrap items-center justify-between gap-1 rounded-md px-2 py-1.5 text-start text-xs hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 aria-pressed:bg-blue-50 aria-pressed:text-blue-900" onClick={() => setSelected(active?.id === row.id ? undefined : row.id)}><span className="flex min-w-0 items-center gap-1.5 font-semibold [overflow-wrap:anywhere]"><span className="size-2.5 shrink-0 rounded-sm" aria-hidden="true" style={{backgroundColor:color(row.tone,i)}}/>{row.label}</span><span className="tabular-nums text-end">{number.format(row.value)} <span className="text-slate-600">({number.format(row.value/total*100)}٪)</span></span></button></li>)}</ul>
    </div> : <p role="status" className="rounded-lg bg-slate-50 px-3 py-6 text-center text-sm text-slate-600">{valid.length !== rows.length ? 'البيانات لا تكوّن أجزاءً صالحة لإجمالي واحد.' : 'لا عناصر في هذا النطاق.'}</p>}
  </figure>;
}

/** No random/placeholder history: omit a sparkline if fewer than two real observations. */
export function MetricSparkline({ values, label, tone = 'blue' }: { values: readonly (number | null)[]; label: string; tone?: ChartTone }) {
  if (!values.some((value,index) => index > 0 && finite(value) && finite(values[index-1]))) return null;
  const points = values.map((value,i) => ({ id:String(i), label:String(i), values:[value] }));
  const domain = chartDomain(points,[0]);
  const x=(i:number)=> W-PAD - i*(W-2*PAD)/Math.max(1, values.length-1);
  const y=(v:number)=> H-PAD-(v-domain.min)/(domain.max-domain.min)*(H-2*PAD);
  return <span className="block min-w-0" role="img" aria-label={label + ': ' + values.map(formatted).join('، ')}><svg aria-hidden="true" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-7 w-full">{segments(points,0,x,y).map((segment,i)=><path key={i} d={pathFor(segment)} stroke={color(tone)} strokeWidth="1.5" vectorEffect="non-scaling-stroke" fill="none" strokeLinecap="round" />)}</svg></span>;
}

import { useRef, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { downloadCsv } from '../../services/csvExport';
import { previewWorkspacePage } from '../../services/documents/printPreview';
import type { WorkLogReportTemplate, workLogReport } from '../../shared/workLogReport';

type Report = ReturnType<typeof workLogReport>;
type Props = {
  report: Report;
  departments: { departmentId: string; name: string }[];
  templates: WorkLogReportTemplate[];
  employees: { employeeId: string; name: string }[];
  stations: { id: string; name: string }[];
  applied: string;
};
type ChartRow = { label: string; value: number };
const count = new Intl.NumberFormat('ar', { maximumFractionDigits: 2 });
const action = 'inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-3 font-semibold text-blue-800 hover:bg-blue-50';

export function WorkLogReportResults({ report, departments, templates, employees, stations, applied }: Props) {
  const [selection, setSelection] = useState('days');
  const [numericMetric, setNumericMetric] = useState<'sum' | 'average'>('sum');
  const printable = useRef<HTMLElement>(null);
  const query = new URLSearchParams(applied);
  const nameOfDepartment = (id: string) => departments.find(department => department.departmentId === id)?.name;
  const nameOfTemplate = (departmentId: string, id: string) => templates.find(template => template.departmentId === departmentId && template.id === id)?.title;
  const selectedTemplate = templates.find(template => template.departmentId === query.get('departmentId') && template.id === query.get('templateId'));
  const scopes = [
    ['القسم', nameOfDepartment(query.get('departmentId') ?? '')],
    ['النموذج', nameOfTemplate(query.get('departmentId') ?? '', query.get('templateId') ?? '')],
    ['الحقل', selectedTemplate?.fields.find(field => field.id === query.get('fieldId'))?.label],
    ['المحطة', stations.find(station => station.id === query.get('stationId'))?.name],
    ['الموظف', employees.find(employee => employee.employeeId === query.get('employeeId'))?.name],
    ['من تاريخ', query.get('from')], ['إلى تاريخ', query.get('to')],
    ['من وقت', query.get('timeFrom')], ['إلى وقت', query.get('timeTo')], ['البحث', query.get('q')],
  ].filter(([, value]) => Boolean(value));
  const fields = report.customFields.map(field => {
    const base = [nameOfDepartment(field.departmentId), nameOfTemplate(field.departmentId, field.templateId), field.label].filter(Boolean).join(' · ');
    return { field, base };
  });
  const options = fields.map(({ field, base }, index) => ({
    id: JSON.stringify([base, field.fieldId, field.kind, index]), label: base, field,
  }));
  const selected = options.find(option => option.id === selection);
  const byTime = selection === 'weeks' ? report.weeks : selection === 'months' ? report.months : report.days;
  const temporalLabel = selection === 'weeks' ? 'حسب الأسبوع' : selection === 'months' ? 'حسب الشهر' : 'حسب اليوم';
  const field = selected?.field;
  const numeric = field?.numeric;
  const metricLabel = numericMetric === 'sum' ? 'المجموع' : 'المتوسط';
  const chartLabel = selected ? selected.label + (numeric ? ' · ' + metricLabel + ' اليومي' : '') : temporalLabel;
  const rows: ChartRow[] = field
    ? numeric
      ? field.numericDays.map(day => ({ label: day.date, value: day[numericMetric] }))
      : field.breakdown.length
        ? [...field.breakdown].sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'ar'))
          .map(item => ({ label: item.value, value: item.count }))
        : [{ label: 'الإجابات المسجّلة', value: field.filled }]
    : [...byTime].filter(item => item.counted > 0).sort((a, b) => a.id.localeCompare(b.id))
      .map(item => ({ label: item.id, value: item.counted }));
  const metrics: [string, number][] = [
    ['الإنجازات المحتسبة', report.totals.counted],
    ['قيد الاعتماد', report.totals.pending],
    ['المعادة للتعديل', report.totals.returned],
  ];
  const exportResults = () => downloadCsv('مدار-تقرير-سجل-العمل', [
    ['تقرير سجل العمل'], ...scopes, [], ...metrics, [],
    ['التحليل', chartLabel], ['البند', numeric ? 'القيمة' : 'العدد'],
    ...rows.map(row => [row.label, row.value]),
    ...(numeric ? [['الإجابات الرقمية', numeric.count], ['المجموع', numeric.sum], ['المتوسط', numeric.average]] : []),
  ]);

  return <div className="grid min-w-0 gap-3 border-t border-slate-200 pt-4">
    <div className="no-print flex flex-wrap items-end justify-between gap-3">
      <label className="grid min-w-0 grow gap-1 font-semibold sm:max-w-md">عرض الرسم البياني حسب
        <select className="min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3" value={selected ? selection : ['weeks', 'months'].includes(selection) ? selection : 'days'}
          onChange={event => setSelection(event.target.value)}>
          <optgroup label="الوقت">
            <option value="days">حسب اليوم</option><option value="weeks">حسب الأسبوع</option><option value="months">حسب الشهر</option>
          </optgroup>
          {!!options.length && <optgroup label="حقول نماذج الأقسام">
            {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
          </optgroup>}
        </select>
      </label>
      {numeric && <label className="grid gap-1 font-semibold">الحساب الرقمي
        <select className="min-h-11 rounded-lg border border-slate-300 bg-white px-3" value={numericMetric}
          onChange={event => setNumericMetric(event.target.value === 'average' ? 'average' : 'sum')}>
          <option value="sum">المجموع</option><option value="average">المتوسط</option>
        </select>
      </label>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={action} onClick={exportResults}><Download size={16} aria-hidden="true" />تصدير CSV</button>
        <button type="button" className={action} onClick={() => previewWorkspacePage('تقرير سجل العمل', printable.current)}>
          <Printer size={16} aria-hidden="true" />معاينة الطباعة
        </button>
      </div>
    </div>
    <section ref={printable} dir="rtl" aria-label="نتائج تقرير سجل العمل" className="grid min-w-0 gap-3 bg-white py-2">
      <h3 className="text-base font-bold">نتائج تقرير سجل العمل</h3>
      {scopes.length > 0 && <p className="break-words text-xs text-slate-700">{scopes.map(([label, value]) => label + ' ' + value).join(' · ')}</p>}
      <dl className="grid grid-cols-2 gap-3 border-y border-slate-200 bg-slate-50 px-3 py-3 sm:grid-cols-3">
        {metrics.map(([title, value]) => <div key={title}><dt className="text-xs">{title}</dt>
          <dd className="text-lg font-bold tabular-nums">{count.format(value)}</dd></div>)}
      </dl>
      <h4 className="break-words font-bold">{chartLabel}</h4>
      {field && <p className="text-xs text-slate-700">الإجابات المسجّلة {count.format(field.filled)}
        {numeric && ' · المجموع ' + count.format(numeric.sum) + ' · المتوسط ' + count.format(numeric.average)}</p>}
      {rows.length ? <ReportBars rows={rows} /> : <p className="text-sm text-slate-600">لا توجد إنجازات محتسبة ضمن عوامل التصفية.</p>}
    </section>
  </div>;
}

function ReportBars({ rows }: { rows: ChartRow[] }) {
  const limit = rows.reduce((max, row) => Math.max(max, Math.abs(row.value)), 1);
  return <dl className="divide-y divide-slate-200 rounded-lg border border-slate-200 px-3">
    {rows.map(({ label, value }) => <div key={label} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2">
      <dt className="break-words text-xs font-semibold"><bdi>{label}</bdi></dt>
      <dd className="font-mono text-xs tabular-nums">{count.format(value)}</dd>
      <div aria-hidden="true" className="col-span-2 h-2 rounded-sm bg-slate-100">
        <span className={'block h-full rounded-sm ' + (value < 0 ? 'bg-slate-600' : 'bg-blue-600')}
          style={{ width: (100 * Math.abs(value) / limit) + '%' }} />
      </div>
    </div>)}
  </dl>;
}

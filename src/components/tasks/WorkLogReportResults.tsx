import { useRef, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { downloadCsv } from '../../services/csvExport';
import { previewWorkspacePage } from '../../services/documents/printPreview';
import { ReportBarChart, type ReportChartRow } from '../reports/ReportBarChart';
import { DistributionChart } from '../reports/AnalyticCharts';
import { useUiStyle } from '../../hooks/useUiStyle';
import type { WorkLogReportTemplate, workLogReport } from '../../shared/workLogReport';
import { workLogStatusChartRows } from '../../shared/workLogStatusChart';
import { WorkLogExcelExport } from './WorkLogExcelExport';

type Report = ReturnType<typeof workLogReport>;
type Props = {
  report: Report;
  departments: { departmentId: string; name: string }[];
  templates: WorkLogReportTemplate[];
  employees: { employeeId: string; name: string }[];
  stations: { id: string; name: string }[];
  applied: string;
  canExport: boolean;
};
const grouping = [
  { id: 'departments', label: 'حسب القسم' }, { id: 'employees', label: 'حسب الموظف' },
  { id: 'stations', label: 'حسب المحطة' },
] as const;
const trend = { days: 'حسب اليوم', weeks: 'حسب الأسبوع', months: 'حسب الشهر' };
const count = new Intl.NumberFormat('ar', { maximumFractionDigits: 2 });
const action = 'inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-3 font-semibold text-blue-800 hover:bg-blue-50';

export function WorkLogReportResults({ report, departments, templates, employees, stations, applied, canExport }: Props) {
  const { style: uiStyle } = useUiStyle();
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
  const fields = report.customFields.map(field => ({
    field, label: [nameOfDepartment(field.departmentId), nameOfTemplate(field.departmentId, field.templateId), field.label].filter(Boolean).join(' · '),
  }));
  const duplicateLabels = new Map<string, string[]>();
  for (const { label, field } of fields) duplicateLabels.set(label, [...(duplicateLabels.get(label) ?? []), field.groupId]);
  const options = fields.map(({ field, label }) => {
    const matches = duplicateLabels.get(label)!.sort();
    return { id: field.groupId, label: matches.length > 1 ? label + ' · تعريف ' + (matches.indexOf(field.groupId) + 1) : label, field };
  });
  const selected = options.find(option => option.id === selection);
  const dimension = grouping.find(group => group.id === selection);
  const period = selection === 'weeks' || selection === 'months' ? selection : 'days';
  const field = selected?.field;
  const numeric = field?.numeric;
  const metricLabel = numericMetric === 'sum' ? 'المجموع' : 'المتوسط';
  const chartLabel = selected ? selected.label + (numeric ? ' · ' + metricLabel + ' اليومي' : '') : dimension?.label ?? trend[period];
  const groupName = (id: string) => {
    if (dimension?.id === 'departments') return nameOfDepartment(id) ?? id;
    if (dimension?.id === 'employees') return employees.find(employee => employee.employeeId === id)?.name ?? id;
    return stations.find(station => station.id === id)?.name ?? (id || 'دون محطة');
  };
  const rows: ReportChartRow[] = field
    ? numeric
      ? field.numericDays.map(day => ({ id: day.date, label: day.date, value: day[numericMetric] }))
      : field.breakdown.length
        ? [...field.breakdown].sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'ar'))
          .map(item => ({ id: item.value, label: item.value, value: item.count }))
        : [{ id: 'filled', label: 'الإجابات المسجّلة', value: field.filled }]
    : dimension
      ? report[dimension.id].filter(item => item.counted > 0).sort((a, b) => b.counted - a.counted)
        .map(item => ({ id: item.id, label: groupName(item.id), value: item.counted }))
      : [...report[period]].filter(item => item.counted > 0).sort((a, b) => a.id.localeCompare(b.id))
        .map(item => ({ id: item.id, label: item.id, value: item.counted }));
  const metrics: [string, number][] = [
    ['المواد المرتبطة الفريدة', report.uniqueMaterials ?? 0],
    ['الحركات', report.movements?.length ?? 0],
    ['الإنجازات المحتسبة', report.totals.counted],
    ['قيد الاعتماد', report.totals.pending],
    ['المعادة للتعديل', report.totals.returned],
  ];
  const details = (report.movements ?? []).map(row => [row.material ?? 'بدون رابط', row.workDate,
    employees.find(employee => employee.employeeId === row.employeeId)?.name ?? 'موظف',
    nameOfTemplate(row.departmentId, row.templateId) ?? 'إنجاز',
    ({ recorded: 'مسجل', approved: 'معتمد', pending: 'بانتظار الاعتماد', returned: 'مُعاد' })[row.status]]);
  const columns = ['رقم المادة في التقرير', 'التاريخ', 'الموظف', 'النموذج', 'الحالة'];
  const exportResults = () => downloadCsv('مدار-تقرير-سجل-العمل', [
    ['تقرير سجل العمل'], ...scopes, [], ...metrics, [],
    ['التحليل', chartLabel], ['البند', numeric ? 'القيمة' : 'العدد'],
    ...rows.map(row => [row.label, row.value]),
    ...(numeric ? [['الإجابات الرقمية', numeric.count], ['المجموع', numeric.sum], ['المتوسط', numeric.average]] : []),
    [], columns, ...details,
  ]);

  return <div className="grid min-w-0 gap-3 border-t border-slate-200 pt-4">
    <div className="no-print flex flex-wrap items-end justify-between gap-3">
      <label className="grid min-w-0 grow gap-1 font-semibold sm:max-w-md">عرض الرسم البياني حسب
        <select className="min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3" value={selected || dimension ? selection : period}
          onChange={event => setSelection(event.target.value)}>
          <optgroup label="الوقت">
            <option value="days">حسب اليوم</option><option value="weeks">حسب الأسبوع</option><option value="months">حسب الشهر</option>
          </optgroup>
          <optgroup label="مقارنة الإنجازات المحتسبة">
            {grouping.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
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
      {canExport && <div className="flex flex-wrap gap-2">
        <WorkLogExcelExport key={applied} applied={applied} fields={report.excelFields ?? []} nameOfDepartment={nameOfDepartment} />
        <button type="button" className={action} onClick={exportResults}><Download size={16} aria-hidden="true" />تصدير CSV</button>
        <button type="button" className={action} onClick={() => previewWorkspacePage('تقرير سجل العمل', printable.current)}>
          <Printer size={16} aria-hidden="true" />معاينة الطباعة
        </button>
        <p className="basis-full text-xs leading-5 text-slate-600">يشمل Excel تفاصيل الإنجازات والحقول المخصصة، ويعرض CSV ملخص التحليل الحالي وتفاصيل المواد والحركات.</p>
      </div>}
    </div>
    <section ref={printable} dir="rtl" aria-label="نتائج تقرير سجل العمل" className="grid min-w-0 gap-3 bg-white py-2">
      <h3 className="text-base font-bold">نتائج تقرير سجل العمل</h3>
      {details.length > 0 && <details>
        <summary className="cursor-pointer font-semibold">تفاصيل المواد والحركات</summary>
        <p>تتشارك حركات المصدر نفسه في المحطة رقمًا واحدًا. الحركات دون رابط لا تدخل في عدد المواد.</p>
        <div className="max-h-72 overflow-auto"><table className="w-full text-right text-sm">
          <thead><tr>{columns.map(title => <th key={title}>{title}</th>)}</tr></thead>
          <tbody>{details.map((cells, i) => <tr key={i}>{cells.map((cell, j) => <td key={columns[j]}>{cell}</td>)}</tr>)}</tbody>
        </table></div>
      </details>}
      {scopes.length > 0 && <p className="break-words text-xs text-slate-700">{scopes.map(([label, value]) => label + ' ' + value).join(' · ')}</p>}
      <dl className="grid grid-cols-2 gap-3 border-y border-slate-200 bg-slate-50 px-3 py-3 sm:grid-cols-3">
        {metrics.map(([title, value]) => <div key={title}><dt className="text-xs">{title}</dt>
          <dd className="text-lg font-bold tabular-nums">{count.format(value)}</dd></div>)}
      </dl>

      {field && <p className="text-xs text-slate-700">الإجابات المسجّلة {count.format(field.filled)}
        {numeric && ' · المجموع ' + count.format(numeric.sum) + ' · المتوسط ' + count.format(numeric.average)}</p>}
      <div className="grid min-w-0 items-start gap-3 lg:grid-cols-2">
        <div className="min-w-0 space-y-2">
          {uiStyle === 'midone' && <div className="no-print"><DistributionChart title="سجلات العمل حسب الحالة" unit="عدد السجلات" rows={workLogStatusChartRows(report.totals)} /></div>}
          <div className={uiStyle === 'midone' ? 'hidden print:block' : undefined}><ReportBarChart title="سجلات العمل حسب الحالة" unit="عدد السجلات" rows={workLogStatusChartRows(report.totals)} /></div>
          {report.totals.total > 0 && <p className="px-1 text-xs leading-6 text-slate-700">
            السجلات المطابقة: <strong className="tabular-nums">{count.format(report.totals.total)}</strong>.
            {' '}قد يتكرر التسليم في أكثر من سجل. إذا ثبت أنها للتسليم نفسه، يظهر مرة واحدة في «الإنجازات المحتسبة».
          </p>}
        </div>
        <ReportBarChart title={chartLabel} rows={rows} />
      </div>
    </section>
  </div>;
}

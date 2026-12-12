import { excelFieldKey, WORK_LOG_EXCEL_COLUMNS, type WorkLogExcelField, type WorkLogExcelColumn } from '../shared/workLogExcel';
import { workLogEntryTitle } from '../shared/workLogEntryTitle';
import { workLogFieldVisible } from '../shared/workLogBatch';
import { WORK_LOG_NO_REFERENCE, WORK_LOG_NO_REFERENCE_LABEL, type WorkLogField } from '../shared/workLogTemplates';
import { workLogReportTotals, type WorkLogReportEntry, type WorkLogReviewStatus } from '../shared/workLogReport';
import { workLogWorkbook } from './workLogWorkbook';

type Entry = WorkLogReportEntry & { title?: string; employeeName?: string };
type Scope = Partial<Record<'from' | 'to' | 'timeFrom' | 'timeTo' | 'q' | 'departmentName' | 'stationName' | 'employeeName' | 'templateName', string>>;
type Names = Record<'stations' | 'departments' | 'employees', ReadonlyMap<string, string>>;

const MAX_EXCEL_TEXT = 8_000_000;
const statusNames: Record<WorkLogReviewStatus, string> = {
  recorded: 'مسجّل', pending: 'بانتظار الاعتماد', approved: 'معتمد', returned: 'معاد للتعديل',
};
const sourceNames = {
  task: 'مهمة', productionCard: 'تكليف', cgBulletin: 'إعداد موجز', cgDaily: 'متابعة الجرافيك',
  news: 'خبر', bulletin: 'نشرة', episode: 'حلقة', media: 'وسائط', departmentRequest: 'طلب قسم',
} as const;
const widths: Record<WorkLogExcelColumn, number> = {
  date: 16, employee: 24, department: 24, station: 20, title: 46, template: 26, source: 25, status: 22,
};

function fieldValue(entry: Entry, field: WorkLogField) {
  const { id } = field;
  if (!workLogFieldVisible(field, entry.values ?? {})) return undefined;
  const value = entry.values?.[id];
  if (field.kind === 'reference' && value === WORK_LOG_NO_REFERENCE) return WORK_LOG_NO_REFERENCE_LABEL;
  if (field.kind === 'attachment' || field.kind === 'reference') return entry.referenceLabels?.[id];
  if (field.kind === 'referenceList') return Object.values(entry.referenceListLabels?.[id] ?? {}).join('، ');
  if (typeof value === 'boolean') return value ? 'نعم' : 'لا';
  return Array.isArray(value) ? value.join('، ') : value;
}

export async function makeWorkLogExport(entries: Entry[], columns: WorkLogExcelColumn[], fields: WorkLogExcelField[], scope: Scope, names: Names, authorizedContext: readonly WorkLogReportEntry[] = entries) {
  const summary: (string | number)[][] = [
    ['مدار | تقرير سجل العمل', 'الملخص'],
    ['الفترة من', scope.from ?? 'دون حد'], ['الفترة إلى', scope.to ?? 'دون حد'],
    ['المحطة', scope.stationName ?? 'كل المحطات المتاحة'], ['القسم', scope.departmentName ?? 'كل الأقسام المتاحة'],
    ['الموظف', scope.employeeName ?? 'كل الموظفين المتاحين'], ['النموذج', scope.templateName ?? 'كل النماذج المتاحة'],
  ];
  if (scope.timeFrom || scope.timeTo) summary.push(['نطاق الوقت', [scope.timeFrom, scope.timeTo].filter(Boolean).join(' – ')]);
  if (scope.q) summary.push(['البحث', scope.q]);
  summary.push([], ['إجمالي السجلات المطابقة', entries.length]);
  const totals = workLogReportTotals(entries, authorizedContext);
  if (columns.length + fields.length > 16_384) return null;
  const indexes = new Map(fields.map((field, index) => [field.key, columns.length + index]));
  const headers: string[] = columns.map(column => WORK_LOG_EXCEL_COLUMNS[column]);
  const labels = new Map<string, number>();
  for (const { label } of fields) labels.set(label, (labels.get(label) ?? 0) + 1);
  const used = new Set(headers);
  for (const field of fields) {
    const label = labels.get(field.label) === 1 && !used.has(field.label) ? field.label
      : [field.label, field.templateTitle, names.departments.get(field.departmentId)].filter(Boolean).join(' · ');
    let unique = label;
    for (let n = 2; used.has(unique); n++) unique = label + ' (' + n + ')';
    used.add(unique);
    headers.push(unique);
  }
  const detail: (string | number | undefined)[][] = [headers];
  let characters = 0;
  for (const entry of [...entries].sort((a, b) => b.workDate.localeCompare(a.workDate))) {
    const source = entry.source && sourceNames[entry.source.kind];
    const base: Record<WorkLogExcelColumn, string | undefined> = {
      date: entry.workDate, employee: entry.employeeName || names.employees.get(entry.employeeId),
      department: names.departments.get(entry.departmentId), station: names.stations.get(entry.stationId ?? ''),
      title: entry.templateSnapshot ? workLogEntryTitle({ ...entry, templateSnapshot: entry.templateSnapshot }) : entry.title,
      template: entry.templateSnapshot?.title, source: source ?? 'سجل يدوي', status: statusNames[entry.status],
    };
    const row: (string | number | undefined)[] = columns.map(column => base[column]);
    for (const field of entry.templateSnapshot?.fields ?? []) {
      const index = indexes.get(excelFieldKey(entry, field));
      if (index !== undefined) row[index] = fieldValue(entry, field);
    }
    for (const cell of Object.values(row)) if (typeof cell === 'string') characters += cell.length;
    if (characters > MAX_EXCEL_TEXT) return null;
    detail.push(row);
  }
  summary.push(['الإنجازات المحتسبة', totals.counted],
    ['بانتظار الاعتماد', totals.pending], ['معادة للتعديل', totals.returned]);
  return workLogWorkbook([
    { title: 'ملخص التقرير', rows: summary, widths: [33, 46] },
    { title: 'سجل الإنجازات', rows: detail, widths: [...columns.map(column => widths[column]), ...fields.map(() => 32)], filter: true },
  ]);
}

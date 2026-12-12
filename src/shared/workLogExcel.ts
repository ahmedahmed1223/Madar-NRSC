import { workLogFieldVisible } from './workLogBatch';
import type { WorkLogReportEntry } from './workLogReport';
import type { WorkLogField } from './workLogTemplates';

export const WORK_LOG_EXCEL_COLUMNS = {
  date: 'تاريخ الإنجاز', employee: 'الموظف', department: 'القسم', station: 'المحطة',
  title: 'عنوان الإنجاز', template: 'النموذج', source: 'مصدر الإنجاز', status: 'الحالة',
} as const;

export type WorkLogExcelColumn = keyof typeof WORK_LOG_EXCEL_COLUMNS;
export const WORK_LOG_EXCEL_DEFAULT_COLUMNS = Object.keys(WORK_LOG_EXCEL_COLUMNS) as WorkLogExcelColumn[];

export interface WorkLogExcelField {
  key: string;
  id: string;
  label: string;
  departmentId: string;
  templateId: string;
  templateTitle: string;
}

// Field ids are local to a template. Keep historical labels and changed units distinct.
export function excelFieldKey(row: WorkLogReportEntry, field: WorkLogField) {
  return JSON.stringify([row.departmentId, row.templateId, field.id, field.label, field.kind,
    field.referenceKind, field.durationFrom, field.durationTo]);
}

// The detail sheet includes pending and returned rows too, unlike the chart totals.
export function workLogExcelFields(rows: readonly WorkLogReportEntry[]) {
  const fields = new Map<string, WorkLogExcelField>();
  for (const row of rows) {
    if (!row.templateSnapshot) continue;
    for (const field of row.templateSnapshot.fields) {
      if (!workLogFieldVisible(field, row.values ?? {})) continue;
      if (field.managerOnly && !Object.hasOwn(row.values ?? {}, field.id)) continue;
      const key = excelFieldKey(row, field);
      if (!fields.has(key)) fields.set(key, { key, id: field.id, label: field.label,
        departmentId: row.departmentId, templateId: row.templateId, templateTitle: row.templateSnapshot.title });
    }
  }
  return [...fields.values()];
}

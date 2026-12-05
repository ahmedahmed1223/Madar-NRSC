export const WORK_LOG_EXCEL_COLUMNS = {
  date: 'تاريخ الإنجاز', employee: 'الموظف', department: 'القسم', station: 'المحطة',
  title: 'عنوان الإنجاز', template: 'النموذج', source: 'مصدر الإنجاز', status: 'الحالة',
} as const;

export type WorkLogExcelColumn = keyof typeof WORK_LOG_EXCEL_COLUMNS;
export const WORK_LOG_EXCEL_DEFAULT_COLUMNS = Object.keys(WORK_LOG_EXCEL_COLUMNS) as WorkLogExcelColumn[];

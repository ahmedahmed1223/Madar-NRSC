import { useRef, useState } from 'react';
import { FileSpreadsheet, SlidersHorizontal } from 'lucide-react';
import { downloadReportFile } from '../../services/http';
import { notify } from '../../services/notify';
import { WORK_LOG_EXCEL_COLUMNS, WORK_LOG_EXCEL_DEFAULT_COLUMNS, type WorkLogExcelColumn, type WorkLogExcelField } from '../../shared/workLogExcel';
import { Modal } from '../common/Modal';

const button = 'inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-3 font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50';
const primary = 'inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-700 px-3 font-semibold text-white hover:bg-blue-800 disabled:opacity-50';

interface Props {
  applied: string;
  fields: WorkLogExcelField[];
  nameOfDepartment: (id: string) => string | undefined;
}

export function WorkLogExcelExport({ applied, fields, nameOfDepartment }: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const [error, setError] = useState('');
  const [columns, setColumns] = useState<WorkLogExcelColumn[]>(WORK_LOG_EXCEL_DEFAULT_COLUMNS);
  const [selection, setSelection] = useState<string[] | null>(null);
  const selected = new Set(selection ?? fields.map(field => field.key));
  const fieldKeys = fields.filter(field => selected.has(field.key)).map(field => field.key);
  const groups = new Map<string, WorkLogExcelField[]>();
  const labels = new Map<string, WorkLogExcelField[]>();
  for (const field of fields) {
    const key = JSON.stringify([field.departmentId, field.templateId]);
    const group = groups.get(key) ?? [];
    group.push(field);
    groups.set(key, group);
    const labelKey = JSON.stringify([key, field.label]);
    const matches = labels.get(labelKey) ?? [];
    matches.push(field);
    labels.set(labelKey, matches);
  }
  const ordinals = new Map<string, number>();
  for (const matches of labels.values()) {
    if (matches.length > 1) matches.forEach((field, i) => ordinals.set(field.key, i + 1));
  }
  const pending = useRef(false);

  async function exportExcel(custom: boolean) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setDownloaded(false);
    setError('');
    try {
      await downloadReportFile('/api/v1/work-log/report/excel', {
        filters: Object.fromEntries(new URLSearchParams(applied)),
        ...(custom ? { columns, fieldKeys } : {}),
      }, 'مدار-تقرير-سجل-العمل.xlsx');
      setOpen(false);
      setDownloaded(true);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'تعذّر تجهيز تقرير Excel.';
      if (custom) setError(message);
      else notify({ type: 'error', message });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <>
    <button type="button" className={primary} disabled={busy} onClick={() => void exportExcel(false)}>
      <FileSpreadsheet size={17} aria-hidden="true" />{busy && !open ? 'جارٍ تجهيز Excel…' : 'تصدير Excel'}
    </button>
    <button type="button" className={button} disabled={busy} onClick={() => { setError(''); setOpen(true); }}>
      <SlidersHorizontal size={16} aria-hidden="true" />تخصيص ملف Excel
    </button>
    {downloaded && !open && <span role="status" className="self-center text-sm text-slate-600">جُهّز تقرير Excel للتنزيل.</span>}
    <Modal isOpen={open} onClose={() => { if (!pending.current) setOpen(false); }} title="تخصيص ملف Excel">
      <form className="space-y-4" onSubmit={event => { event.preventDefault(); void exportExcel(true); }}>
        <p className="text-sm text-slate-600">اختر أعمدة التقرير. تبقى الفترة والمرشحات كما حددتها.</p>
        <fieldset disabled={busy} className="grid grid-cols-2 gap-x-2 sm:grid-cols-3">
          <legend className="mb-1 font-semibold">أعمدة سجل العمل</legend>
          {WORK_LOG_EXCEL_DEFAULT_COLUMNS.map(column => <label key={column} className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 shrink-0" checked={columns.includes(column)} onChange={event => setColumns(current => event.target.checked
              ? WORK_LOG_EXCEL_DEFAULT_COLUMNS.filter(key => key === column || current.includes(key)) : current.filter(key => key !== column))} />
            {WORK_LOG_EXCEL_COLUMNS[column]}
          </label>)}
        </fieldset>
        {fields.length > 0 && <section className="space-y-3 border-t border-slate-200 pt-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">الحقول المخصصة ({fieldKeys.length} من {fields.length})</h3>
            <button type="button" disabled={busy} className={button} onClick={() => setSelection(fieldKeys.length === fields.length ? [] : null)}>
              {fieldKeys.length === fields.length ? 'إلغاء تحديد الحقول' : 'تحديد كل الحقول'}
            </button>
          </div>
          {[...groups].map(([key, group]) => <fieldset key={key} disabled={busy} className="grid min-w-0 gap-x-2 min-[370px]:grid-cols-2">
            <legend className="mb-1 text-sm font-semibold text-slate-600 [overflow-wrap:anywhere]">
              {[nameOfDepartment(group[0].departmentId), group[0].templateTitle].filter(Boolean).join(' · ')}
            </legend>
            {group.map(field => <label key={field.key} className="flex min-h-11 min-w-0 items-center gap-2 text-sm [overflow-wrap:anywhere]">
              <input type="checkbox" className="size-4 shrink-0" checked={selected.has(field.key)} onChange={event => setSelection(event.target.checked
                ? [...fieldKeys, field.key] : fieldKeys.filter(key => key !== field.key))} />{field.label}
              {ordinals.has(field.key) && <span className="text-xs text-slate-600">({ordinals.get(field.key)})</span>}
            </label>)}
          </fieldset>)}
        </section>}
        {error && <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p>}
        <div className="sticky bottom-0 flex flex-wrap items-center gap-2 border-t border-slate-200 bg-white py-2 text-sm">
          <button className={primary + " justify-center"} disabled={busy || !(columns.length || fieldKeys.length)}>{busy ? 'جارٍ تجهيز Excel…' : 'تنزيل التقرير المخصص'}</button>
          <button type="button" className="min-h-11 px-1 font-semibold text-blue-800 hover:underline" disabled={busy} onClick={() => { setColumns(WORK_LOG_EXCEL_DEFAULT_COLUMNS); setSelection(null); }}>استعادة الافتراضي</button>
        </div>
      </form>
    </Modal>
  </>;
}

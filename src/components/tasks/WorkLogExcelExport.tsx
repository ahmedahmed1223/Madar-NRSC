import { useRef, useState } from 'react';
import { FileSpreadsheet, SlidersHorizontal } from 'lucide-react';
import { downloadReportFile } from '../../services/http';
import { notify } from '../../services/notify';
import { WORK_LOG_EXCEL_COLUMNS, WORK_LOG_EXCEL_DEFAULT_COLUMNS, type WorkLogExcelColumn } from '../../shared/workLogExcel';
import type { WorkLogReportTemplate } from '../../shared/workLogReport';
import { Modal } from '../common/Modal';

const button = 'inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-3 font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50';
const primary = 'inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-700 px-3 font-semibold text-white hover:bg-blue-800 disabled:opacity-50';

export function WorkLogExcelExport({ applied, template }: { applied: string; template?: WorkLogReportTemplate }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [columns, setColumns] = useState<WorkLogExcelColumn[]>(WORK_LOG_EXCEL_DEFAULT_COLUMNS);
  const [fields, setFields] = useState<string[]>([]);
  const pending = useRef(false);

  async function exportExcel(custom: boolean) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await downloadReportFile('/api/v1/work-log/report/excel', {
        filters: Object.fromEntries(new URLSearchParams(applied)),
        ...(custom ? { columns, fields } : {}),
      }, 'مدار-تقرير-سجل-العمل.xlsx');
      setOpen(false);
      notify({ type: 'success', message: 'جُهّز تقرير Excel للتنزيل.' });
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
    <Modal isOpen={open} onClose={() => { if (!pending.current) setOpen(false); }} title="تخصيص ملف Excel">
      <form className="space-y-4" onSubmit={event => { event.preventDefault(); void exportExcel(true); }}>
        <p className="text-sm text-slate-600">يشمل الملف الفترة والمرشحات في التقرير المعروض. اختر الأعمدة التي تريد إضافتها إلى سجل الإنجازات.</p>
        <fieldset disabled={busy} className="grid gap-1 sm:grid-cols-2">
          <legend className="mb-1 font-semibold">أعمدة سجل العمل</legend>
          {WORK_LOG_EXCEL_DEFAULT_COLUMNS.map(column => <label key={column} className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={columns.includes(column)} onChange={event => setColumns(current => event.target.checked
              ? WORK_LOG_EXCEL_DEFAULT_COLUMNS.filter(key => key === column || current.includes(key)) : current.filter(key => key !== column))} />
            {WORK_LOG_EXCEL_COLUMNS[column]}
          </label>)}
        </fieldset>
        {template?.fields.length ? <fieldset disabled={busy} className="grid gap-1 sm:grid-cols-2">
          <legend className="mb-1 font-semibold">حقول نموذج {template.title}</legend>
          {template.fields.map(field => <label key={field.id} className="flex min-h-11 items-center gap-2 text-sm [overflow-wrap:anywhere]">
            <input type="checkbox" checked={fields.includes(field.id)} onChange={event => setFields(current => event.target.checked
              ? [...current, field.id] : current.filter(id => id !== field.id))} />{field.label}
          </label>)}
        </fieldset> : <p className="text-sm text-slate-600">لاختيار حقول مخصصة، اختر القسم والنموذج ثم اضغط «عرض التقرير».</p>}
        {error && <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <button className={primary} disabled={busy || !(columns.length || fields.length)}>{busy ? 'جارٍ تجهيز Excel…' : 'تنزيل التقرير المخصص'}</button>
          <button type="button" className={button} disabled={busy} onClick={() => { setColumns(WORK_LOG_EXCEL_DEFAULT_COLUMNS); setFields([]); }}>استعادة الافتراضي</button>
        </div>
      </form>
    </Modal>
  </>;
}

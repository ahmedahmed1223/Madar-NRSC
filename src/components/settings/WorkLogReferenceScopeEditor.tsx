import { useEffect, useState } from 'react';
import { apiFetch } from '../../services/http';
import { type WorkLogField } from '../../shared/workLogTemplates';
import { Modal } from '../common/Modal';
import { GENERAL_INPUT } from './SettingsNav';

type Directory = {
  departments: { id: string; name: string; stations?: string }[];
  employees: { id: string; name: string; departmentId: string; station?: string }[];
};

export function WorkLogReferenceScopeEditor({ field, fields, configurationId, onChange }: {
  field: WorkLogField;
  fields: readonly WorkLogField[];
  configurationId: string;
  onChange: (patch: Partial<WorkLogField>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [directory, setDirectory] = useState<Directory>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [term, setTerm] = useState('');
  const departmentIds = field.referenceDepartmentIds ?? [];
  const employeeIds = field.referenceEmployeeIds ?? [];
  const employee = field.referenceKind === 'employee';
  const focus = field.referenceKind === 'workFocus';

  useEffect(() => {
    if (!open || directory) return;
    const request = new AbortController();
    void apiFetch<Directory>('/api/v1/work-log/configuration/directory?' + new URLSearchParams({ departmentId: configurationId }),
      { signal: request.signal, cache: 'no-store' })
      .then(value => { if (!request.signal.aborted) setDirectory(value); })
      .catch(() => { if (!request.signal.aborted) setError(true); });
    return () => request.abort();
  }, [open, directory, configurationId, attempt]);

  const scoped = Boolean(field.referenceScope);
  const update = (type: 'referenceDepartmentIds' | 'referenceEmployeeIds', current: string[], id: string, checked: boolean) => {
    const next = checked ? [...current, id] : current.filter(value => value !== id);
    onChange({ [type]: next.length ? next : undefined });
  };
  const search = term.trim().toLocaleLowerCase('ar');
  const departments = directory?.departments.filter(row => departmentIds.includes(row.id) || [row.name, row.stations].join(' ').toLocaleLowerCase('ar').includes(search)) ?? [];
  const byDepartment = new Map(directory?.departments.map(row => [row.id, row.name]));
  const employees = (employee ? directory?.employees ?? [] : []).filter(row => employeeIds.includes(row.id) ||
    ((!departmentIds.length || departmentIds.includes(row.departmentId)) &&
      [row.name, byDepartment.get(row.departmentId), row.station].join(' ').toLocaleLowerCase('ar').includes(search)));

  return <div className="grid min-w-0 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:col-span-2">
    <label className="grid min-w-0 gap-1 text-sm font-semibold">
      نطاق الاختيار
      <select className={GENERAL_INPUT} value={field.referenceScope ?? (focus ? 'sameStation' : '')} onChange={event => {
        const scope = event.target.value as WorkLogField['referenceScope'] | '';
        onChange({ referenceScope: scope || undefined, ...(!scope && {
          referenceDepartmentField: undefined, referenceDepartmentIds: undefined, referenceEmployeeIds: undefined,
        }) });
      }}>
        {!focus && <option value="">قسم الموظف فقط</option>}
        <option value="sameStation">{focus ? 'المحددات المتاحة في محطة الموظف' : 'أقسام وموظفو المحطة نفسها'}</option>
        <option value="visibleStations">الأقسام والمحطات المسموح بها للحساب</option>
      </select>
    </label>
    {scoped && <>
      {employee && <label className="grid min-w-0 gap-1 text-sm font-semibold">
        تصفية الموظفين حسب حقل القسم
        <select className={GENERAL_INPUT} value={field.referenceDepartmentField ?? ''}
          onChange={event => onChange({ referenceDepartmentField: event.target.value || undefined })}>
          <option value="">اختيار القسم من القائمة مباشرة</option>
          {fields.filter(other => other.kind === 'reference' && other.referenceKind === 'department' &&
            (!other.managerOnly || field.managerOnly)).map(other => <option key={other.id} value={other.id}>{other.label}</option>)}
        </select>
      </label>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" aria-haspopup="dialog" className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold hover:bg-slate-100"
          onClick={event => { event.currentTarget.focus(); setOpen(true); setTerm(''); }}>
          {employee ? 'تحديد الأقسام والموظفين المسموح بهم' : 'تحديد الأقسام المسموح بها'}
        </button>
        <p className="text-xs text-slate-600">
          {departmentIds.length ? departmentIds.length + ' أقسام محددة' : 'كل الأقسام ضمن النطاق'}
          {employee && (employeeIds.length ? ' · ' + employeeIds.length + ' موظفًا محددًا' : ' · كل الموظفين ضمن النطاق')}
        </p>
      </div>
    </>}
    <Modal isOpen={open && scoped} onClose={() => setOpen(false)} title="السجلات المسموح بها" subtitle={field.label} maxWidth="lg">
      <div className="grid gap-3">
        <p className="text-sm text-slate-700">اترك القائمة دون تحديد لإتاحة كل النتائج ضمن نطاق الحقل. عند تحديد قسم وموظف معًا يجب أن يطابق الموظف الشرطين.</p>
        {error ? <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm text-rose-800">تعذّر تحميل دليل المحطات.</p>
          <button type="button" className="min-h-11 rounded-lg border border-slate-300 px-3" onClick={() => { setError(false); setAttempt(attempt + 1); }}>إعادة المحاولة</button>
        </div> : !directory ? <p role="status">جارٍ تحميل الدليل…</p> : <>
          <label className="grid gap-1 text-sm font-semibold">البحث في الدليل
            <input className={GENERAL_INPUT} type="search" value={term} onChange={event => setTerm(event.target.value)} maxLength={120} />
          </label>
          <fieldset className="max-h-44 overflow-y-auto rounded-lg border border-slate-200 px-3">
            <legend className="px-1 text-sm font-semibold">الأقسام</legend>
            {departments.map(row => <label key={row.id} className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" checked={departmentIds.includes(row.id)} disabled={departmentIds.length >= 100 && !departmentIds.includes(row.id)}
                onChange={event => update('referenceDepartmentIds', departmentIds, row.id, event.target.checked)} />
              <span>{row.name}{row.stations && <small className="block text-slate-600">{row.stations}</small>}</span>
            </label>)}
            {!departments.length && <p className="py-2 text-sm text-slate-600">لا توجد أقسام مطابقة.</p>}
          </fieldset>
          {employee && <fieldset className="max-h-52 overflow-y-auto rounded-lg border border-slate-200 px-3">
            <legend className="px-1 text-sm font-semibold">الموظفون</legend>
            {employees.map(row => <label key={row.id} className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" checked={employeeIds.includes(row.id)} disabled={employeeIds.length >= 100 && !employeeIds.includes(row.id)}
                onChange={event => update('referenceEmployeeIds', employeeIds, row.id, event.target.checked)} />
              <span>{row.name}<small className="block text-slate-600">{[byDepartment.get(row.departmentId), row.station].filter(Boolean).join(' · ')}</small></span>
            </label>)}
            {!employees.length && <p className="py-2 text-sm text-slate-600">لا يوجد موظفون مطابقون.</p>}
          </fieldset>}
        </>}
        <div className="flex flex-wrap justify-end gap-2">
          {(departmentIds.length > 0 || employeeIds.length > 0) &&
            <button type="button" className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold"
              onClick={() => onChange({ referenceDepartmentIds: undefined, referenceEmployeeIds: undefined })}>مسح التحديد</button>}
          <button type="button" className="min-h-11 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white" onClick={() => setOpen(false)}>العودة إلى النموذج</button>
        </div>
      </div>
    </Modal>
  </div>;
}

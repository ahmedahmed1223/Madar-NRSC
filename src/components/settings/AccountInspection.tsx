import { useEffect, useId, useMemo, useState } from 'react';
import { LocateFixed, RotateCw } from 'lucide-react';
import { apiFetch } from '../../services/http';
import { departmentHead } from '../../shared/departments';
import { SearchableSelect } from '../common/SearchableSelect';
import { placement, type Directory } from './organizationScope';
import type { User } from '../../types';

function WorkLogCheck({ managerId, employeeId }: { managerId: string; employeeId: string }) {
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ managerId, employeeId });
    setStatus(undefined);
    void apiFetch<{ reason: string }>('/api/v1/work-log/scope-check?' + params, { signal: controller.signal, cache: 'no-store' })
      .then(data => {
        if (!controller.signal.aborted) setStatus(data?.reason || 'تعذّر التحقق من النطاق.');
      }).catch(() => {
        if (!controller.signal.aborted) setStatus('تعذّر التحقق. راجع الاتصال وصلاحية عرض الحسابين ثم أعد الفحص.');
      });
    return () => controller.abort();
  }, [managerId, employeeId, attempt]);
  return <div className="flex items-center justify-between gap-2 border-t border-slate-200 pt-2">
    <div className="min-w-0">
      <p role="status"><strong>متابعة إنجاز جديد · </strong>{status ?? 'جارٍ الفحص…'}</p>
      <p className="mt-1 text-xs text-slate-600">تتبع الإنجازات السابقة القسم والمحطة وقت تسجيلها.</p>
    </div>
    <button type="button" aria-label="إعادة فحص متابعة الإنجاز" title="إعادة الفحص" disabled={!status}
      className="inline-grid size-11 shrink-0 place-content-center rounded-lg text-blue-800 hover:bg-blue-50 disabled:opacity-50"
      onClick={() => setAttempt(value => value + 1)}><RotateCw aria-hidden size={16} /></button>
  </div>;
}

export function AccountInspection({ directory, manager, employee, selectManager, selectEmployee, descendants, now,
  changeScope, inTree, canCheck, locate }: {
  directory: Directory; manager?: User; employee?: User; selectManager: (id: string) => void; selectEmployee: (id: string) => void;
  descendants: boolean; now: number; changeScope: (value: boolean) => void; inTree: boolean; canCheck: boolean; locate: () => void;
}) {
  const managerField = useId();
  const employeeField = useId();
  const place = employee && placement(employee, directory);
  const headId = departmentHead(place?.department?.id, directory.departments.filter(d => !d.archived), now);
  const head = headId && directory.users.find(person => person.id === headId);
  const choices = useMemo(() => directory.users.map(person => ({
    value: person.id,
    label: [person.fullName, placement(person, directory).label, person.staffId].filter(Boolean).join(' · '),
    keywords: person.jobTitle,
  })).sort((a, b) => a.label.localeCompare(b.label, 'ar')), [directory.users, directory.departments, directory.stations]);
  const field = 'w-full rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900';
  return <div className="min-w-0 space-y-3 rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-800">
    <div className="grid min-w-0 gap-3 @xl/org-chart:grid-cols-2">
      <div className="min-w-0 space-y-1">
        <label className="font-semibold" htmlFor={managerField}>حساب المسؤول</label>
        <SearchableSelect label="حساب المسؤول" id={managerField} className={field} value={manager?.id ?? ''} onChange={selectManager}
          searchPlaceholder="ابحث عن مسؤول بالاسم أو الموقع" options={[{ value: '', label: 'اختر المسؤول لعرض نطاقه', fixed: true }, ...choices]} />
      </div>
      <div className="min-w-0 space-y-1">
        <label className="font-semibold" htmlFor={employeeField}>الموظف المراد فحصه</label>
        <SearchableSelect label="الموظف المراد فحصه" id={employeeField} className={field} value={employee?.id ?? ''} onChange={selectEmployee}
          searchPlaceholder="ابحث بالاسم أو القسم أو الرقم الوظيفي" options={[{ value: '', label: 'اختر حسابًا لتحديد موقعه', fixed: true }, ...choices]} />
      </div>
    </div>
    {manager && <div className="flex flex-wrap items-center justify-between gap-2">
      <div data-madar-tabs role="group" aria-label="نطاق المسؤول" className="flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1">
        {([false, true] as const).map(value => <button key={String(value)} type="button" aria-pressed={descendants === value}
          onClick={() => changeScope(value)} className="min-h-10 rounded-md px-3 font-semibold aria-pressed:bg-white aria-pressed:text-blue-800 aria-pressed:shadow-sm">
          {value ? 'الهيكل التابع' : 'الإشراف المباشر'}
        </button>)}
      </div>
      <p className="text-xs text-slate-600">{descendants ? 'يشمل الفروع حتى إن كان لها رئيس مستقل.' : 'المواقع والأقسام المسندة مباشرة، دون روابط التعاون.'}</p>
    </div>}
    {employee && <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0 [overflow-wrap:anywhere]" role="status">
        <strong>{employee.fullName}</strong> · {place?.label}
        {head && <p>مسؤول القسم الحالي · {head.id === manager?.id || head.id === employee.id ? head.fullName :
          <button type="button" className="min-h-10 font-semibold text-blue-800 hover:underline"
            onClick={() => selectManager(head.id)}>فحص الإشراف مع {head.fullName}</button>}</p>}
        {manager && <p>{employee.id === manager.id ? 'هذا حساب المسؤول نفسه.' : inTree ? 'ضمن النطاق المعروض.' :
          descendants ? 'خارج الهيكل المعروض.' : 'خارج الإشراف المباشر. يمكنك فحص الهيكل التابع.'}</p>}
      </div>
      <button type="button" onClick={locate} className="inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 font-semibold text-blue-800 hover:bg-blue-50">
        <LocateFixed size={17} aria-hidden />{manager && !inTree ? 'موقعه في الهيكل الكامل' : 'تحديد موقعه'}
      </button>
    </div>}
    {manager && employee && canCheck && <WorkLogCheck key={JSON.stringify([manager.id, employee.id, employee.stationId, employee.departmentId])}
      managerId={manager.id} employeeId={employee.id} />}
  </div>;
}

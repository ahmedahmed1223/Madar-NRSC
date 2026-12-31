import { overrideStateOf, setOverride, type OverrideState } from '../../services/permissionOverrides';

const permissions = new Map([
  ['workLog.view', 'العرض'], ['workLog.approve', 'الاعتماد'], ['workLog.return', 'الإرجاع للتعديل'],
  ['workLog.correct', 'التصحيح'], ['workLog.export', 'التصدير'],
  ['workLog.delete_duplicate', 'حذف الإنجازات المكررة'],
  ['workLog.view_trash', 'عرض سلة إنجازات العمل'],
  ['workLog.restore_trash', 'استعادة إنجازات العمل'],
  ['workLog.view_duplicate_trash', 'عرض سلة الإنجازات المكررة'],
  ['workLog.restore_duplicate', 'استعادة الإنجازات المكررة'],
]);
export const isWorkLogChoice = (code: string) => permissions.has(code.replace(/^!/, ''));

export function WorkLogPermissionFields({ value, onChange, locked, can }: {
  value: string[]; onChange: (next: string[]) => void; locked: boolean; can: (key: string) => boolean;
}) {
  return <fieldset className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4" disabled={locked}>
    <legend className="px-1 text-sm font-bold text-slate-800">صلاحيات سجل العمل</legend>
    <p className="text-xs leading-relaxed text-slate-600">
      {locked ? 'يملك المدير الأعلى جميع الصلاحيات.' :
        'تُطبّق الخيارات على السجلات ضمن نطاق الإشراف الحالي فقط. يظل سجل الموظف الشخصي متاحًا.'}
    </p>
    {!locked && !can('workLog.view') && <p role="status" className="text-xs text-amber-800">
      عرض سجلات الفريق غير متاح. لن تسري إجراءات المتابعة حتى يُسمح بالعرض.
    </p>}
    <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {Array.from(permissions, ([code, label]) => (
        <div key={code} className="min-w-0">
          <label className="grid min-w-0 gap-1 text-xs font-semibold text-slate-800">{label}
            <select className="min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm"
              value={overrideStateOf(value, code)}
              onChange={event => onChange(setOverride(value, code, event.target.value as OverrideState))}>
              <option value="role">حسب الدور</option>
              <option value="grant">سماح</option>
              <option value="deny">منع</option>
            </select>
          </label>
          <p className="mt-1 text-xs text-slate-600">{can(code) ? 'مسموح ضمن النطاق' : 'غير مسموح'}</p>
        </div>
      ))}
    </div>
  </fieldset>;
}

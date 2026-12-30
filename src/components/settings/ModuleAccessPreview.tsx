import { useState } from 'react';
import { SearchableSelect } from '../common/SearchableSelect';
import type { User } from '../../types';
import { allowsModule, FEATURE_PARENTS, moduleSubject, moduleRestrictions, MODULE_IDS, MODULE_LABELS, moduleForScreen, type ModuleAccessSettings } from '../../shared/moduleAccess';
import { evaluatePermission, findUserRole, type RoleDefinition } from '../../shared/rbac';
import { ASSIGNABLE_SCREENS, canOpenScreen, screenLabel } from '../../shared/screens';
import type { Department } from '../../shared/departments';
import type { ModuleId } from '../../shared/moduleAccess';
import { compareModuleAccess } from '../../shared/modulePreview';
import { isStepOpen, type ProductionCard } from '../../shared/productionCards';

export function ModuleAccessPreview({ policy, users, roles, departments, baseline, changed, openCards }: {
  baseline?: ModuleAccessSettings;
  changed: ModuleId[];
  openCards: ProductionCard[];
  policy: ModuleAccessSettings;
  users: User[];
  roles: RoleDefinition[];
  departments: readonly Department[];
}) {
  const [userId, setUserId] = useState('');
  const user = users.find(person => person.id === userId);
  const role = user && findUserRole(user, roles);
  function compare(id: ModuleId, role: RoleDefinition) {
    const members = users.filter(person => findUserRole(person, roles)?.id === role.id);
    const comparison = members.map(person => ({ person, ...compareModuleAccess(id, person, roles, departments, baseline, policy) }));
    const before = comparison.filter(row => row.eligible && row.before).map(row => row.person);
    const after = comparison.filter(row => row.eligible && row.after);
    const finishing = after.filter(row => row.finishing);
    const interrupted = id === 'assignments' ? openCards.filter(card => before.some(person => {
      if (card.ownerId !== person.id && !card.steps.some(step => isStepOpen(step) &&
        (step.assigneeId === person.id || step.reviewerId === person.id))) return false;
      const subject = moduleSubject(person, role.id, departments);
      return allowsModule(baseline, id, subject, undefined, card.ownerStationId) &&
        !allowsModule(policy, id, subject, undefined, card.ownerStationId);
    })).length : 0;
    return members.length > 0 && <tr className="border-b" key={role.id + id}>
      <th className="p-2 text-start">{role.nameAr} · {MODULE_LABELS[id]}</th>
      <td>{before.length}</td><td>{after.length}</td><td>{finishing.length}</td>
      <td>{id === 'assignments' ? interrupted : '—'}</td>
      <td><details>
        <summary className="cursor-pointer py-2">تفاصيل الحسابات</summary>
        {comparison.map(row => <p key={row.person.id}>{row.person.fullName} · {!row.eligible ? 'خارج صلاحية الدور' :
          row.finishing ? 'إنهاء العمل القائم' : row.after ? 'متاح' : 'محجوب'}</p>)}
      </details></td>
    </tr>;
  }

  return <>
    {!!changed.length && <details className="rounded-lg border p-3">
      <summary className="min-h-11 cursor-pointer text-sm font-bold">مقارنة وصول الأدوار قبل الحفظ</summary>
      <p className="text-xs">عدد الحسابات النشطة ذات الوصول. للمزايا الفرعية يظهر نطاق الإتاحة فقط. اختر إنهاء القائم أو أعد إسناد التكليفات المتأثرة قبل الحجب.</p>
      <div className="overflow-auto"><table className="w-full text-sm">
        <thead><tr><th>الدور والوحدة</th><th>قبل</th><th>بعد</th><th>إنهاء القائم فقط</th><th>تكليفات قد تتوقف</th><th>الوصول بعد الحفظ</th></tr></thead>
        <tbody>{changed.map(id => roles.map(role => compare(id, role)))}</tbody>
      </table></div>
    </details>}
    <details className="rounded-lg border border-slate-200 px-3">
      <summary className="min-h-11 cursor-pointer content-center text-sm font-bold text-slate-800">معاينة وصول موظف</summary>
      <div className="space-y-3 pb-3">
        <div>
          <label htmlFor="module-preview-account" className="block text-xs font-semibold text-slate-700">حساب الموظف</label>
          <SearchableSelect id="module-preview-account" label="حساب الموظف" searchLabel="البحث بالاسم للمعاينة" value={user?.id || ''} onChange={setUserId}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
            options={[{ value:'', label:'اختر حساباً لعرض الصفحات المتاحة', fixed:true },
              ...users.map(person => ({ value:person.id, label:person.fullName + ' · ' + person.email }))]} />
        </div>
        {user && <div aria-live="polite">
          <p className="text-xs text-slate-600">تجمع المعاينة بين الإتاحة المختارة هنا وصلاحيات الحساب المحفوظة.</p>
          <dl className="mt-2 divide-y divide-slate-200 text-sm">
            {MODULE_IDS.map(id => {
              const included = allowsModule(policy, id, moduleSubject(user, role?.id, departments));
              const screens = included ? ASSIGNABLE_SCREENS.filter(nav => moduleForScreen(nav) === id &&
                canOpenScreen(nav, role, code => evaluatePermission(user, code, roles, departments), user.role === 'SUPER_ADMIN')) : [];
              const finishing = moduleRestrictions(policy, id, moduleSubject(user, role?.id, departments)).some(rule => rule.mode === 'finishing');
              return <div key={id} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2">
                <dt className="font-medium text-slate-800">{MODULE_LABELS[id]}</dt>
                <dd className="text-slate-700">{!included ? 'محجوبة بإعداد إتاحة الوحدة' :
                  finishing ? 'متاحة لإنهاء العمل القائم' :
                  FEATURE_PARENTS[id] ? 'الضبط يتيح الميزة لحساب يملك صلاحية استخدامها' :
                  screens.length ? screens.map(screenLabel).join('، ') : 'لا توجد صفحة متاحة بصلاحيات الحساب ودوره'}</dd>
              </div>;
            })}
          </dl>
        </div>}
      </div>
    </details>
  </>;
}

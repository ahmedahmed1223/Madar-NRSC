import { assignedWorkOnly } from '../../shared/assignedWork';
import { allowsModule, moduleSubject } from '../../shared/moduleAccess';
import { findUserRole, resolvePermission, type PermissionDefinition, type RoleDefinition } from '../../shared/rbac';
import { roleOpensScreen } from '../../shared/screens';
import type { PermissionsSnapshot } from '../../shared/permissionsWorkspace';
import { stationGroupsOf, stationPlacementLabel, stationScope, stationsOf } from '../../shared/stations';
import type { SystemSettings, User } from '../../types';

const keywords: Record<string, string> = {
  'media.graphics_design': 'OGraf Studio أوجراف استوديو الجرافيك تصميم تعديل قوالب نسخ مسودات',
  'media.graphics_approve': 'OGraf Studio أوجراف مراجعة اعتماد قوالب الجرافيك',
  'media.view': 'الأرشيف مَشهد MediaDB تشغيل معاينة مجلدات التخزين Dropbox دروب بوكس Drive مشاريع المونتاج',
  'media.upload': 'مجلدات التخزين وجهة الكتابة إنشاء مجلد Dropbox دروب بوكس Drive',
  'media.delete': 'إدارة ملفات التخزين نسخ نقل إعادة تسمية مجلدات Dropbox دروب بوكس Drive',
  'system.archive_manage': 'مَشهد MediaDB اتصال الخدمات',
  'system.storage_destinations_manage': 'الحسابات والوجهات مجلدات التخزين دروب بوكس',
};

export const accessKeywords = (code: string) => keywords[code] ?? '';

// The legacy "archive" delete permission applies to Madar, not to the linked archive.
export function permissionExplanation(permission: PermissionDefinition) {
  switch (permission.code) {
    case 'media.view': return 'استعراض المكتبة ومجلدات التخزين والأرشيف ومشاريع المونتاج المتاحة للحساب.';
    case 'media.upload': return 'رفع المواد إلى المكتبة. يتطلب الرفع إلى وجهة متصلة وإنشاء مجلد فيها إذن الاستعراض أيضًا ووجهة قابلة للكتابة.';
    case 'media.delete': return 'حذف مواد المكتبة ضمن النطاق. يلزم هذا الإذن أيضًا لنسخ ملفات الوجهة ونقلها وإعادة تسميتها وحذفها. لا يمنح حذف مواد مَشهد.';
    default: return permission.description;
  }
}

interface Props {
  draft: PermissionsSnapshot;
  user?: User;
  role?: RoleDefinition;
  settings: Pick<SystemSettings, 'stations' | 'stationGroups' | 'moduleAccess'>;
  canReadPolicy: boolean;
  dirty: boolean;
}

export function PermissionAccessGuide({ draft, settings, user, role, canReadPolicy, dirty }: Props) {
  const selectedRole = user ? findUserRole(user, draft.roles) : role;
  const superAdmin = (user?.role ?? selectedRole?.roleCode) === 'SUPER_ADMIN';
  const can = (code: string) => user ? resolvePermission(user, code, draft.roles, draft.departments).allowed
    : superAdmin || !!selectedRole?.permissions.includes(code);
  const stations = stationsOf(settings);
  const subject = user && canReadPolicy ? moduleSubject(user, selectedRole?.id, draft.departments) : undefined;
  const moduleVisible = !subject || allowsModule(settings.moduleAccess, 'media', subject);
  const stationsInScope = user && stationScope(stations, user, stationGroupsOf(settings));
  const eligible = stations.filter(station => stationsInScope?.has(station.id) &&
    (!subject || allowsModule(settings.moduleAccess, 'media', subject, undefined, station.id)));
  const assignedOnly = !!user && assignedWorkOnly(can);
  const roleShowsMedia = superAdmin || roleOpensScreen(selectedRole, 'media');
  const rights = [
    ['استعراض', can('media.view')], ['رفع', can('media.upload')], ['حذف', can('media.delete')],
    ['تصميم الجرافيك', can('media.graphics_design')], ['اعتماد القوالب', can('media.graphics_approve')],
  ] as const;

  return <section aria-label="دليل صلاحيات الوسائط" className="space-y-2 rounded-xl border border-slate-300 bg-white p-4 text-xs leading-5 text-slate-700">
    <h3 className="font-bold text-slate-900">الوصول إلى الوسائط {dirty && <span className="font-normal">· معاينة بعد الحفظ</span>}</h3>
    {user || role ? <>
      <p>{user ? 'صلاحيات الحساب بعد احتساب الدور والقسم والاستثناءات' : 'منح الدور قبل استثناءات القسم والحساب'}</p>
      <ul className="flex flex-wrap gap-1.5">
        {rights.map(([label, allowed]) => <li key={label} className={'rounded-md px-2 py-1 font-semibold ' +
          (allowed ? 'bg-emerald-50 text-emerald-900' : 'bg-slate-100 text-slate-700')}>{label} · {allowed ? 'ممنوح' : 'غير ممنوح'}</li>)}
      </ul>
      {!roleShowsMedia && <p className="font-semibold text-amber-800">صفحة «مكتبة الوسائط» مخفية في الدور. راجع «تعديل بيانات الدور» ثم «الصفحات التي يفتحها هذا الدور».</p>}
      {user && <div className="rounded-lg bg-slate-50 p-2.5">
        <p className="font-semibold">{user.stationId ? stationPlacementLabel(user.stationId, stations) : 'حساب مركزي بلا محطة معيّنة'}</p>
        <p>معرّف مدار للربط مع مَشهد · <bdi dir="ltr" className="select-all break-all font-mono">{user.id}</bdi></p>
        {!moduleVisible ? <p>وحدة مكتبة الوسائط غير متاحة لهذا الحساب. راجع «وحدات النظام».</p> : <>
          <p>{subject ? 'نطاق المحطات بعد إتاحة الوحدة' : 'نطاق المحطات قبل فحص إتاحة الوحدة'} · {eligible.map(station => station.name).join('، ') || 'لا توجد محطة ضمن النطاق'}</p>
          {!user.stationId && <p>تُفحص الوجهة المشتركة ضمن هذا النطاق بعد استثناء المحطات والأدوار. لا تمنح صفة الحساب المركزي حق الكتابة.</p>}
        </>}
        {assignedOnly && <p>قيد «عرض العمل المسند شخصيًا فقط» يمنع فتح استوديو الجرافيك ومشاريع المونتاج الخاصة.</p>}
      </div>}
    </> : <p>اختر «مستخدم» لمراجعة منح الدور واستثناءات القسم والحساب ونطاق المحطات معًا.</p>}
    <details>
      <summary className="min-h-11 cursor-pointer py-3 font-bold text-blue-800">أين أضبط الوصول إلى الملفات والمشاريع؟</summary>
      <div className="space-y-2">
        <p><strong>استوديو الجرافيك</strong> · امنح الاستعراض مع «تصميم قوالب الجرافيك» للمصمّم. يستطيع محرر القصة تعبئة الحقول المعتمدة دون حق التصميم. اعتماد القوالب ورفع الوسائط صلاحيتان مستقلتان.</p>
        <p><strong>مكتبة الوسائط</strong> · راجع صفحة المكتبة في الدور، ثم «الإعدادات ← وحدات النظام». يكفي الاستعراض أو الرفع لدخول المكتبة. تتطلب المجلدات والأرشيف والمشاريع إذن الاستعراض.</p>
        <p><strong>Dropbox وDrive</strong> · «الإعدادات ← التخزين ← الحسابات والوجهات». راجع محطة الوجهة والمحطات والأدوار المستثناة وحق الكتابة لدى المزوّد. يتطلب الرفع الاستعراض والرفع وخيار «السماح بالرفع وإدارة الملفات لمن لديه الصلاحية». أضف إذن الحذف للنسخ والنقل وإعادة التسمية والحذف.</p>
        <p><strong>الأرشيف والمونتاج</strong> · «الإعدادات ← التخزين ← اتصال الخدمات». اربط معرّف الموظف بحسابه النشط في مَشهد. راجع قراءة المصدر والتشغيل وتصفّح المجلدات والمشاريع المشتركة وإنشاءها هناك. مشاريع مدار الخاصة تخص صاحبها.</p>
        <p><strong>إدارة الربط</strong> · يلزم «تعديل إعدادات المحطة والبث» مع «إدارة حسابات التخزين ووجهاته» أو «إدارة ربط الأرشيف» بحسب الخدمة. نجاح فحص المدير يخص حسابه وحده.</p>
      </div>
    </details>
  </section>;
}

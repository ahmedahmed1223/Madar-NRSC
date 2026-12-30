import { FormPage } from '../common/FormPage';
import { SearchableSelect } from '../common/SearchableSelect';
import { countLabel } from '../../shared/arabicPlural';
import { Avatar } from '../common/Avatar';
import React, { useState, useEffect } from 'react';
import { User, UserRole } from '../../types';
import { DEPARTMENTS, allDepartments, departmentIdOf, departmentName, departmentOptionLabel, departmentsAtStation, departmentsLedBy } from '../../shared/departments';
import { assignedWorkOnly } from '../../shared/assignedWork';
import { ownStationChangeError } from '../../shared/ownStationChange';
import { previewModuleAccess, type PermissionWrite, type PermissionsSnapshot } from '../../shared/permissionsWorkspace';
import { ApiError, apiFetch } from '../../services/http';
import { notify } from '../../services/notify';
import { temporaryPassword, validatePasswordStrength, webRandom } from '../../shared/passwords';
import { stationGroupsOf, stationScope, stationScopeRestrictionError, stationsOf } from '../../shared/stations';
import { RoleDefinition } from '../../services/rbacService';
import { evaluatePermission, resolvePermission } from '../../shared/rbac';
import { canOpenScreen, SCREEN_GROUPS, screenLabel } from '../../shared/screens';
import { apiService } from '../../services/api';
import { PermissionOverridesSection } from './PermissionOverridesSection';
import { WorkLogPermissionFields } from './WorkLogPermissionFields';
import { WorkflowAccessFields } from './WorkflowAccessFields';
import { sameOverrides } from '../../services/permissionOverrides';
import { accountAccessConflict } from './accountAccess';
import { workflowScopeError, type WorkflowDelegations, type WorkflowRoles } from '../../shared/workflowTracks';
import { User as UserIcon, Mail, Phone, Briefcase, KeyRound, Check, Copy, RefreshCw, Network } from 'lucide-react';
import { PasswordFeedback, PasswordVisibilityButton, usePasswordRules } from '../auth/PasswordFields';
import { copyTextToClipboard } from '../../services/clipboard';

interface UserFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Resolves false when the save failed: the form then stays open with everything typed (undefined counts as saved). */
  onSave: (userData: Partial<User>, initialPassword?: string) => void | boolean | Promise<boolean>;
  userToEdit?: User | null;
  roles: RoleDefinition[];
  /** Show the per-user permission exceptions (needs users.manage_roles_permissions, and not on one's own account). */
  canManageOverrides?: boolean;
  canSetPassword?: boolean;
  canReadModulePolicy?: boolean;
  canSetStationScope?: boolean;
  isOwnAccount?: boolean;
  canEditStation?: boolean;
  oversight?: { open: () => void; dialog: React.ReactNode };
}




export const UserFormModal: React.FC<UserFormModalProps> = ({
  isOpen,
  onClose,
  onSave,
  userToEdit,
  roles,
  canManageOverrides = false,
  canSetPassword = false,
  canReadModulePolicy = false,
  canSetStationScope = false,
  isOwnAccount = false,
  canEditStation = true,
  oversight,
}) => {
  const passwordRules = usePasswordRules(isOpen && (!userToEdit || canSetPassword));
  const [fullName, setFullName] = useState('');
  const [fullNameEn, setFullNameEn] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  /** Id of the chosen role definition (system or custom): custom roles reach the user through customRoleId. */
  const [roleId, setRoleId] = useState('');
  const [managedStationIds, setManagedStationIds] = useState<string[]>([]);
  const [managedGroupIds, setManagedGroupIds] = useState<string[]>([]);
  const [jobTitle, setJobTitle] = useState('');
  const [departmentId, setDepartmentId] = useState<string>('newsroom');
  const [stationId, setStationId] = useState('');
  const [stationScopeIds, setStationScopeIds] = useState<string[] | null>(null);
  const [cgAirStationIds, setCgAirStationIds] = useState<string[] | null>(null);
  const staff = apiService.getUsers();
  const settings = apiService.getSettings();
  const stations = stationsOf(settings);
  const stationGroups = stationGroupsOf(settings);
  const canEditMembership = !isOwnAccount && (!userToEdit || canManageOverrides);
  /** The role a record holds: its custom role, else its system role (also a legacy custom code written into `role`). */
  const roleIdOf = (u?: Pick<User, 'role' | 'customRoleId'> | null) =>
    (u?.customRoleId && roles.find((r) => r.id === u.customRoleId)?.id) || roles.find((r) => r.roleCode === (u?.role || 'JOURNALIST'))?.id || roles[0]?.id || '';
  const [staffId, setStaffId] = useState('');
  const [bio, setBio] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('/avatar.svg');
  const [twoFactorEnabled, setTwoFactorEnabled] = useState(false);
  const [isActive, setIsActive] = useState(true);
  const [initialPassword, setInitialPassword] = useState('');
  const [passwordConfirmation, setPasswordConfirmation] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [clipboardMessage, setClipboardMessage] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [customPermissions, setCustomPermissions] = useState<string[]>([]);
  const [workflowRoles, setWorkflowRoles] = useState<WorkflowRoles | null>(null);
  const [workflowDelegations, setWorkflowDelegations] = useState<WorkflowDelegations>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (userToEdit) {
      setFullName(userToEdit.fullName || '');
      setFullNameEn(userToEdit.fullNameEn || '');
      setEmail(userToEdit.email || '');
      setPhone(userToEdit.phone || '');
      setRoleId(roleIdOf(userToEdit));
      setManagedStationIds(userToEdit.managedStationIds || []);
      setManagedGroupIds(userToEdit.managedGroupIds || []);
      setJobTitle(userToEdit.jobTitle || '');
      setDepartmentId(departmentIdOf(userToEdit));
      setStationId(userToEdit.stationId || '');
      setStaffId(userToEdit.staffId || '');
      setBio(userToEdit.bio || '');
      setAvatarUrl(userToEdit.avatarUrl || '/avatar.svg');
      setTwoFactorEnabled(userToEdit.twoFactorEnabled ?? false);
      setIsActive(userToEdit.isActive !== undefined ? userToEdit.isActive : true);
    } else {
      setFullName('');
      setFullNameEn('');
      setEmail('');
      setPhone('');
      setRoleId(roleIdOf(null));
      setManagedStationIds([]);
      setManagedGroupIds([]);
      setJobTitle('');
      setDepartmentId(DEPARTMENTS.find(department => department.id === 'newsroom')?.id || DEPARTMENTS[0]?.id || '');
      setStationId('');
      setStaffId('');
      setBio('');
      setAvatarUrl('/avatar.svg');
      setTwoFactorEnabled(false);
      setIsActive(true);
    }
    setStationScopeIds(userToEdit?.stationScopeIds ?? null);
    setCgAirStationIds(userToEdit?.cgAirStationIds ?? null);
    setCustomPermissions(userToEdit?.customPermissions || []);
    setWorkflowRoles(userToEdit?.workflowRoles ?? null);
    setWorkflowDelegations(userToEdit?.workflowDelegations || {});
    setInitialPassword('');
    setPasswordConfirmation('');
    setShowPasswords(false);
    setClipboardMessage('');
    setErrors({});
  }, [userToEdit, isOpen]);

  const selectedRole = roles.find((r) => r.id === roleId);
  const role: UserRole = (selectedRole?.isSystemRole ? selectedRole.roleCode : userToEdit && roles.some((r) => r.isSystemRole && r.roleCode === userToEdit.role) ? userToEdit.role : 'VIEWER') as UserRole;
  const customRoleId = selectedRole && !selectedRole.isSystemRole ? selectedRole.id : undefined;
  const isGeneralManager = selectedRole?.roleCode === 'GENERAL_MANAGER';
  const isStationManager = role === 'STATION_MANAGER' && !customRoleId;
  const stationScopeOptions = stationId ? stationScope(stations, { stationId }, stationGroups) : new Set<string>();
  const guardedStationScope = isStationManager ? stationScopeIds : null;
  const stationScopeChanged = JSON.stringify(guardedStationScope) !== JSON.stringify(userToEdit?.stationScopeIds ?? null);
  const cgScopeChanged = JSON.stringify(cgAirStationIds) !== JSON.stringify(userToEdit?.cgAirStationIds ?? null);
  const cgScope = stationScope(stations, { stationId, managedGroupIds, managedStationIds, stationScopeIds: guardedStationScope }, stationGroups);
  const managerScope = stationScope(stations, apiService.getCurrentUser(), stationGroups);
  /** Departments open at the chosen station (an archived department the colleague is still in stays listed). */
  const availableDepartments = departmentsAtStation(stationId);
  const originalDepartment = userToEdit && (userToEdit.stationId || '') === stationId
    ? allDepartments().find(d => d.id === departmentIdOf(userToEdit)) : undefined;
  const departmentOptions = originalDepartment && !availableDepartments.some(d => d.id === originalDepartment.id)
    ? [...availableDepartments, originalDepartment] : availableDepartments;

  function changeStation(nextStation: string) {
    setStationId(nextStation);
    if (stationScopeIds != null && canSetStationScope) {
      const inherited = nextStation ? stationScope(stations, { stationId: nextStation }, stationGroups) : new Set<string>();
      setStationScopeIds([...new Set([nextStation, ...stationScopeIds].filter(id => inherited.has(id)))]);
    }
    if (canEditMembership && !departmentsAtStation(nextStation).some(d => d.id === departmentId)) setDepartmentId('');
    setErrors(current => ({ ...current, stationId: '' }));
  }
  const departments = allDepartments();
  const subject = { id: userToEdit?.id ?? '', role, customRoleId, isActive, customPermissions, departmentId, stationId };
  const previewPermission = (code: string) => evaluatePermission(subject, code, roles, departments);
  const leadsTeam = userToEdit && departmentsLedBy(userToEdit.id, departments).length > 0 && !assignedWorkOnly(previewPermission);
  function previewScreen(nav: string) {
    if (canReadModulePolicy && !previewModuleAccess(settings.moduleAccess, nav, subject, selectedRole?.id, departments)) return false;
    return !!leadsTeam && (nav === 'tasks' || nav === 'workload' || nav === 'roster') ||
      canOpenScreen(nav, selectedRole, previewPermission, role === 'SUPER_ADMIN');
  }
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const scopeChanged = !!userToEdit && (stationId !== (userToEdit.stationId || '') ||
    departmentId !== departmentIdOf(userToEdit) || roleId !== roleIdOf(userToEdit) ||
    isActive !== (userToEdit.isActive !== false) || stationScopeChanged ||
    !sameOverrides(customPermissions, userToEdit.customPermissions) ||
    !sameOverrides(managedStationIds, userToEdit.managedStationIds) ||
    !sameOverrides(managedGroupIds, userToEdit.managedGroupIds));
  const staleAccount = !!(isOpen && userToEdit && accountAccessConflict(userToEdit, staff.find(u => u.id === userToEdit.id)));
  const conflictMessage = 'تغيّرت تبعية الحساب أو صلاحياته أو حالته أثناء التحرير. لم تُحفظ تعديلاتك. أعد فتح الحساب لمراجعة البيانات الجديدة.';

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (saving || oversight?.dialog) return;
    // saveUser merges a profile into the latest synchronized row. Never send stale membership with it.
    if (userToEdit && accountAccessConflict(userToEdit, apiService.getUserById(userToEdit.id))) {
      setErrors({ overrides: conflictMessage });
      return;
    }
    const form = e.currentTarget;
    const values = new FormData(form);
    const submittedPassword = String(values.get('initialPassword') ?? '');
    const submittedConfirmation = String(values.get('passwordConfirmation') ?? '');
    const overridesChanged = canManageOverrides && !sameOverrides(customPermissions, userToEdit?.customPermissions);
    const profileChanged = !userToEdit || [
      [fullName.trim(), userToEdit.fullName?.trim() || ''],
      [fullNameEn.trim(), userToEdit.fullNameEn?.trim() || ''],
      [email.trim().toLowerCase(), userToEdit.email?.trim().toLowerCase() || ''],
      [phone.trim(), userToEdit.phone?.trim() || ''],
      [jobTitle.trim(), userToEdit.jobTitle?.trim() || ''],
      [staffId.trim(), userToEdit.staffId?.trim() || ''],
      [bio.trim(), userToEdit.bio?.trim() || ''],
      [avatarUrl, userToEdit.avatarUrl || '/avatar.svg'],
      [isActive, userToEdit.isActive !== false],
      [roleId, roleIdOf(userToEdit)],
      [departmentId, departmentIdOf(userToEdit)],
      [stationId, userToEdit.stationId || ''],
      [JSON.stringify(workflowRoles), JSON.stringify(userToEdit.workflowRoles ?? null)],
      [JSON.stringify(workflowDelegations), JSON.stringify(userToEdit.workflowDelegations || {})],
    ].some(([input, saved]) => input !== saved) || !sameOverrides(managedStationIds, userToEdit.managedStationIds) ||
      !sameOverrides(managedGroupIds, userToEdit.managedGroupIds) || stationScopeChanged || cgScopeChanged || !!(submittedPassword || submittedConfirmation);

    if (userToEdit && overridesChanged && !profileChanged) {
      // Exception-only edits use the existing roles gate and never rewrite legacy profile fields.
      type SnapshotResponse = { success: boolean; data: PermissionsSnapshot };
      const endpoint = '/api/v1/admin/permissions';
      setErrors({});
      setSaving(true);
      try {
        const current = await apiFetch<SnapshotResponse>(endpoint, { cache: 'no-store' });
        const target = current?.data?.users.find(user => user.id === userToEdit.id);
        if (!current?.data || !target) throw new Error('لم يعد الحساب متاحًا لتعديل الصلاحيات.');
        if (accountAccessConflict(userToEdit, target)) throw new ApiError(409, 'تغيّر الحساب أو استثناءاته أثناء التحرير. أعد فتح الحساب وراجع تعديلاتك.');
        const write: PermissionWrite = { version: current.data.version, kind: 'user', id: target.id, permissions: customPermissions };
        const saved = await apiFetch<SnapshotResponse>(endpoint, { method: 'PUT', json: write });
        if (!saved?.success) throw new Error('تعذر تأكيد حفظ استثناءات الصلاحيات.');
        notify({ type: 'success', message: 'تم حفظ استثناءات الصلاحيات لهذا المستخدم.' });
        onClose();
      } catch (error) {
        setErrors({ overrides: error instanceof Error ? error.message : 'تعذر حفظ الاستثناءات. بقيت تعديلاتك دون حفظ.' });
      } finally {
        setSaving(false);
      }
      return;
    }

    const newErrors: Record<string, string> = {};
    if (!fullName.trim()) newErrors.fullName = 'الاسم الكامل بالعربية مطلوب';
    if (!email.trim()) {
      newErrors.email = 'البريد الإلكتروني مطلوب';
    } else if (!/^\S+@\S+\.\S+$/.test(email)) {
      newErrors.email = 'صيغة البريد الإلكتروني غير صحيحة';
    }
    if (canSetStationScope && (stationScopeChanged || stationId !== (userToEdit?.stationId || ''))) {
      const invalid = stationScopeRestrictionError({ role, customRoleId, stationId, stationScopeIds: guardedStationScope }, stations, stationGroups);
      if (invalid) newErrors.stationScope = invalid;
    }
    if (!jobTitle.trim()) newErrors.jobTitle = 'المسمى الوظيفي مطلوب';
    if (canManageOverrides) {
      const workflowError = workflowScopeError(workflowRoles, workflowDelegations);
      if (workflowError) newErrors.workflowScope = workflowError;
    }
    if (canEditMembership && !departmentOptions.some(d => d.id === departmentId)) newErrors.departmentId = 'اختر قسماً متاحاً في المحطة المحددة';
    if (isOwnAccount && canEditStation && userToEdit && stationId !== (userToEdit.stationId || '')) {
      const denied = ownStationChangeError(userToEdit, stationId || undefined, settings, selectedRole?.id, previewPermission);
      if (denied) newErrors.stationId = denied;
      else if (userToEdit.departmentId && !departmentOptions.some(d => d.id === userToEdit.departmentId)) {
        newErrors.stationId = 'قسمك الحالي خارج هذه المحطة. اطلب من مسؤول مخوّل نقل الحساب والقسم معاً.';
      }
    }
    if (!userToEdit || submittedPassword) {
      const weak = validatePasswordStrength(submittedPassword, passwordRules);
      if (weak) newErrors.initialPassword = `كلمة المرور: ${weak}`;
      if (submittedConfirmation !== submittedPassword) newErrors.passwordConfirmation = 'تأكيد كلمة المرور غير مطابق';
    }

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      const control = form.elements.namedItem(Object.keys(newErrors)[0]);
      if (control instanceof HTMLElement) control.focus();
      return;
    }

    // Combined account changes still use the normal profile authorization and validation.
    setSaving(true);
    let saved: void | boolean;
    try {
    saved = await onSave({
      id: userToEdit?.id,
      fullName: fullName.trim(),
      fullNameEn: fullNameEn.trim(),
      email: email.trim().toLowerCase(),
      phone: phone.trim(),
      jobTitle: jobTitle.trim(),
      ...(canEditMembership ? { role, customRoleId, departmentId, department: departmentName(departmentId) } : {}),
      ...(canEditStation ? { stationId: stationId || undefined } : {}),
      ...(canSetStationScope && stationScopeChanged ? { stationScopeIds: guardedStationScope } : {}),
      ...(canSetStationScope && cgScopeChanged ? { cgAirStationIds: cgAirStationIds?.filter(id => cgScope.has(id)) ?? null } : {}),
      staffId: staffId.trim(),
      bio: bio.trim(),
      avatarUrl,
      ...(!isOwnAccount ? { isActive } : {}),
      ...(overridesChanged ? { customPermissions } : {}),
      ...(canManageOverrides && JSON.stringify(workflowRoles) !== JSON.stringify(userToEdit?.workflowRoles ?? null) ? { workflowRoles } : {}),
      ...(canManageOverrides && JSON.stringify(workflowDelegations) !== JSON.stringify(userToEdit?.workflowDelegations || {}) ? { workflowDelegations } : {}),
      // A general manager's stations and groups are privileged: only sent by someone allowed to change them.
      ...(canManageOverrides && (isGeneralManager || userToEdit?.managedStationIds?.length || userToEdit?.managedGroupIds?.length)
        ? { managedStationIds: isGeneralManager ? managedStationIds : [], managedGroupIds: isGeneralManager ? managedGroupIds : [] }
        : {}),
    }, submittedPassword || undefined);
    } catch {
      saved = false;
    } finally {
      setSaving(false);
    }
    if (saved !== false) onClose();
  };

  return (
    <FormPage
      isOpen={isOpen}
      onClose={onClose}
      closeDisabled={!!oversight?.dialog}
      title={userToEdit ? `تعديل حساب ${userToEdit.fullName}` : 'إضافة مستخدم جديد'}
      size="lg"
    >
      {oversight && userToEdit && <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3" dir="rtl">
        <button type="button" disabled={saving || scopeChanged || staleAccount} onClick={oversight.open} aria-haspopup="dialog"
          className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-bold text-blue-800 hover:bg-blue-50 disabled:opacity-60">
          <Network aria-hidden size={17}/>الإشراف الوظيفي
        </button>
        <p className="min-w-0 flex-1 basis-60 text-xs leading-5 text-slate-700">{staleAccount ? conflictMessage : scopeChanged
          ? 'احفظ تغييرات التبعية والصلاحيات قبل ضبط الإشراف.'
          : 'حدّد ما يتابعه هذا الحساب وحده. يُحفظ الإشراف مستقلًا عن بيانات الحساب.'}</p>
      </div>}
      {oversight?.dialog}
      <form onSubmit={handleSubmit} className="space-y-5 text-right font-sans" dir="rtl">
        {/* Basic Info Fields */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label htmlFor="user-form-modal-field-2" className="block text-xs font-bold text-slate-700 mb-1.5">
              الاسم الكامل (بالعربية) <span className="text-red-500">*</span>
            </label>
            <div className="relative">
              <UserIcon className="w-4 h-4 text-slate-500 absolute right-3 top-3" />
              <input id="user-form-modal-field-2" name="fullName"
                type="text"
                value={fullName}
                onChange={(e) => {
                  setFullName(e.target.value);
                  if (errors.fullName) setErrors((prev) => ({ ...prev, fullName: '' }));
                }}
                data-autofocus
                placeholder="مثال: أحمد المنصوري"
                className={`w-full text-xs pr-9 pl-3 py-2.5 bg-white border rounded-xl focus:outline-none ${
                  errors.fullName ? 'border-red-500 bg-red-50/20' : 'border-slate-200 focus:border-blue-500'
                }`}
              />
            </div>
            {errors.fullName && <p className="text-2xs text-red-600 mt-1 font-bold">{errors.fullName}</p>}
          </div>

          <div>
            <label htmlFor="user-form-modal-field-3" className="block text-xs font-bold text-slate-700 mb-1.5">
              الاسم بالإنجليزية
            </label>
            <input id="user-form-modal-field-3"
              type="text"
              value={fullNameEn}
              onChange={(e) => setFullNameEn(e.target.value)}
              placeholder="e.g. Ahmed Al-Mansouri"
              className="w-full text-xs px-3 py-2.5 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-blue-500 text-left font-sans"
              dir="ltr"
            />
          </div>

          <div>
            <label htmlFor="user-form-modal-field-4" className="block text-xs font-bold text-slate-700 mb-1.5">
              البريد الإلكتروني المهني <span className="text-red-500">*</span>
            </label>
            <div className="relative">
              <Mail className="w-4 h-4 text-slate-500 absolute right-3 top-3" />
              <input id="user-form-modal-field-4" name="email"
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (errors.email) setErrors((prev) => ({ ...prev, email: '' }));
                }}
                placeholder="user@madar.example"
                className={`w-full text-xs pr-9 pl-3 py-2.5 bg-white border rounded-xl focus:outline-none text-left ${
                  errors.email ? 'border-red-500 bg-red-50/20' : 'border-slate-200 focus:border-blue-500'
                }`}
                dir="ltr"
              />
            </div>
            {errors.email && <p className="text-2xs text-red-600 mt-1 font-bold">{errors.email}</p>}
          </div>

          {(!userToEdit || canSetPassword) && (
            <div>
              <label htmlFor="user-form-modal-field-5" className="block text-xs font-bold text-slate-700 mb-1.5">
                {userToEdit ? 'كلمة مرور مؤقتة جديدة (اختياري)' : <>كلمة المرور الأولية <span className="text-red-500">*</span></>}
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-slate-500 absolute right-3 top-3" />
                <input id="user-form-modal-field-5"
                  type={showPasswords ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={initialPassword}
                  name="initialPassword"
                  maxLength={200}
                  aria-invalid={Boolean(errors.initialPassword)}
                  onChange={(e) => {
                    setInitialPassword(e.target.value);
                    setClipboardMessage('');
                    if (errors.initialPassword) setErrors((prev) => ({ ...prev, initialPassword: '' }));
                  }}
                  className={`w-full text-xs pr-9 pl-12 py-2.5 bg-white border rounded-xl focus:outline-none text-left ${
                    errors.initialPassword ? 'border-red-500 bg-red-50/20' : 'border-slate-200 focus:border-blue-500'
                  }`}
                  dir="ltr"
                />
                <PasswordVisibilityButton visible={showPasswords} onClick={() => setShowPasswords(value => !value)} className="absolute left-1 top-0" />
              </div>
              {(!userToEdit || initialPassword) && <label className="block mt-2 text-xs font-bold text-slate-700">
                تأكيد كلمة المرور
                <input name="passwordConfirmation" type={showPasswords ? 'text' : 'password'} autoComplete="new-password" maxLength={200} value={passwordConfirmation}
                  aria-invalid={Boolean(errors.passwordConfirmation)} aria-describedby={errors.passwordConfirmation ? 'account-confirmation-error' : undefined}
                  onChange={event => { setPasswordConfirmation(event.target.value); if (errors.passwordConfirmation) setErrors(prev => ({ ...prev, passwordConfirmation: '' })); }}
                  className={`mt-1 w-full text-xs px-3 py-2.5 bg-white border rounded-xl focus:outline-none text-left ${errors.passwordConfirmation ? 'border-red-500 bg-red-50/20' : 'border-slate-200 focus:border-blue-500'}`} dir="ltr" />
              </label>}
              {(!userToEdit || initialPassword) && <PasswordFeedback password={initialPassword} confirmation={passwordConfirmation} rules={passwordRules} />}
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" onClick={() => {
                  try {
                    const generated = temporaryPassword(webRandom, passwordRules);
                    setInitialPassword(generated);
                    setPasswordConfirmation(generated);
                    setShowPasswords(true);
                    setClipboardMessage('');
                    setErrors(prev => ({ ...prev, initialPassword: '', passwordConfirmation: '' }));
                  } catch {
                    setErrors(prev => ({ ...prev, initialPassword: 'تعذر توليد كلمة مرور آمنة في هذا المتصفح.' }));
                  }
                }} className="min-h-10 inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 text-xs font-bold text-slate-700 hover:bg-slate-50">
                  <RefreshCw className="size-3.5" aria-hidden="true" />توليد مؤقتة
                </button>
                <button type="button" disabled={!initialPassword} onClick={() => {
                  void copyTextToClipboard(initialPassword).then(copied => setClipboardMessage(copied ? 'نُسخت كلمة المرور إلى الحافظة.' : 'تعذّر النسخ إلى الحافظة.'));
                }} className="min-h-10 inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                  <Copy className="size-3.5" aria-hidden="true" />نسخ كلمة المرور
                </button>
              </div>
              {clipboardMessage && <p role="status" className="text-2xs text-slate-600">{clipboardMessage}</p>}
              <p className="text-2xs text-slate-500 mt-1">الحد الأدنى {passwordRules.minLength} أحرف. يغيّرها المستخدم عند الدخول وتُنهى جلساته السابقة.</p>
              {errors.initialPassword && <p className="text-2xs text-red-600 mt-1 font-bold">{errors.initialPassword}</p>}
              {errors.passwordConfirmation && <p id="account-confirmation-error" role="alert" className="text-2xs text-red-600 mt-1 font-bold">{errors.passwordConfirmation}</p>}
            </div>
          )}

          <div>
            <label htmlFor="user-form-modal-field-6" className="block text-xs font-bold text-slate-700 mb-1.5">
              رقم الهاتف المباشر / الاتصال
            </label>
            <div className="relative">
              <Phone className="w-4 h-4 text-slate-500 absolute right-3 top-3" />
              <input id="user-form-modal-field-6"
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+966 50 000 0000"
                className="w-full text-xs pr-9 pl-3 py-2.5 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-blue-500 text-left font-mono"
                dir="ltr"
              />
            </div>
          </div>
        </div>

        {/* Professional & Security Parameters */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t border-slate-100">
          <div>
            <label htmlFor="user-form-modal-field-7" className="block text-xs font-bold text-slate-700 mb-1.5">
              الدور والصلاحية <span className="text-red-500">*</span>
            </label>
            <SearchableSelect id="user-form-modal-field-7" label="الدور والصلاحية"
              key={userToEdit?.id ?? 'new-role'}
              value={roleId}
              disabled={!canEditMembership}
              onChange={setRoleId}
              options={roles.map(r => ({ value: r.id, label: r.nameAr + (r.isSystemRole ? '' : ' (دور مخصص)') }))}
              className="w-full text-xs px-3 py-2.5 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-blue-500 font-bold text-slate-800"
            />
          </div>

          <div>
            <label htmlFor="user-form-modal-field-8" className="block text-xs font-bold text-slate-700 mb-1.5">
              المسمى الوظيفي <span className="text-red-500">*</span>
            </label>
            <div className="relative">
              <Briefcase className="w-4 h-4 text-slate-500 absolute right-3 top-3" />
              <input id="user-form-modal-field-8" name="jobTitle"
                type="text"
                value={jobTitle}
                onChange={(e) => {
                  setJobTitle(e.target.value);
                  if (errors.jobTitle) setErrors((prev) => ({ ...prev, jobTitle: '' }));
                }}
                placeholder="مثال: رئيس تحرير نشرة التاسعة"
                className={`w-full text-xs pr-9 pl-3 py-2.5 bg-white border rounded-xl focus:outline-none ${
                  errors.jobTitle ? 'border-red-500 bg-red-50/20' : 'border-slate-200 focus:border-blue-500'
                }`}
              />
            </div>
            {errors.jobTitle && <p className="text-2xs text-red-600 mt-1 font-bold">{errors.jobTitle}</p>}
          </div>

          <div>
            <label htmlFor="user-form-modal-field-9" className="block text-xs font-bold text-slate-700 mb-1.5">
              القسم
            </label>
            <SearchableSelect id="user-form-modal-field-9" name="departmentId" label="القسم"
              key={JSON.stringify([userToEdit?.id, stationId])}
              value={departmentId}
              disabled={!canEditMembership}
              onChange={setDepartmentId}
              aria-invalid={!!errors.departmentId}
              aria-describedby={errors.departmentId ? 'user-department-error' : undefined}
              options={[
                { value: '', label: 'اختر القسم', fixed: true },
                ...departmentOptions.map(dept => ({
                  value: dept.id,
                  label: departmentOptionLabel(dept, departments, stations, staff) + (dept.archived ? ' (مؤرشف)' : ''),
                })),
              ]}
              className="w-full text-xs px-3 py-2.5 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-blue-500"
            />
            {errors.departmentId && <p id="user-department-error" className="mt-1 text-xs text-red-700">{errors.departmentId}</p>}
          </div>

          <div>
            <label htmlFor="user-form-modal-station" className="block text-xs font-bold text-slate-700 mb-1.5">
              المحطة
            </label>
            <SearchableSelect id="user-form-modal-station" name="stationId" label="المحطة"
              key={userToEdit?.id ?? 'new-station'}
              value={stationId}
              disabled={saving || !canEditStation}
              aria-invalid={!!errors.stationId}
              aria-describedby="user-form-station-hint"
              onChange={changeStation}
              options={[
                { value: '', label: 'بدون محطة (إدارة مركزية)', fixed: true },
                ...(stationId && !stations.some(station => station.id === stationId) ? [{ value: stationId, label: 'محطة محذوفة' }] : []),
                ...stations.map(station => ({ value: station.id, label: station.name + (station.isMain ? ' (الرئيسية)' : '') })),
              ]}
              className="w-full text-xs px-3 py-2.5 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-blue-500"
            />
            <p id="user-form-station-hint" role={errors.stationId ? 'alert' : undefined} className={`text-2xs mt-1 ${errors.stationId ? 'font-semibold text-rose-700' : 'text-slate-600'}`}>
              {errors.stationId || (!canEditStation ? 'يغيّر تعيين المحطة مسؤول مخوّل.' : isOwnAccount ? 'يمكنك اختيار محطة ضمن نطاق صلاحياتك الحالي.' : 'تُنسب إليها أعمال الحساب في التكليفات.')}
            </p>
          </div>
        </div>

        {selectedRole && <details className="rounded-xl border border-slate-200 p-3">
          <summary className="min-h-9 cursor-pointer py-1 text-sm font-bold text-slate-900">معاينة مساحة العمل لهذا الحساب</summary>
          {!isActive ? <p className="text-sm text-slate-600">الحساب موقوف.</p> : <>
            <p className="mb-2 text-xs text-slate-600">{selectedRole.nameAr} · {stations.find((station) => station.id === stationId)?.name || 'بلا محطة معيّنة'}. {canReadModulePolicy ? 'تشمل المعاينة إتاحة الوحدات وصلاحيات الدور والقسم والاستثناءات المدخلة.' : 'تعرض المعاينة صلاحيات الدور والقسم والاستثناءات المدخلة. قد تقيّد إعدادات الوحدات بعض الصفحات.'}</p>
            <ul className="divide-y divide-slate-100 text-xs">
              {SCREEN_GROUPS.map(({ label, navs }) => {
                const open = navs.filter(previewScreen);
                return open.length > 0 && <li key={label} className="py-2"><strong className="me-2">{label}</strong>{open.map(screenLabel).join('، ')}</li>;
              })}
            </ul>
          </>}
        </details>}

        {canSetStationScope && !isOwnAccount && (previewPermission('cg.air') || cgAirStationIds != null) && (
          <fieldset className="space-y-2 rounded-xl border border-slate-200 p-3">
            <legend className="px-1 text-sm font-semibold text-slate-900">محطات تشغيل الجرافيك</legend>
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" checked={cgAirStationIds != null} onChange={e => setCgAirStationIds(e.target.checked ? [] : null)} />
              حصر أوامر البث في محطات محددة
            </label>
            {cgAirStationIds != null && <div role="group" aria-label="وجهات البث المسموحة" className="flex flex-wrap gap-x-5">
              {stations.filter(s => cgScope.has(s.id) && managerScope.has(s.id)).map(s =>
                <label key={s.id} className="flex min-h-11 items-center gap-2 text-sm">
                  <input type="checkbox" checked={cgAirStationIds.includes(s.id)} onChange={() => setCgAirStationIds(toggle(cgAirStationIds, s.id))} />
                  {s.name}
                </label>)}
            </div>}
            <p aria-live="polite" className="text-xs text-slate-600">
              {cgAirStationIds == null ? 'حسب الصلاحيات الحالية.' : !cgAirStationIds.some(id => cgScope.has(id)) ? 'لن يتمكن الحساب من إرسال أوامر البث ما لم تختر محطة.' : 'يبقى التشغيل مشروطًا بإذن البث وتفعيل الجسر في المحطة.'}
              {' '}لا يتغيّر نطاق المشاهدة أو التحرير.
            </p>
          </fieldset>
        )}
        {isStationManager && (canSetStationScope || userToEdit?.stationScopeIds != null) && (
          <fieldset className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-4" disabled={!canSetStationScope}>
            <legend className="px-1 text-sm font-bold text-slate-900">نطاق الإشراف</legend>
            <label className="flex min-h-10 items-center gap-2 text-xs">
              <input type="checkbox" name="stationScope" aria-describedby="user-form-station-scope-hint"
                checked={stationScopeIds != null}
                onChange={event => setStationScopeIds(event.target.checked ? (stationScopeOptions.has(stationId) ? [stationId] : []) : null)} />
              محطات محددة فقط
            </label>
            <p id="user-form-station-scope-hint" className="text-xs text-slate-600">
              {stationScopeIds != null ? 'اختر كل محطة تريد الإشراف عليها. لا تُضاف الفروع أو روابط التعاون تلقائيًا.' : 'حسب المحطة وروابطها، كما هو معمول به الآن.'}
            </p>
            {stationScopeIds != null && <div role="group" aria-label="محطات الإشراف المحددة" className="flex flex-wrap gap-x-5">
              {stations.filter(station => stationScopeOptions.has(station.id)).map(station => (
                <label key={station.id} className="flex min-h-10 items-center gap-2 text-xs">
                  <input type="checkbox" checked={stationScopeIds.includes(station.id)} disabled={station.id === stationId}
                    onChange={() => setStationScopeIds(list => toggle(list ?? [], station.id))} />
                  {station.name}{station.id === stationId ? ' (محطة الحساب)' : ''}
                </label>
              ))}
            </div>}
            {errors.stationScope && <p role="alert" className="text-xs text-rose-700">{errors.stationScope}</p>}
          </fieldset>
        )}

        {isGeneralManager && (
          <fieldset className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-3" disabled={!canManageOverrides}>
            <legend className="px-1 text-xs font-bold text-slate-900">ما يتابعه المدير العام</legend>
            <p className="text-2xs text-slate-600">
              يتابع ويكلّف في المحطات والمجموعات المختارة (ومحطته إن كانت له محطة). بلا اختيار: محطته فقط، أو كل المحطات إن لم تكن له محطة.
              {!canManageOverrides && ' يغيّرها من يملك صلاحية إدارة الأدوار.'}
            </p>
            <div role="group" aria-label="المحطات التي يتابعها" className="flex flex-wrap gap-x-5 gap-y-1">
              {stations.map((station) => (
                <label key={station.id} className="flex items-center gap-2 min-h-11 sm:min-h-9 text-xs">
                  <input type="checkbox" checked={managedStationIds.includes(station.id)} onChange={() => setManagedStationIds((list) => toggle(list, station.id))} />
                  {station.name}
                </label>
              ))}
            </div>
            {stationGroups.length > 0 && (
              <div role="group" aria-label="مجموعات المحطات التي يتابعها" className="flex flex-wrap gap-x-5 gap-y-1 pt-2 border-t border-slate-200">
                {stationGroups.map((group) => (
                  <label key={group.id} className="flex items-center gap-2 min-h-11 sm:min-h-9 text-xs">
                    <input type="checkbox" checked={managedGroupIds.includes(group.id)} onChange={() => setManagedGroupIds((list) => toggle(list, group.id))} />
                    مجموعة {group.name} ({countLabel(group.stationIds.length, { one: 'محطة واحدة', two: 'محطتان', few: 'محطات', many: 'محطة', zero: 'بلا محطات' })})
                  </label>
                ))}
              </div>
            )}
          </fieldset>
        )}

        {/* Staff ID */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label htmlFor="user-form-modal-staff-id" className="block text-xs font-bold text-slate-700 mb-1.5">
              الرقم الوظيفي
            </label>
            <input id="user-form-modal-staff-id"
              type="text"
              value={staffId}
              onChange={(e) => setStaffId(e.target.value)}
              placeholder="EMP-001"
              className="w-full text-xs px-3 py-2 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-blue-500 font-mono"
            />
          </div>
        </div>

        {/* Avatar Preset Selector */}
        <div>
          <label htmlFor="user-form-modal-field-1" className="block text-xs font-bold text-slate-700 mb-2">
            الصورة الشخصية (رابط اختياري)
          </label>
          <div className="flex items-center gap-4">
            <Avatar src={avatarUrl} name={fullName} className="w-12 h-12 rounded-xl border border-slate-200 shrink-0" />
            <div className="flex-1">
              <div>
                <input id="user-form-modal-field-1"
                  type="text"
                  value={avatarUrl}
                  onChange={(e) => setAvatarUrl(e.target.value)}
                  placeholder="https://…"
                  dir="ltr"
                  className="w-full min-h-11 text-xs px-3 bg-white border border-slate-200 rounded-lg text-slate-700 placeholder-slate-400 focus:outline-none focus:border-blue-500 font-mono"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Bio / Description */}
        <div>
          <label htmlFor="user-form-modal-field-13" className="block text-xs font-bold text-slate-700 mb-1.5">
            نبذة مهنية وسجل التخصص التحريري
          </label>
          <textarea id="user-form-modal-field-13"
            rows={2}
            value={bio}
            onChange={(e) => setBio(e.target.value)}
            placeholder="اكتب نبذة مختصرة عن مسؤوليات وتخصص الموظف في شبكة الأخبار..."
            className="w-full text-xs p-3 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-blue-500 leading-relaxed"
          />
        </div>

        {/* Security & Active Toggles */}
        <div className="flex flex-wrap items-center justify-between gap-4 p-3 bg-slate-100/70 rounded-xl">
          {/* 2FA is enrolled by each user from their own account menu; admins can only reset it. */}
          <div className="flex items-center gap-2 text-xs font-bold text-slate-700">
            <KeyRound className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
            <span>التحقق بخطوتين:</span>
            <span className={twoFactorEnabled ? 'text-emerald-700' : 'text-slate-500'}>
              {twoFactorEnabled ? 'مفعّل' : 'غير مفعّل (يفعّله المستخدم من قائمة حسابه)'}
            </span>
          </div>

          <label className="flex items-center gap-2.5 cursor-pointer text-xs font-bold text-slate-700">
            <input
              type="checkbox"
              checked={isActive}
              disabled={isOwnAccount}
              onChange={(e) => setIsActive(e.target.checked)}
              className="w-4 h-4 rounded text-emerald-700 focus:ring-emerald-500 border-slate-300"
            />
            <span className={isActive ? 'text-emerald-700' : 'text-slate-500'}>
              الحساب نشط ومصرح له بالدخول للنظام
            </span>
          </label>
        </div>

        {canManageOverrides && (
          <WorkflowAccessFields
            roles={workflowRoles}
            delegations={workflowDelegations}
            onRolesChange={setWorkflowRoles}
            onDelegationsChange={setWorkflowDelegations}
            error={errors.workflowScope}
          />
        )}

        {canManageOverrides && <WorkLogPermissionFields value={customPermissions} onChange={setCustomPermissions}
          locked={role === 'SUPER_ADMIN'} can={previewPermission} />}
        {canManageOverrides && (
          <PermissionOverridesSection
            value={customPermissions}
            onChange={setCustomPermissions}
            rolePermissions={selectedRole?.permissions || []}
            allByRole={role === 'SUPER_ADMIN'}
            decisionFor={code => resolvePermission(subject, code, roles, departments)}
          />
        )}

        {(staleAccount || errors.overrides) && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-800">
          {staleAccount ? conflictMessage : errors.overrides}
        </p>}

        {/* Actions */}
        <div className="flex items-center gap-3 pt-3 border-t border-slate-200">
          <button
            type="submit"
            disabled={saving || staleAccount}
            className="min-h-11 px-5 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-bold rounded-lg transition-colors flex items-center gap-1.5"
          >
            <Check className="w-4 h-4" aria-hidden="true" />
            <span>{saving ? 'جارٍ الحفظ...' : userToEdit ? 'حفظ التعديلات' : 'تسجيل المستخدم'}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 px-4 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-sm font-bold rounded-lg transition-colors"
          >
            إلغاء
          </button>
        </div>
      </form>
    </FormPage>
  );
};

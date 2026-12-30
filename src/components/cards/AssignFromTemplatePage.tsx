import { UserNameSelect } from '../common/UserNameSelect';
import { GregorianDateField } from '../common/GregorianDateReadback';
import { FormSaveBar } from '../common/FormSaveBar';
import { TaskWritingField } from '../tasks/TaskWritingField';
import React, { useEffect, useMemo, useState } from 'react';
import { FormPage } from '../common/FormPage';
import { apiService } from '../../services/api';
import { notify } from '../../services/notify';
import { fromLocalInputValue, stationTimeZone } from '../../shared/dates';
import { cardKindError, cardKindName, stepAssigneeLabel, stepTypeName, stepTypesOf, type ProductionCard } from '../../shared/productionCards';
import { SearchableSelect } from '../common/SearchableSelect';
import { assignmentTemplate } from '../../shared/workflowPublication';
import { cardFromTemplate, defaultPick, ruleCandidates, RULE_KINDS, type WorkflowTemplate } from '../../shared/workflowTemplates';
import { departmentStationIds, departmentsAtStation, departmentsOf, findDepartmentId } from '../../shared/departments';
import { createDepartmentLabeler } from '../../services/departmentLabels';
import { stationName, stationsOf } from '../../shared/stations';
import { assignmentScope } from '../../shared/assignmentScope';
import { recommendAssignment, type AssignmentRecommendation } from '../../shared/assignmentRecommendations';
import { representativeTrackKind, workflowTrackOf } from '../../shared/workflowTracks';
import { findUserRole } from '../../shared/rbac';
import { RbacService } from '../../services/rbacService';
import { useLiveData } from '../../hooks/useLiveData';
import type { WorkReminderOptions } from '../../shared/workReminders';
import { WorkReminderFields } from '../common/WorkReminderFields';
import type { User } from '../../types';
import { INPUT, LABEL, cardCandidates, when } from './cardUi';
import { useConfirmedCardSave } from './useConfirmedCardSave';
import { CANCEL_CARD_CREATION, CardAssignmentNavigation, useCardAssignmentWizard, useCardFormClose } from './CardAssignmentWizard';

interface AssignFromTemplatePageProps {
  isOpen: boolean;
  guided?: boolean;
  onClose: () => void;
  /** Template chosen beforehand (from the templates tab); the manager can switch it here. */
  templateId?: string | null;
  currentUser: User;
  onCreated: (card: ProductionCard) => void;
}

const fromInput = (value: string) => (value ? fromLocalInputValue(value) : undefined);
const matchingReason: Record<AssignmentRecommendation['match'], string> = {
  person: 'محدّد في القالب', role: 'دوره مطابق للقالب', department: 'من القسم المطلوب',
  station: 'من محطة الخطوة', speciality: 'اختصاصه يناسب الخطوة',
};

/** «تكليف من قالب»: pick a workflow, fill in the details, resolve who does each step, preview, create. */
export const AssignFromTemplatePage: React.FC<AssignFromTemplatePageProps> = ({ isOpen, guided = false, onClose, templateId, currentUser, onCreated }) => {
  const wizard = useCardAssignmentWizard(isOpen && guided);
  const directoryRevision = useLiveData(isOpen ? ['users', 'roles', 'settings', 'roster', 'rosterPlans'] : [], isOpen ? 60_000 : 0);
  const settings = apiService.getSettings();
  const stations = stationsOf(settings);
  const departments = departmentsOf(settings);
  const labelDepartment = useMemo(createDepartmentLabeler, [isOpen, settings]);
  const stepTypes = stepTypesOf(settings);
  const templates = useMemo(() => (isOpen ? apiService.getWorkflowTemplates().flatMap(t => {
    const active = assignmentTemplate(t);
    return active && !cardKindError(active.kind, settings.cardKinds) ? [active] : [];
  }) : []), [isOpen, settings.cardKinds]);
  const initialTemplate = templates.find(template => template.id === templateId) ?? templates[0];
  const eligibility = useMemo(() => assignmentScope(currentUser, settings), [currentUser, settings]);
  const scope = eligibility.stations;
  // Managers hand work to colleagues in the stations they follow.
  const people = useMemo(() => (isOpen ? cardCandidates(user => !eligibility.errorFor(user)) : []), [isOpen, eligibility, directoryRevision]);
  const directory = useMemo(() => new Map(apiService.getUsers().map(user => [user.id, user])), [directoryRevision, isOpen]);
  const [chosen, setChosen] = useState('');
  const [title, setTitle] = useState('');
  const [brief, setBrief] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [reminderOptions, setReminderOptions] = useState<WorkReminderOptions>();
  const [airAt, setAirAt] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [stationId, setStationId] = useState('');
  const [urgent, setUrgent] = useState(false);
  const [manualPicks, setManualPicks] = useState<Record<string, string>>({});
  const { save, saving, error, status, reset, pending } = useConfirmedCardSave();
  const template: WorkflowTemplate | undefined = templates.find((t) => t.id === chosen);
  const isDirty = isOpen && !!chosen && (
    chosen !== initialTemplate?.id || !!title || !!brief || !!dueAt || !!airAt || !!reminderOptions ||
    ownerId !== currentUser.id || stationId !== (currentUser.stationId || '') ||
    urgent !== (initialTemplate?.priority === 'URGENT') || Object.keys(manualPicks).length > 0
  );
  const requestClose = useCardFormClose({ dirty: isDirty, saving, pending, queuedStatus: status, onClose });
  const selectTemplate = (id: string) => {
    setChosen(id);
    setUrgent(templates.find(t => t.id === id)?.priority === 'URGENT');
    setManualPicks({});
  };
  const availableDepartments = departmentsAtStation(stationId, departments).filter(d => {
    if (stationId) return scope.has(stationId);
    const pool = departmentStationIds(d, departments) ?? stations.map(s => s.id);
    return pool.length > 0 && pool.every(id => scope.has(id));
  });
  const picks = Object.fromEntries((template?.steps || []).map(step => {
    const pick = manualPicks[step.id] ?? defaultPick(step, people, stationId || undefined);
    if (pick.startsWith('d:') && !availableDepartments.some(d => d.id === pick.slice(2))) return [step.id, ''];
    if (pick.startsWith('s:') && !scope.has(pick.slice(2))) return [step.id, ''];
    return [step.id, pick];
  }));

  useEffect(() => {
    if (!isOpen) return;
    selectTemplate(initialTemplate?.id || '');
    setTitle('');
    setBrief('');
    setDueAt('');
    setReminderOptions(undefined);
    setAirAt('');
    setOwnerId(currentUser.id);
    setStationId(currentUser.stationId || '');
    reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, templateId]);

  const input = { title: title || template?.name || '', brief, dueAt: fromInput(dueAt), airAt: fromInput(airAt), ownerId: ownerId || undefined, stationId: stationId || undefined, priority: urgent ? ('URGENT' as const) : ('NORMAL' as const), picks };
  const appointment = input.airAt || input.dueAt;
  const now = Date.now();
  const at = appointment ? Date.parse(appointment) : Math.floor(now / 60_000) * 60_000;
  const zone = stationTimeZone(settings.defaultTimezone);
  const roster = useMemo(() => isOpen && zone && Number.isFinite(at) && RbacService.canUseModule(currentUser, 'planning')
    ? apiService.getDutyRoster(at) : [], [isOpen, zone, at, directoryRevision, currentUser]);
  const recommendationPool = useMemo(() => {
    const roles = RbacService.getRoleDefinitions();
    return people.flatMap(person => {
      const user = directory.get(person.id);
      if (!user || !RbacService.canUseModule(user, 'assignments')) return [];
      return [{
        id: person.id, name: person.name, stationId: user.stationId, departmentId: findDepartmentId(user, departments),
        role: user.role, effectiveRole: findUserRole(user, roles)?.roleCode, canManage: person.canManage, isActive: user.isActive,
        deletedAt: user.deletedAt, workflowRoles: user.workflowRoles, workflowDelegations: user.workflowDelegations,
      }];
    });
  }, [people, directory, departments, directoryRevision]);
  let previewSeq = 0;
  const preview = template ? cardFromTemplate(template, input, people, { cardId: 'preview', newStepId: () => `preview-${previewSeq++}` }) : null;
  const named = (card: ProductionCard) => ({ ...card, steps: card.steps.map((s) => ({ ...s, assigneeName: people.find((p) => p.id === s.assigneeId)?.name })) });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!template || (guided && wizard.step !== 2)) return;
    const saved = await save((id) => {
      let stepIndex = 0;
      const card = cardFromTemplate(template, { ...input, title }, people, {
        cardId: id,
        newStepId: () => `${id}-step-${stepIndex++}`,
      });
      return { ...card, reminderOptions };
    });
    if (saved) {
      notify({ type: 'success', message: saved.steps.some(step => !step.assigneeId && !step.departmentId && !step.stationId) ?
        'أُنشئ التكليف. بعض المهام تنتظر الإسناد.' : 'أُنشئ التكليف.' });
      onCreated(saved);
      onClose();
    }
  };

  return (
    <FormPage isOpen={isOpen} onClose={requestClose} closeLabel={CANCEL_CARD_CREATION} closeDisabled={saving} stickyHeader
      title={guided ? 'معالج التكليف · من قالب' : 'تكليف من قالب'} subtitle="اختر سير العمل ثم حدّد من ينفّذ كل مهمة" maxWidth="4xl">
      {templates.length === 0 ? (
        <p className="text-sm text-slate-600">لا قوالب نشطة. أنشئ قالباً من تبويب «القوالب» أولاً.</p>
      ) : (
        <form onSubmit={submit} className="space-y-5 text-xs">
          {guided && wizard.heading}
          <fieldset disabled={saving} className="min-w-0 space-y-5">
          <div className="space-y-5" hidden={guided && wizard.step !== 0}>
          <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3">
            <div>
              <label htmlFor="asg-template" className={LABEL}>القالب</label>
              <SearchableSelect id="asg-template" value={chosen} onChange={selectTemplate} className={INPUT}
                label="قوالب التكليفات" options={templates.map(t => ({ value: t.id, label: t.name + ' — ' + cardKindName(t.kind, settings.cardKinds) }))} />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="asg-title" className={LABEL}>عنوان التكليف *</label>
              <TaskWritingField label="العنوان" value={title} onChange={setTitle} maxLength={200}>
                <input id="asg-title" data-autofocus required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={template ? `مثال: ${template.name} — ${new Date().toLocaleDateString('ar')}` : ''} className={INPUT} />
              </TaskWritingField>
            </div>
          </div>
          {template?.description && <p className="text-slate-600">{template.description}</p>}
          <div>
            <label htmlFor="asg-brief" className={LABEL}>المطلوب إنجازه (اختياري)</label>
            <TaskWritingField label="الموجز" value={brief} onChange={setBrief} maxLength={5000}>
              <textarea id="asg-brief" rows={2} maxLength={5000} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder={template?.description || ''} className={INPUT} />
            </TaskWritingField>
          </div>
          </div>
          <div className="space-y-5" hidden={guided && wizard.step !== 1}>
          <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <label htmlFor="asg-due" className={LABEL}>موعد التسليم</label>
              <GregorianDateField id="asg-due" type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} className={INPUT} />
            </div>
            <div>
              <label htmlFor="asg-air" className={LABEL}>موعد البث</label>
              <GregorianDateField id="asg-air" type="datetime-local" value={airAt} onChange={(e) => setAirAt(e.target.value)} className={INPUT} />
            </div>
            <div>
              <label htmlFor="asg-owner" className={LABEL}>صاحب القرار</label>
              <UserNameSelect id="asg-owner" value={ownerId} onChange={(e) => setOwnerId(e.target.value)} className={INPUT}>
                {people.some((p) => p.id === currentUser.id) ? null : <option value={currentUser.id}>{currentUser.fullName}</option>}
                {people.map((p) => (
                  <option key={p.id} value={p.id}>{p.name} — {stationName(stations, p.stationId)}</option>
                ))}
              </UserNameSelect>
            </div>
            <div>
              <label htmlFor="asg-station" className={LABEL}>محطة الاقتراح والإسناد المفتوح</label>
              <select id="asg-station" aria-describedby="asg-station-help" value={stationId} onChange={(e) => setStationId(e.target.value)} className={INPUT}>
                <option value="">دون محطة محددة</option>
                {stations.filter((s) => scope.has(s.id)).map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </div>
          </div>
          <p id="asg-station-help" className="text-2xs text-slate-600">تحدّد هذه المحطة نطاق الاقتراحات، وقد تُستخدم للخطوات المفتوحة حسب القالب. إذا اخترت محطةً أو قسمًا داخل خطوة، فهي تحدّد من يمكنه استلامها. اختيار موظف بالاسم يتبع محطته وصلاحيات الإسناد.</p>
          <WorkReminderFields value={reminderOptions} onChange={setReminderOptions} />
          <label className="inline-flex items-center gap-2 font-bold text-slate-700 min-h-11">
            <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} />
            تكليف عاجل
          </label>

          {template && (
            <fieldset className="space-y-2">
              <legend className="font-bold text-slate-800 text-sm">من ينفّذ كل مهمة</legend>
              <p className="text-2xs text-slate-500">الاقتراح لا يغيّر اختيارك، وتُفحص الصلاحيات عند الحفظ. «متاحة للمحطة» أو «للقسم» يعني أن يستلمها أحد أفرادها.</p>
              <ol className="space-y-2">
                {template.steps.map((step, index) => {
                  const candidates = ruleCandidates(step, people, stationId || undefined);
                  const others = people.filter((p) => !candidates.some((c) => c.id === p.id));
                  const track = step.executionTrack || workflowTrackOf(template.kind);
                  const recommendations = stationId && apiService.cardActor({ kind: representativeTrackKind(track) }, false).canManage
                    ? recommendAssignment(step, recommendationPool, {
                      stations: scope, stationId, track, roster, zone, at, now,
                      canReceive: person => !eligibility.errorFor(directory.get(person.id)),
                      singleDepartmentStation: id => {
                        const department = departments.find(item => item.id === id && !item.archived);
                        const ids = department && departmentStationIds(department, departments);
                        return ids?.length === 1 ? ids[0] : undefined;
                      },
                    }).slice(0, 3) : [];
                  const resolved = preview?.steps[index];
                  const departmentId = step.rule.kind === 'DEPARTMENT' ? step.rule.departmentId : undefined;
                  const department = departments.find(d => d.id === departmentId);
                  return (
                    <li key={step.id} className="border border-slate-200 rounded-2xl bg-white p-3 grid grid-cols-1 sm:grid-cols-[1fr_1.4fr] gap-2 items-start">
                      <div>
                        <p className="font-bold text-slate-900 text-sm">{index + 1}. {stepTypeName(stepTypes, step.type)}</p>
                        {step.title && <p className="text-slate-600">{step.title}</p>}
                        <p className="text-2xs text-slate-500">
                          {RULE_KINDS.find((r) => r.id === step.rule.kind)?.name}
                          {department ? ` · ${labelDepartment(department)}` : step.rule.kind === 'STATION' ? ` · ${stationName(stations, step.rule.stationId)}` : ''}
                          {resolved?.dueAt ? ` — التسليم ${when(resolved.dueAt)}` : ''}
                        </p>
                      </div>
                      <div>
                        <label htmlFor={`asg-pick-${step.id}`} className="sr-only">منفّذ {stepTypeName(stepTypes, step.type)}</label>
                        <select id={`asg-pick-${step.id}`} value={picks[step.id] ?? ''} onChange={(e) => setManualPicks((p) => ({ ...p, [step.id]: e.target.value }))} className={INPUT}>
                          <option value="">ستبقى بانتظار الإسناد</option>
                          {candidates.length > 0 && (
                            <optgroup label="المطابقون للقاعدة">
                              {candidates.map((c) => (
                                <option key={c.id} value={c.id}>{c.name} — {stationName(stations, c.stationId)}</option>
                              ))}
                            </optgroup>
                          )}
                          <optgroup label="اتركها مفتوحة">
                            {department && availableDepartments.includes(department) && <option value={`d:${department.id}`}>متاحة لقسم {labelDepartment(department)}</option>}
                            {stations.filter((s) => scope.has(s.id)).map((s) => (
                              <option key={s.id} value={`s:${s.id}`}>متاحة لمحطة {s.name}</option>
                            ))}
                          </optgroup>
                          {others.length > 0 && (
                            <optgroup label="زملاء آخرون">
                              {others.map((c) => (
                                <option key={c.id} value={c.id}>{c.name} — {stationName(stations, c.stationId)}</option>
                              ))}
                            </optgroup>
                          )}
                        </select>
                        <section aria-label={'اقتراحات منفّذ الخطوة' + (template.steps.length > 1 ? ' ' + (index + 1) : '')}
                          className="mt-3 min-w-0 space-y-1 border-t border-slate-200 pt-2 text-xs text-slate-700">
                          <h3 className="font-semibold text-slate-900">اقتراحات منفّذ الخطوة</h3>
                          {stationId && <p>{appointment ? (input.airAt ? 'بحسب موعد البث: ' : 'بحسب موعد التسليم: ') + when(appointment) : 'بحسب الدوام الآن، حتى تحدّد موعدًا.'}</p>}
                          {!stationId ? <p>حدّد محطة لعرض اقتراحات منها.</p> : recommendations.length === 0
                            ? <p>لا اقتراح من بيانات الدور والمحطة المتاحة.</p>
                            : <ul className="space-y-1">
                              {recommendations.map(candidate => <li key={candidate.id} className="break-words">
                                <bdi className="font-semibold">{candidate.name}</bdi> · {stationName(stations, candidate.stationId)}
                                {' · '}{matchingReason[candidate.match]}{' · '}
                                {candidate.duty === 'unknown' ? 'الدوام غير معروف' : candidate.duty === 'on'
                                  ? (appointment ? 'على الدوام عند الموعد' : 'على الدوام الآن')
                                  : (appointment ? 'خارج الدوام عند الموعد' : 'خارج الدوام الآن')}
                              </li>)}
                            </ul>}
                        </section>
                      </div>
                    </li>
                  );
                })}
              </ol>
            </fieldset>
          )}
          </div>

          {(!guided || wizard.step === 2) && preview && (
            <section aria-label="معاينة التكليف" className="p-3 rounded-2xl border border-blue-200 bg-blue-50/50 space-y-1">
              <h3 className="font-bold text-slate-900 text-sm">معاينة: {title || 'تكليف بلا عنوان'}</h3>
              <ol className="list-decimal pr-5 space-y-0.5 text-slate-700">
                {named(preview).steps.map((s) => (
                  <li key={s.id}>
                    {stepTypeName(stepTypes, s.type)} — {stepAssigneeLabel(s, stations, labelDepartment)}
                    {s.dueAt ? ` — ${when(s.dueAt)}` : ''}
                  </li>
                ))}
              </ol>
            </section>
          )}

          {(!guided || wizard.step === 2) && preview?.steps.some(step => !step.assigneeId && !step.departmentId && !step.stationId) &&
            <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900">يمكن الحفظ الآن. المهام بلا إسناد تنتظر تحديد الجهة المنفذة.</p>}
          <FormSaveBar saving={saving} error={error || undefined} status={status || (!title.trim() ? 'أدخل عنوان التكليف للمتابعة.' : undefined)}>
            {guided && <CardAssignmentNavigation step={wizard.step} go={wizard.go} canContinue={!!template && !!title.trim()} />}
            {(!guided || wizard.step === 2) && <button type="submit" disabled={!template || !title.trim()} className="min-h-11 px-5 py-2 font-bold bg-blue-600 hover:bg-blue-700 text-white rounded-xl disabled:opacity-50">{saving ? 'جارٍ حفظ التكليف…' : 'إنشاء التكليف'}</button>}
          </FormSaveBar>
          </fieldset>
        </form>
      )}
    </FormPage>
  );
};

import { UserNameSelect } from '../common/UserNameSelect';
import { GregorianDateField } from '../common/GregorianDateReadback';
import { FormSaveBar } from '../common/FormSaveBar';
import { TaskWritingField } from '../tasks/TaskWritingField';
import { representativeTrackKind, WORKFLOW_TRACKS } from '../../shared/workflowTracks';
import { StepExecutionFields } from './StepExecutionFields';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { FormPage } from '../common/FormPage';
import { confirmDialog } from '../../services/dialogs';
import { apiService } from '../../services/api';
import { newId } from '../../shared/ids';
import { fromLocalInputValue, toLocalInputValue, tomorrowMorningInput } from '../../shared/dates';
import { cardKindOptions, CARD_STEP_PRESETS, COMPLEXITIES, MAX_CARD_STEPS, stepAssigneeLabel, stepTypeName, stepTypesOf, type CardKind, type CardLink, type CardStep, type CardTarget, type ProductionCard } from '../../shared/productionCards';
import { SearchableSelect } from '../common/SearchableSelect';
import { stationsOf } from '../../shared/stations';
import { departmentsAtStation, departmentsOf } from '../../shared/departments';
import { createDepartmentLabeler } from '../../services/departmentLabels';
import { assignmentScope } from '../../shared/assignmentScope';
import type { WorkReminderOptions } from '../../shared/workReminders';
import { WorkReminderFields } from '../common/WorkReminderFields';
import type { User } from '../../types';
import { INPUT, LABEL, useCardAssigneeDuty } from './cardUi';
import { useConfirmedCardSave } from './useConfirmedCardSave';
import { MessageOriginLabel } from '../messages/MessageOriginLabel';
import { CANCEL_CARD_CREATION, CardAssignmentNavigation, useCardAssignmentWizard, useCardFormClose } from './CardAssignmentWizard';

interface CardFormPageProps {
  isOpen: boolean;
  guided?: boolean;
  onClose: () => void;
  /** Card being edited; absent for a new card. */
  card?: ProductionCard | null;
  draft?: Pick<ProductionCard, 'title' | 'brief' | 'mediaIds' | 'messageOrigin'> & {
    id?: string;
    dueAt?: string;
    priority?: 'NORMAL' | 'URGENT';
    kind?: CardKind;
    links?: CardLink[];
  };
  users: User[];
  currentUser: User;
  onSaved: (card: ProductionCard, message: string) => void;
}

const localInput = (iso?: string) => (iso ? toLocalInputValue(iso) : '');
const fromInput = (value: string) => (value ? fromLocalInputValue(value) : undefined);

const targetOf = (step: CardStep) => {
  if (step.assigneeId) return `u:${step.assigneeId}`;
  if (step.departmentId) return `d:${step.departmentId}:${step.stationId || ''}`;
  return step.stationId ? `s:${step.stationId}` : '';
};

/** Creates a production card or edits its details, deadlines and steps (supervisors only). */
export const CardFormPage: React.FC<CardFormPageProps> = ({ isOpen, guided = false, onClose, card, draft, users, currentUser, onSaved }) => {
  const wizard = useCardAssignmentWizard(isOpen && guided);
  const duty = useCardAssigneeDuty(isOpen);
  const settings = apiService.getSettings();
  const stations = stationsOf(settings);
  const departments = departmentsOf(settings);
  const labelDepartment = useMemo(createDepartmentLabeler, [isOpen, users]);
  const stepTypes = stepTypesOf(settings);
  const [title, setTitle] = useState('');
  const [titleInvalid, setTitleInvalid] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<CardKind>('NEWS');
  const [brief, setBrief] = useState('');
  const [urgent, setUrgent] = useState(false);
  const [ownerId, setOwnerId] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [reminderOptions, setReminderOptions] = useState<WorkReminderOptions>();
  const [airAt, setAirAt] = useState('');
  const [steps, setSteps] = useState<CardStep[]>([]);
  const [links, setLinks] = useState<CardLink[]>([]);
  const [target, setTarget] = useState<CardTarget | undefined>();
  const baselineRef = useRef<string | null>(null);
  const { save, saving, error, status, reset, pending } = useConfirmedCardSave();

  const newStep = (type: string): CardStep => ({ id: newId('stp'), type, status: 'TODO', complexity: 1 });

  useEffect(() => {
    if (!isOpen) {
      baselineRef.current = null;
      return;
    }
    const nextTitle = card?.title || draft?.title || '';
    const defaultKind = (['NEWS', 'OPERATIONS', 'PROGRAM'] as const).find(k => apiService.cardActor({ kind: k }, false).canManage) || 'NEWS';
    const draftKind = draft?.kind && apiService.cardActor({ kind: draft.kind }, false).canManage ? draft.kind : undefined;
    const nextKind = card?.kind || draftKind || defaultKind;
    const nextTarget = card?.target;
    const nextBrief = card?.brief || draft?.brief || '';
    const nextUrgent = card ? card.priority === 'URGENT' : draft?.priority === 'URGENT';
    const nextOwnerId = card?.ownerId || currentUser.id;
    const nextDueAt = localInput(card?.dueAt || draft?.dueAt);
    const nextReminderOptions = card?.reminderOptions;
    const nextAirAt = localInput(card?.airAt);
    const nextSteps = card?.steps || CARD_STEP_PRESETS[1].types.filter((t) => stepTypes.some((x) => x.id === t)).map(newStep);
    const nextLinks = card?.links || draft?.links || [];
    setTitle(nextTitle);
    setTitleInvalid(false);
    setKind(nextKind);
    setTarget(nextTarget);
    setBrief(nextBrief);
    setUrgent(nextUrgent);
    setOwnerId(nextOwnerId);
    setDueAt(nextDueAt);
    setReminderOptions(nextReminderOptions);
    setAirAt(nextAirAt);
    setSteps(nextSteps);
    setLinks(nextLinks);
    baselineRef.current = JSON.stringify({
      title: nextTitle,
      kind: nextKind,
      target: nextTarget,
      brief: nextBrief,
      urgent: nextUrgent,
      ownerId: nextOwnerId,
      dueAt: nextDueAt,
      reminderOptions: nextReminderOptions,
      airAt: nextAirAt,
      steps: nextSteps,
      links: nextLinks,
    });
    reset();
    // The form is filled once when it opens; later edits belong to the user.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, card?.id]);

  const currentSnapshot = useMemo(
    () =>
      JSON.stringify({
        title,
        kind,
        target,
        brief,
        urgent,
        ownerId,
        dueAt,
        reminderOptions,
        airAt,
        steps,
        links,
      }),
    [title, kind, target, brief, urgent, ownerId, dueAt, reminderOptions, airAt, steps, links]
  );
  const isDirty = isOpen && baselineRef.current !== null && currentSnapshot !== baselineRef.current;
  const requestClose = useCardFormClose({ dirty: isDirty, saving, pending, queuedStatus: status, onClose });

  // Supervisors distribute work inside the stations they follow.
  const eligibility = useMemo(() => assignmentScope(currentUser, settings), [currentUser, settings]);
  const scope = eligibility.stations;
  const people = useMemo(() => users.filter(u => !eligibility.errorFor(u)), [users, eligibility]);
  const groups = useMemo(
    () => [
      ...stations.filter((s) => scope.has(s.id)).map((s) => ({
        station: s, members: people.filter((u) => u.stationId === s.id),
        pools: departmentsAtStation(s.id, departments).map(d => ({ id: d.id, label: labelDepartment(d) })),
      })),
      { station: null, members: people.filter((u) => !stations.some((s) => s.id === u.stationId)), pools: [] },
    ],
    [stations, scope, people, departments, labelDepartment]
  );

  // Newsroom records the card can produce: stories still being worked on and upcoming episodes.
  const records = useMemo(() => {
    if (!isOpen) return { news: [], episodes: [] };
    const news = apiService.getNews().filter((n) => !n.deletedAt && !['PUBLISHED', 'ARCHIVED', 'REJECTED', 'UNPUBLISHED'].includes(n.status)).slice(0, 80);
    const episodes = apiService.getEpisodes().filter((e) => !e.deletedAt && !['BROADCASTED', 'ARCHIVED', 'CANCELLED'].includes(e.status)).slice(0, 80);
    return { news, episodes };
  }, [isOpen]);
  const pickTarget = (value: string) => {
    const [recordKind, id] = [value.slice(0, value.indexOf(':')), value.slice(value.indexOf(':') + 1)];
    if (recordKind === 'news') setTarget({ kind: 'news', id, title: records.news.find((n) => n.id === id)?.title || target?.title || '' });
    else if (recordKind === 'episode') setTarget({ kind: 'episode', id, title: records.episodes.find((e) => e.id === id)?.title || target?.title || '' });
    else setTarget(recordKind === 'bulletin' ? card?.target : undefined);
  };

  const patchStep = (id: string, changes: Partial<CardStep>) => setSteps((list) => list.map((s) => (s.id === id ? { ...s, ...changes } : s)));
  const moveStep = (index: number, by: number) =>
    setSteps((list) => {
      const next = [...list];
      const [step] = next.splice(index, 1);
      next.splice(index + by, 0, step);
      return next;
    });
  const setDeadlineInHours = (hours: number) => {
    setDueAt(toLocalInputValue(new Date(Date.now() + hours * 60 * 60 * 1000)));
  };
  const setTomorrowDeadline = () => {
    setDueAt(tomorrowMorningInput());
  };
  const setStepTarget = (id: string, value: string) => {
    const kind = value.slice(0, 1);
    const targetId = value.slice(2);
    const [department, station] = targetId.split(':');
    patchStep(id, {
      assigneeId: kind === 'u' ? targetId : undefined,
      assigneeName: undefined,
      departmentId: kind === 'd' ? department : undefined,
      stationId: kind === 's' ? targetId : kind === 'd' ? station || undefined : undefined,
    });
  };

  const showMissingTitle = () => {
    setTitleInvalid(true);
    titleRef.current?.focus();
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (guided && wizard.step !== 2) return;
    if (!title.trim()) {
      if (guided) wizard.go(0);
      showMissingTitle();
      return;
    }
    if (card) {
      const changes = [];
      if (title.trim() !== card.title.trim()) changes.push(`تغيير العنوان إلى «${title.trim()}».`);
      if ((card.ownerId || '') !== ownerId) changes.push('تغيير المسؤول عن التكليف.');
      if (card.steps.some(previous => steps.some(step => step.id === previous.id && targetOf(step) !== targetOf(previous)))) {
        changes.push('نقل خطوة أو أكثر إلى وجهة إسناد جديدة.');
      }
      if (changes.length && !await confirmDialog({ title: 'تأكيد تعديل التكليف', message: changes.join(' '), confirmLabel: 'حفظ التعديل' })) return;
    }
    const saved = await save((id) => ({
        ...(card || { id: draft?.id ?? id, status: 'OPEN' as const, log: [] }),
        ...(draft && !card ? { mediaIds: draft.mediaIds, messageOrigin: draft.messageOrigin } : {}),
        title: title.trim(),
        kind,
        brief: brief.trim() || undefined,
        priority: urgent ? 'URGENT' : 'NORMAL',
        ownerId: ownerId || undefined,
        dueAt: fromInput(dueAt),
        reminderOptions,
        airAt: fromInput(airAt),
        target,
        steps,
        links: links.map((l) => ({ label: l.label.trim(), url: l.url.trim() })).filter((l) => l.url),
    }));
    if (saved) {
      const needsAssignment = saved.steps.some(step => !targetOf(step));
      onSaved(saved, card ? 'حُفظ التكليف' : needsAssignment
        ? 'أُنشئ التكليف. بعض المهام تنتظر الإسناد.'
        : 'أُنشئ التكليف.');
      onClose();
    }
  };

  return (
    <FormPage isOpen={isOpen} onClose={requestClose} closeLabel={card ? undefined : CANCEL_CARD_CREATION}
      closeDisabled={saving} stickyHeader={!card} title={guided ? 'معالج التكليف · الوضع الحر' : card ? 'تعديل التكليف' : 'تكليف حر جديد'}
      subtitle="تكليف واحد يرافق المادة بين المحطات والأقسام" maxWidth="4xl">
      <form onSubmit={submit} className="space-y-5 text-xs">
        <MessageOriginLabel origin={card?.messageOrigin || draft?.messageOrigin} />
        {guided && wizard.heading}
        <fieldset disabled={saving} className="min-w-0 space-y-5">
        <div className="space-y-5" hidden={guided && wizard.step !== 0}>
        <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label htmlFor="card-title" className={LABEL}>عنوان المادة *</label>
            <TaskWritingField label="العنوان" value={title} onChange={setTitle} maxLength={200}>
              <input
                id="card-title" ref={titleRef} data-autofocus required maxLength={200} value={title}
                aria-invalid={titleInvalid || undefined}
                aria-describedby={titleInvalid ? 'card-title-error' : undefined}
                onInvalid={(event) => { event.preventDefault(); showMissingTitle(); }}
                onChange={(event) => {
                  setTitle(event.target.value);
                  if (event.target.value.trim()) setTitleInvalid(false);
                }}
                placeholder="مثال: شهادة مصوّرة من مخيم جباليا"
                className={`${INPUT} aria-invalid:border-rose-600`}
              />
            </TaskWritingField>
            {titleInvalid && <p id="card-title-error" role="alert" className="mt-1 text-xs font-semibold text-rose-700">أدخل عنوان التكليف.</p>}
          </div>
          <div>
            <label htmlFor="card-kind" className={LABEL}>نوع المادة</label>
            <SearchableSelect id="card-kind" label="أنواع الأخبار والمواد" value={kind} onChange={setKind}
              options={cardKindOptions(settings.cardKinds, card?.kind)} className={INPUT} />
          </div>
        </div>

        <div>
          <label htmlFor="card-target" className={LABEL}>المادة في غرفة الأخبار (اختياري)</label>
          <select id="card-target" value={target ? `${target.kind}:${target.id}` : ''} onChange={(e) => pickTarget(e.target.value)} className={INPUT}>
            <option value="">غير مرتبطة بخبر أو حلقة</option>
            {target && target.kind !== 'bulletin' && !(target.kind === 'news' ? records.news : records.episodes).some((r) => r.id === target.id) && <option value={`${target.kind}:${target.id}`}>{target.title}</option>}
            {target?.kind === 'bulletin' && <option value={`bulletin:${target.id}`}>{target.title}</option>}
            {records.news.length > 0 && (
              <optgroup label="أخبار قيد العمل">
                {records.news.map((n) => (
                  <option key={n.id} value={`news:${n.id}`}>{n.title || 'خبر بلا عنوان'}</option>
                ))}
              </optgroup>
            )}
            {records.episodes.length > 0 && (
              <optgroup label="حلقات قادمة">
                {records.episodes.map((e) => (
                  <option key={e.id} value={`episode:${e.id}`}>{e.programName ? `${e.programName} — ` : ''}{e.title}</option>
                ))}
              </optgroup>
            )}
          </select>
        </div>

        <div>
          <label htmlFor="card-brief" className={LABEL}>المطلوب إنجازه</label>
          <TaskWritingField label="الموجز" value={brief} onChange={setBrief} maxLength={5000}>
            <textarea id="card-brief" rows={3} maxLength={5000} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder="ما الذي نريده من هذه المادة؟ الزاوية، المدة، المصادر المطلوبة…" className={INPUT} />
          </TaskWritingField>
        </div>
        </div>

        <div className="space-y-5" hidden={guided && wizard.step !== 1}>
        <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
          <div>
            <label htmlFor="card-due" className={LABEL}>موعد التسليم</label>
            <GregorianDateField id="card-due" type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} className={INPUT} />
            <div className="mt-1 flex flex-wrap gap-1" aria-label="اختصارات موعد التسليم">
              <button type="button" onClick={() => setDeadlineInHours(2)} className="min-h-9 rounded-lg border border-slate-200 px-2 text-xs font-semibold text-blue-700 hover:bg-blue-50">+2س</button>
              <button type="button" onClick={() => setDeadlineInHours(6)} className="min-h-9 rounded-lg border border-slate-200 px-2 text-xs font-semibold text-blue-700 hover:bg-blue-50">+6س</button>
              <button type="button" onClick={setTomorrowDeadline} className="min-h-9 rounded-lg border border-slate-200 px-2 text-xs font-semibold text-blue-700 hover:bg-blue-50">غداً 9:00</button>
            </div>
          </div>
          <div>
            <label htmlFor="card-air" className={LABEL}>موعد البث</label>
            <GregorianDateField id="card-air" type="datetime-local" value={airAt} onChange={(e) => setAirAt(e.target.value)} className={INPUT} />
          </div>
          <div>
            <label htmlFor="card-owner" className={LABEL}>صاحب القرار عند التعطل</label>
            <UserNameSelect id="card-owner" value={ownerId} onChange={(e) => setOwnerId(e.target.value)} className={INPUT}>
              {card?.ownerId && !people.some(user => user.id === card.ownerId) && <option value={card.ownerId}>{card.ownerName || 'صاحب القرار الحالي'}</option>}
              {people.map((u) => (
                <option key={u.id} value={u.id}>{u.fullName}</option>
              ))}
            </UserNameSelect>
          </div>
          <label className="flex items-center gap-2 font-bold text-slate-700 lg:mt-6 min-h-11">
            <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} />
            مادة عاجلة
          </label>
        </div>

        <WorkReminderFields value={reminderOptions} onChange={setReminderOptions} />
        <fieldset className="space-y-2">
          <legend className="font-bold text-slate-800 text-sm">مهام التكليف بالترتيب</legend>
          <p className="text-2xs text-slate-500">اختر زميلاً أو اترك المهمة لأحد أفراد القسم أو المحطة. عند إنجازها يصل تنبيه لصاحب المهمة التالية مع ملاحظة التسليم.</p>
          {!card && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-slate-500">ابدأ من مسار جاهز:</span>
              {CARD_STEP_PRESETS.map((preset) => (
                <button key={preset.id} type="button" onClick={() => setSteps(preset.types.filter((t) => stepTypes.some((x) => x.id === t)).map(newStep))} className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white font-bold text-slate-700 hover:bg-slate-50">
                  {preset.name}
                </button>
              ))}
            </div>
          )}

          <ol className="space-y-2">
            {steps.map((step, index) => (
              <li key={step.id} className="border border-slate-200 rounded-2xl bg-white p-3 space-y-2">
                <div className="flex items-center gap-2">
                  <span className="w-6 h-6 shrink-0 rounded-full bg-slate-100 text-slate-700 font-bold flex items-center justify-center tabular-nums">{index + 1}</span>
                  <select aria-label={`نوع المهمة ${index + 1}`} value={step.type} onChange={(e) => patchStep(step.id, { type: e.target.value })} className={`${INPUT} font-bold`}>
                    {!stepTypes.some((t) => t.id === step.type) && <option value={step.type}>مهمة (نوع محذوف)</option>}
                    {stepTypes.map((t) => (
                      <option key={t.id} value={t.id}>{t.name}</option>
                    ))}
                  </select>
                  <button type="button" disabled={index === 0} onClick={() => moveStep(index, -1)} aria-label="تقديم المهمة" className="p-2 rounded-lg border border-slate-200 text-slate-600 disabled:opacity-40"><ArrowUp className="w-4 h-4" /></button>
                  <button type="button" disabled={index === steps.length - 1} onClick={() => moveStep(index, 1)} aria-label="تأخير المهمة" className="p-2 rounded-lg border border-slate-200 text-slate-600 disabled:opacity-40"><ArrowDown className="w-4 h-4" /></button>
                  <button type="button" onClick={async () => {
                    if (card?.steps.some(previous => previous.id === step.id) && !await confirmDialog({
                      title: 'حذف خطوة التكليف', message: 'إزالة الخطوة وعلاقاتها بالخطوات الأخرى عند الحفظ؟', confirmLabel: 'إزالة الخطوة', danger: true,
                    })) return;
                    setSteps(list => list.filter(s => s.id !== step.id).map(s => ({ ...s, dependencies: s.dependencies?.filter(dep => dep.stepId !== step.id) })));
                  }} aria-label="حذف المهمة" className="p-2 rounded-lg border border-rose-200 text-rose-700"><Trash2 className="w-4 h-4" /></button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
                  <div className="lg:col-span-2">
                    <label htmlFor={`step-to-${step.id}`} className={LABEL}>المكلف</label>
                    <UserNameSelect id={`step-to-${step.id}`} value={targetOf(step)} onChange={(e) => setStepTarget(step.id, e.target.value)} className={INPUT}>
                      <option value="">ستبقى بانتظار الإسناد</option>
                      {step.assigneeId && !people.some((u) => u.id === step.assigneeId) && <option value={`u:${step.assigneeId}`}>{step.assigneeName || 'زميل'}</option>}
                      {!step.assigneeId && step.departmentId && (!step.stationId || !scope.has(step.stationId) || !departmentsAtStation(step.stationId, departments).some(d => d.id === step.departmentId)) && (
                        <option value={targetOf(step)}>{departments.find(d => d.id === step.departmentId)?.name || 'القسم الحالي'} — {stations.find(s => s.id === step.stationId)?.name || 'كل المحطات'}</option>
                      )}
                      {groups.map(({ station, members, pools }) =>
                        station ? (
                          <optgroup key={station.id} label={`محطة ${station.name}`}>
                            <option value={`s:${station.id}`}>أي زميل في {station.name}</option>
                            {pools.map(d => (
                              <option key={`dept-${d.id}`} value={`d:${d.id}:${station.id}`}>قسم {d.label}</option>
                            ))}
                            {members.map((u) => (
                              <option key={u.id} value={`u:${u.id}`}>{u.fullName} — {u.jobTitle} · {duty(u.id)}</option>
                            ))}
                          </optgroup>
                        ) : members.length ? (
                          <optgroup key="none" label="بدون محطة">
                            {members.map((u) => (
                              <option key={u.id} value={`u:${u.id}`}>{u.fullName} — {u.jobTitle} · {duty(u.id)}</option>
                            ))}
                          </optgroup>
                        ) : null
                      )}
                    </UserNameSelect>
                    {step.assigneeId && duty(step.assigneeId) === 'خارج الدوام' &&
                      <p className="mt-1 text-xs text-amber-800">هذا الموظف خارج الدوام حاليًا. يمكنك إسناد التكليف إليه.</p>}
                  </div>
                  <div>
                    <label htmlFor={`step-due-${step.id}`} className={LABEL}>التسليم</label>
                    <GregorianDateField id={`step-due-${step.id}`} type="datetime-local" value={localInput(step.dueAt)} onChange={(e) => patchStep(step.id, { dueAt: fromInput(e.target.value) })} className={INPUT} />
                  </div>
                  <StepExecutionFields step={step} tracks={WORKFLOW_TRACKS.filter(track => apiService.cardActor({ kind: representativeTrackKind(track) }, false).canManage)} choices={steps.map(item => ({ id: item.id, label: item.title || stepTypes.find(type => type.id === item.type)?.name || item.type }))} onChange={changes => patchStep(step.id, changes)} />
                  <div>
                    <label htmlFor={`step-reviewer-${step.id}`} className={LABEL}>مراجع الخطوة</label>
                    <UserNameSelect id={`step-reviewer-${step.id}`} value={step.reviewerId || ''} onChange={event => patchStep(step.id, { reviewerId: event.target.value || undefined })} className={INPUT}>
                      <option value="">بلا مراجعة مستقلة</option>
                      {step.reviewerId && !people.some(person => person.id === step.reviewerId) && <option value={step.reviewerId}>{step.reviewerName || 'المراجع الحالي'}</option>}
                      {people.map(person => <option key={person.id} value={person.id}>{person.fullName}</option>)}
                    </UserNameSelect>
                    <label htmlFor={`step-cx-${step.id}`} className={`${LABEL} mt-3`}>التعقيد</label>
                    <select id={`step-cx-${step.id}`} value={step.complexity} onChange={(e) => patchStep(step.id, { complexity: Number(e.target.value) as 1 | 2 | 3 })} className={INPUT}>
                      {COMPLEXITIES.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor={`step-est-${step.id}`} className={LABEL}>الوقت المقدر (دقيقة)</label>
                    <input id={`step-est-${step.id}`} type="number" min={0} max={100000} inputMode="numeric" value={step.estimateMinutes ?? ''} onChange={(e) => {
                      const raw = e.target.value;
                      const minutes = raw === '' ? undefined : Number(raw);
                      patchStep(step.id, { estimateMinutes: minutes === undefined ? undefined : Number.isFinite(minutes) ? Math.max(0, Math.round(minutes)) : undefined });
                    }} className={INPUT} />
                  </div>
                </div>
                <div>
                  <label htmlFor={`step-title-${step.id}`} className={LABEL}>تفصيل المهمة (اختياري)</label>
                  <input id={`step-title-${step.id}`} maxLength={200} value={step.title || ''} onChange={(e) => patchStep(step.id, { title: e.target.value })} placeholder="مثال: مقابلة مع شاهد العيان وصور للموقع" className={INPUT} />
                </div>
              </li>
            ))}
          </ol>
          {steps.length < MAX_CARD_STEPS && (
            <button type="button" onClick={() => setSteps((list) => [...list, newStep(stepTypes[0].id)])} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-dashed border-slate-300 font-bold text-slate-700 hover:bg-slate-50">
              <Plus className="w-4 h-4" />
              إضافة مهمة
            </button>
          )}
        </fieldset>

        <fieldset className="space-y-2">
          <legend className="font-bold text-slate-800 text-sm">روابط الصور والمقابلات</legend>
          {links.map((link, index) => (
            <div key={index} className="grid grid-cols-1 sm:grid-cols-[1fr_2fr_auto] gap-2">
              <input aria-label={`وصف الرابط ${index + 1}`} maxLength={160} value={link.label} onChange={(e) => setLinks((list) => list.map((l, i) => (i === index ? { ...l, label: e.target.value } : l)))} placeholder="الوصف: مقابلة الشاهد" className={INPUT} />
              <input aria-label={`عنوان الرابط ${index + 1}`} type="url" dir="ltr" value={link.url} onChange={(e) => setLinks((list) => list.map((l, i) => (i === index ? { ...l, url: e.target.value } : l)))} placeholder="https://" className={INPUT} />
              <button type="button" onClick={async () => {
                if (card?.links?.some(previous => previous.url === links[index]?.url) && !await confirmDialog({
                  title: 'إزالة رابط التكليف', message: 'إزالة هذا الرابط من التكليف عند الحفظ؟', confirmLabel: 'إزالة الرابط', danger: true,
                })) return;
                setLinks(list => list.filter((_, i) => i !== index));
              }} aria-label="حذف الرابط" className="p-2 rounded-lg border border-rose-200 text-rose-700 justify-self-start"><Trash2 className="w-4 h-4" /></button>
            </div>
          ))}
          <button type="button" onClick={() => setLinks((list) => [...list, { label: '', url: '' }])} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-dashed border-slate-300 font-bold text-slate-700 hover:bg-slate-50">
            <Plus className="w-4 h-4" />
            إضافة رابط
          </button>
        </fieldset>
        </div>

        {guided && wizard.step === 2 && <section aria-label="معاينة التكليف" className="space-y-2 rounded-xl border border-slate-200 p-3 text-sm">
          <p dir="auto" className="font-bold [overflow-wrap:anywhere]">{title}</p>
          {target && <p dir="auto" className="[overflow-wrap:anywhere]">{target.title}</p>}
          {dueAt && <p>التسليم <bdi>{new Date(dueAt).toLocaleString('ar')}</bdi></p>}
          <ol className="list-decimal space-y-1 ps-5">
            {steps.map(step => <li key={step.id} className="[overflow-wrap:anywhere]">
              <bdi>{step.title || stepTypeName(stepTypes, step.type)}</bdi> · {stepAssigneeLabel({ ...step, assigneeName: people.find(person => person.id === step.assigneeId)?.fullName }, stations, labelDepartment)}
            </li>)}
          </ol>
        </section>}
        {(!guided || wizard.step === 2) && steps.some(step => !step.assigneeId && !step.departmentId && !step.stationId) &&
          <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900">يمكن الحفظ الآن. تبقى المهام بلا إسناد في الانتظار إلى أن تحدد موظفًا أو قسمًا أو محطة.</p>}
        <FormSaveBar saving={saving} error={error || undefined} status={status || (!title.trim() && !titleInvalid ? 'أدخل عنوان التكليف للمتابعة.' : undefined)}>
          {card && <button type="button" disabled={saving} onClick={() => void requestClose()}
            className="min-h-11 px-3 py-2 text-slate-600 hover:bg-slate-100 rounded-lg">إلغاء</button>}
          {guided && <CardAssignmentNavigation step={wizard.step} go={wizard.go} canContinue={!!title.trim()} />}
          {(!guided || wizard.step === 2) && <button type="submit" className="min-h-11 px-5 py-2 font-bold bg-blue-600 hover:bg-blue-700 text-white rounded-xl disabled:opacity-50">{saving ? 'جارٍ حفظ التكليف…' : card ? 'حفظ التكليف' : 'إنشاء التكليف'}</button>}
        </FormSaveBar>
        </fieldset>
      </form>
    </FormPage>
  );
};

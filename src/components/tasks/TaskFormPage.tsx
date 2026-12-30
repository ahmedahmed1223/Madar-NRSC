import { useCandidateAvailability } from '../../hooks/useEmployeeAvailability';
import { UserNameSelect } from '../common/UserNameSelect';
import { GregorianDateField } from '../common/GregorianDateReadback';
import { assignmentLocationLabels } from '../../shared/assignmentLocation';
import { DraftTextInsertion } from '../editor/DraftTextInsertion';
import { isLockActive, lockIdFor } from '../../shared/collections';
import { useEditLock } from '../../hooks/useNewsEditLock';
import { EditLeaseNotice } from '../common/EditLeaseNotice';
import { FormSaveBar } from '../common/FormSaveBar';
import { taskAssigneeId } from '../../shared/assignedWork';
import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { FormPage } from '../common/FormPage';
import { CgWorkStatusControl } from './CgWorkStatusControl';
import { TaskScheduleFields } from './TaskScheduleFields';
import { WorkReminderFields } from '../common/WorkReminderFields';
import { BLOCKED_REASON_LIMIT, INITIAL_STATUS_OPTIONS } from './taskUiHelpers';
import { useFormDraft } from '../../hooks/useFormDraft';
import { useFieldIssues } from '../../hooks/useFieldIssues';
import { confirmUnsavedDiscard } from '../../hooks/useUnsavedChangesGuard';
import { TaskCustomFieldInput } from './TaskCustomFieldInput';
import { TaskWritingField } from './TaskWritingField';
import { TaskTemplatePicker } from './TaskTemplatePicker';
import { AssignmentReferencePicker, AssignmentReview, AssignmentStepHeading, type AssignmentStep } from './TaskAssignmentWizard';
import type { AssignmentReference } from '../../services/taskAssignmentReferences';
import { confirmDialog } from '../../services/dialogs';
import { dataStore } from '../../services/dataStore';
import { apiService } from '../../services/api';
import type { MessageTaskOrigin } from '../../services/messageWorkspace';
import { formatAssigneeOptionLabel, relatedTaskPath, type AssigneeLoadInfo } from '../../services/taskBoard';
import { navigateTo } from '../../services/uiEvents';
import { fromLocalInputValue, toLocalInputValue } from '../../shared/dates';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { priorityLabel } from '../../shared/labels';
import type { Department } from '../../shared/departments';
import { newId } from '../../shared/ids';
import {
  applicableCustomFields,
  customFieldsValueError,
  type TaskCategoryDef,
  type TaskChecklistItem,
  type TaskCustomFieldDef,
  type TaskCustomFieldValue,
  type TaskTemplateDef,
} from '../../shared/taskCustomization';
import { TASK_HISTORY_REASON_LIMIT } from '../../shared/taskTimeline';
import { isTaskClosed, normalizeTaskStatus, type TaskWorkflowRules } from '../../shared/taskWorkflow';
import type { WorkReminderOptions } from '../../shared/workReminders';
import type { EditorialTask, NewsPriority, TaskStatus, User } from '../../types';

export interface TaskFormPageProps {
  isOpen: boolean;
  editingTask: EditorialTask | null;
  messageOrigin: MessageTaskOrigin | null;
  guidedAssignment?: boolean;
  suggestedAssignee?: string;
  workFocusId?: string | null;
  assignmentOrigin?: AssignmentReference | null;
  onClose: () => void;
  onDelegated?: (id: string) => void;
  currentUser: User;
  canAssign: boolean;
  canCreateOwn: boolean;
  canCreateTask: boolean;
  canManage: (task: EditorialTask) => boolean;
  optionsFor: (task: EditorialTask, includeCurrent?: boolean) => { value: TaskStatus; label: string }[];
  allUsers: User[];
  assignableUsers: User[];
  assigneeLoadMap: Map<string, AssigneeLoadInfo>;
  teamIds: Set<string> | null;
  actorDeptId?: string;
  activeDepartments: Department[];
  activeCategories: TaskCategoryDef[];
  templates: TaskTemplateDef[];
  customFields: TaskCustomFieldDef[];
  workflow?: TaskWorkflowRules;
  now: number;
  onSaveTask: (task: Partial<EditorialTask>) => boolean | void | Promise<boolean | void>;
}

const TaskFormBody: React.FC<TaskFormPageProps> = ({
  isOpen,
  editingTask,
  messageOrigin,
  guidedAssignment,
  suggestedAssignee,
  workFocusId,
  assignmentOrigin,
  onClose,
  onDelegated,
  currentUser,
  canAssign,
  canCreateOwn,
  canCreateTask,
  canManage,
  optionsFor,
  allUsers,
  assignableUsers,
  assigneeLoadMap,
  teamIds,
  actorDeptId,
  activeDepartments,
  activeCategories,
  templates,
  customFields,
  workflow,
  now,
  onSaveTask,
}) => {
  const bridgeManaged = Boolean(editingTask?.cgOrigin);
  const initialStatus = normalizeTaskStatus(editingTask?.status);
  // A blank value means the user chose the department pool. Keep it distinct
  // from not having picked an eligible person or pool yet.
  const availability=useCandidateAvailability(currentUser.id,isOpen&&canAssign);
  const defaultAssigneeId: string | null = editingTask
    ? taskAssigneeId(editingTask) || ''
    : suggestedAssignee&&canAssign&&assignableUsers.some(u=>u.id===suggestedAssignee) ? suggestedAssignee
    : canCreateOwn || assignableUsers.some(user => user.id === currentUser.id) ? currentUser.id : null;

  const [title, setTitle] = useState(() => editingTask?.title ?? messageOrigin?.suggestedTitle ?? assignmentOrigin?.proposal?.title ?? assignmentOrigin?.title ?? '');
  const [description, setDescription] = useState(() => editingTask?.description ?? assignmentOrigin?.proposal?.detail ?? '');
  const [priority, setPriority] = useState<NewsPriority>(() => editingTask?.priority || 'NORMAL');
  const [categoryId, setCategoryId] = useState(() => editingTask ? (editingTask.categoryId || '') : (activeCategories[0]?.id || ''));
  const [departmentId, setDepartmentId] = useState(() => editingTask ? (editingTask.departmentId || '') : (actorDeptId || ''));
  const [dueDate, setDueDate] = useState(() =>
    editingTask ? (editingTask.dueDate ? toLocalInputValue(editingTask.dueDate) : '') : toLocalInputValue(new Date(Date.now() + 86400000)),
  );
  const [recurrence, setRecurrence] = useState<EditorialTask['recurrence']>(() => editingTask?.recurrence);
  const [dependsOnTaskIds, setDependsOnTaskIds] = useState<string[]>(() => editingTask?.dependsOnTaskIds || []);
  const [reminderOptions, setReminderOptions] = useState<WorkReminderOptions | undefined>(() => editingTask?.reminderOptions);
  const [assigneeId, setAssigneeId] = useState(defaultAssigneeId);
  const [draftStatus, setStatus] = useState<TaskStatus>(initialStatus);
  const status = bridgeManaged ? initialStatus : draftStatus;
  const enteringCompletion = (status === 'IN_REVIEW' || status === 'COMPLETED') && (!editingTask || initialStatus !== status);
  const [historyReason, setHistoryReason] = useState('');
  const [blockedReason, setBlockedReason] = useState(() => editingTask?.blockedReason || '');
  const [estimate, setEstimate] = useState(String(editingTask?.estimateMinutes || ''));
  const [blockerOwner, setBlockerOwner] = useState(editingTask?.blockerOwnerId || '');
  const [reviewAt, setReviewAt] = useState(editingTask?.blockerReviewAt ? toLocalInputValue(editingTask.blockerReviewAt) : '');
  const [deliveryNote, setDeliveryNote] = useState(() => editingTask?.deliveryNote || '');
  const [checklist, setChecklist] = useState<TaskChecklistItem[]>(() => (Array.isArray(editingTask?.checklist) ? editingTask.checklist : []));
  const [newChecklistText, setNewChecklistText] = useState('');
  const [customFieldValues, setCustomFieldValues] = useState<Record<string, TaskCustomFieldValue>>(() => editingTask?.customFieldValues || {});
  const [saving, setSaving] = useState(false);
  const [savingBridgeStatus, setSavingBridgeStatus] = useState(false);
  const [pendingBridgeDecision, setPendingBridgeDecision] = useState(false);
  const formBusy = saving || savingBridgeStatus;
  const fields = useFieldIssues(isOpen);
  const [saveError, setSaveError] = useState('');
  const guided = guidedAssignment && canAssign && !editingTask;
  const [step, setStep] = useState<AssignmentStep>(0);
  const [templateMode, setTemplateMode] = useState(false);
  const [appliedTemplate, setAppliedTemplate] = useState('');
  const [reference, setReference] = useState<AssignmentReference | null>(assignmentOrigin ?? null);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const focusStep = useRef(false);
  useEffect(() => {
    if (!focusStep.current) return;
    stepHeading.current?.focus();
    focusStep.current = false;
  }, [step]);
  // Keep the draft identity stable while the save is pending.
  const [initialTaskId] = useState(() => editingTask ? undefined : newId('tsk'));
  const newTaskId = useRef(initialTaskId);
  const [queued, setQueued] = useState<{ id: string; snapshot: string } | null>(null);
  const [confirmedSnapshot, setConfirmedSnapshot] = useState('');
  const formValues = { estimate, blockerOwner, reviewAt, pendingTaskId: newTaskId.current, title, description, priority, categoryId, departmentId, dueDate, assigneeId, status, blockedReason, historyReason, deliveryNote, checklist, customFieldValues, reminderOptions, recurrence, dependsOnTaskIds, reference, appliedTemplate };
  const snapshot = JSON.stringify(formValues);

  const draft = useFormDraft(
    `task:${currentUser.id}:${editingTask?.id || (messageOrigin ? `message:${messageOrigin.channel}:${messageOrigin.messageId}` :
      assignmentOrigin ? `context:${assignmentOrigin.kind}:${assignmentOrigin.proposal?.id ?? assignmentOrigin.id}` : suggestedAssignee ? `person:${suggestedAssignee}` : 'new')}`,
    isOpen,
    formValues,
    (value) => {
      const recoveredId = value.pendingTaskId;
      newTaskId.current = recoveredId && !dataStore.confirmedRow('tasks', recoveredId) ? recoveredId : initialTaskId;
      setTitle(value.title);
      setDescription(value.description);
      setPriority(value.priority);
      setCategoryId(value.categoryId || '');
      setDepartmentId(value.departmentId || '');
      setDueDate(value.dueDate);
      setEstimate(value.estimate || ''); setBlockerOwner(value.blockerOwner || ''); setReviewAt(value.reviewAt || '');
      setAssigneeId(value.assigneeId);
      setStatus(normalizeTaskStatus(value.status));
      setBlockedReason(value.blockedReason || '');
      setHistoryReason(value.historyReason || '');
      setDeliveryNote(value.deliveryNote || '');
      setChecklist(Array.isArray(value.checklist) ? value.checklist : []);
      setCustomFieldValues(value.customFieldValues || {});
      setReminderOptions(value.reminderOptions);
      setRecurrence(value.recurrence);
      setDependsOnTaskIds(Array.isArray(value.dependsOnTaskIds) ? value.dependsOnTaskIds : []);
      setReference(value.reference || null);
      setAppliedTemplate(value.appliedTemplate || '');
      setTemplateMode(Boolean(value.appliedTemplate));
    },
    ['pendingTaskId', 'reference', 'appliedTemplate'],
  );

  useEffect(() => {
    if (!queued) return;
    return dataStore.subscribe(event => {
      if (event.type !== 'write-confirmation' || event.collection !== 'tasks' || event.id !== queued.id) return;
      setQueued(null);
      if (event.outcome.ok && queued.snapshot === snapshot) {
        draft.clearDraft();
        setConfirmedSnapshot(snapshot);
      } else if (!event.outcome.ok) {
        setSaveError(event.outcome.message || 'رفض الخادم حفظ المهمة. راجع التغييرات ثم أعد المحاولة.');
      }
    });
  }, [draft.clearDraft, queued, snapshot]);

  const matchingTemplates = templates.filter(template => !template.departmentId || template.departmentId === departmentId);
  const applyTemplate = async (tmpl: TaskTemplateDef) => {
    if ((title.trim() || description.trim() || checklist.length || recurrence) && !await confirmDialog({
      title: 'استخدام قالب مهمة', message: 'سيضع هذا القالب بياناته الافتراضية في الحقول المشتركة مع المسودة.', confirmLabel: 'استخدام القالب',
    })) return;
    setTitle(tmpl.title);
    if (tmpl.description) setDescription(tmpl.description);
    if (tmpl.categoryId && activeCategories.some(category => category.id === tmpl.categoryId)) setCategoryId(tmpl.categoryId);
    if (tmpl.priority) setPriority(tmpl.priority);
    if (canAssign) setRecurrence(tmpl.recurrenceFrequency ? { frequency: tmpl.recurrenceFrequency } : undefined);
    if (tmpl.dueHours) {
      setDueDate(toLocalInputValue(new Date(Date.now() + tmpl.dueHours * 3600 * 1000)));
    }
    if (tmpl.checklist?.length) {
      setChecklist(tmpl.checklist.map((text) => ({ id: newId('chk'), text, done: false })));
    }
    setAppliedTemplate(tmpl.name);
    setSaveError('');
  };

  const handleAddChecklistItem = () => {
    const text = newChecklistText.trim();
    if (!text) return;
    setChecklist((prev) => [...prev, { id: newId('chk'), text, done: false }]);
    setNewChecklistText('');
  };

  const handleSetDeadlinePreset = (hoursToAdd: number) => {
    const target = new Date(Date.now() + hoursToAdd * 3600 * 1000);
    setDueDate(toLocalInputValue(target));
  };

  const [openedVersion] = useState(() => editingTask && dataStore.confirmedRow('tasks', editingTask.id)?.v);
  const lease = useEditLock('tasks', editingTask?.id, isOpen && !!editingTask && canAssign);
  const leaseBlocked = lease.status === 'locked' || lease.status === 'acquiring';
  const canInsertDescription = () => {
    if (!isOpen || formBusy || queued || bridgeManaged) return false;
    if (!editingTask) return canCreateTask;
    if (lease.status !== 'held' || !openedVersion || !canManage(editingTask)) return false;
    const row = dataStore.confirmedRow('tasks', editingTask.id);
    const lock = apiService.getEditLocks().find(item => item.id === lockIdFor('tasks', editingTask.id));
    return row?.v === openedVersion && !!row.d && !row.d.deletedAt && !dataStore.hasPendingWrite('tasks', editingTask.id) &&
      lock?.userId === currentUser.id && isLockActive(lock);
  };
  const effectiveAssigneeId = canCreateOwn && !editingTask ? currentUser.id : assigneeId;
  const allowPool = canAssign && workflow?.allowSelfClaim === true;
  const originalAssignee = taskAssigneeId(editingTask);
  const assignee = effectiveAssigneeId
    ? (effectiveAssigneeId === originalAssignee ? allUsers : assignableUsers).find(u => u.id === effectiveAssigneeId)
    : undefined;
  const deadline = fromLocalInputValue(dueDate);
  const keepAssignment = bridgeManaged || !!editingTask && effectiveAssigneeId === (originalAssignee ?? '') &&
    (!!originalAssignee || departmentId === (editingTask.departmentId ?? ''));
  const poolSelected = allowPool && effectiveAssigneeId === '';
  const assigneeError = !assignee && !keepAssignment && !poolSelected ? 'اختر مسؤولًا نشطًا عن المهمة.' :
    !assignee && !keepAssignment && teamIds && !activeDepartments.some(department => department.id === departmentId) ? 'اختر قسمًا ضمن نطاق إدارتك.' : '';
  const moveToStep = (next: AssignmentStep) => {
    focusStep.current = true;
    setSaveError('');
    setStep(next);
  };
  const customFieldError = (phase: 'create' | 'complete' | 'update') =>
    customFieldsValueError(customFields, customFieldValues, phase, categoryId || undefined);
  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (formBusy || pendingBridgeDecision) return;
    if (guided && step === 0) {
      const error = templateMode && !appliedTemplate ? 'اختر قالبًا للمهمة أو استخدم الوضع الحر.' :
        !title.trim() ? 'أدخل عنوان المهمة.' : customFieldError('create');
      if (error) setSaveError(error);
      else if (e.currentTarget.reportValidity()) moveToStep(1);
      return;
    }
    if (guided && step === 1) {
      const error = assigneeError || (!deadline ? 'حدد موعد تسليم صالحًا.' : '') ||
        (status === 'BLOCKED' && workflow?.requireBlockedReason && !blockedReason.trim() ? 'أدخل سبب توقف المهمة.' : '') ||
        (workflow?.requireDeliverableOrNote && (status === 'IN_REVIEW' || status === 'COMPLETED') && !deliveryNote.trim() ? 'أدخل ملاحظة التسليم.' : '');
      if (error) setSaveError(error);
      else moveToStep(2);
      return;
    }
    const invalid = (key: string, message: string) => {
      const control = e.currentTarget.querySelector<HTMLElement>('#' + key);
      if (!control) return setSaveError(message);
      setSaveError('');
      fields.report(key, message, control);
    };
    if (!title.trim()) return invalid('task-title-input', 'أدخل عنوان المهمة.');
    if (!guided && !e.currentTarget.reportValidity()) return;
    if (leaseBlocked || saving || !(editingTask ? canManage(editingTask) : canCreateTask)) return;
    const reason = blockedReason.trim();
    const current = editingTask && apiService.getTasks().find(item => item.id === editingTask.id);
    if (editingTask && (!current || normalizeTaskStatus(current.status) !== normalizeTaskStatus(editingTask.status) || current.blockedReason !== editingTask.blockedReason)) {
      setSaveError('تغيّرت حالة المهمة منذ فتحها. افتح نسختها الحالية ثم أعد المحاولة.');
      return;
    }
    if (status === 'BLOCKED' && workflow?.requireBlockedReason && !reason && (normalizeTaskStatus(editingTask?.status) !== 'BLOCKED' || !!editingTask?.blockedReason)) {
      return invalid('task-blocked-reason', 'أدخل سبب توقف المهمة.');
    }
    if (!bridgeManaged && !(editingTask ? optionsFor(editingTask, true) : INITIAL_STATUS_OPTIONS).some(option => option.value === status)) {
      setSaveError('الحالة المختارة غير متاحة لهذه المهمة. اختر حالة من القائمة.');
      return;
    }
    if (assigneeError) {
      return invalid(poolSelected ? 'task-pool-department' : 'task-assignee-input', assigneeError);
    }
    if (!deadline && (!editingTask || !!editingTask.dueDate || !!dueDate)) {
      return invalid('task-due-date-input', 'حدد موعد تسليم صالحًا.');
    }
    const enteringComplete = editingTask && normalizeTaskStatus(editingTask.status) !== status && (status === 'IN_REVIEW' || status === 'COMPLETED');
    const cfError = customFieldError(!editingTask ? 'create' : enteringComplete ? 'complete' : 'update');
    if (cfError) {
      setSaveError(cfError);
      return;
    }
    setSaving(true);
    setSaveError('');
    try {
      if (editingTask) {
        const nameChange = title.trim() !== editingTask.title.trim() ? `تغيير العنوان إلى «${title.trim()}».` : '';
        const moved = !keepAssignment;
        const move = moved ? `إسناد المهمة إلى ${assignee?.fullName || 'مجموعة مهام القسم'}.` : '';
        if ((nameChange || move) && !await confirmDialog({
          title: 'تأكيد تعديل المهمة', message: [nameChange, move].filter(Boolean).join(' '), confirmLabel: 'حفظ التعديل',
        })) return;
      }
      if (editingTask && openedVersion && dataStore.confirmedRow('tasks', editingTask.id)?.v !== openedVersion) {
        setSaveError('تغيّرت المهمة بعد فتحها. احتفظ بمسودتك وراجع أحدث نسخة قبل الحفظ.');
        return;
      }
      const id = editingTask?.id || newTaskId.current || newId('tsk');
      if (!editingTask) newTaskId.current = id;
      const saved = await onSaveTask({
        id,
        title,
        description,
        priority,
        ...(categoryId ? { categoryId } : { categoryId: undefined }),
        ...(!keepAssignment && {
          departmentId: !assignee && departmentId ? departmentId : undefined,
          assigneeId: assignee?.id, assigneeName: assignee?.fullName, assigneeAvatar: assignee?.avatarUrl,
        }),
        ...(deadline && (editingTask?.dueDate ? dueDate !== toLocalInputValue(editingTask.dueDate) : true) && { dueDate: deadline }),
        reminderOptions,
        ...(canAssign && !bridgeManaged ? { recurrence, dependsOnTaskIds, estimateMinutes: Number(estimate) || undefined } : {}),
        ...(status === 'BLOCKED' && !bridgeManaged && { blockerOwnerId: blockerOwner || undefined, blockerReviewAt: reviewAt ? fromLocalInputValue(reviewAt) : undefined }),
        ...(!bridgeManaged && { status }),
        ...(editingTask && historyReason.trim() ? { historyReason: historyReason.trim() } : {}),
        ...(status === 'BLOCKED' && (reason || editingTask?.blockedReason) ? { blockedReason: reason } : {}),
        ...(deliveryNote.trim() ? { deliveryNote: deliveryNote.trim() } : { deliveryNote: undefined }),
        checklist,
        customFieldValues,
        ...(editingTask ? {} : { createdById: currentUser.id, createdByName: currentUser.fullName }),
        ...(messageOrigin ? {
          relatedEntityType: 'MESSAGE',
          relatedEntityId: `${messageOrigin.channel}/entry/${messageOrigin.messageId}`,
          relatedEntityTitle: messageOrigin.label,
        } : reference && !editingTask ? {
          relatedEntityType: reference.kind,
          relatedEntityId: reference.id,
          relatedEntityTitle: reference.title,
        } : {}),
      });
      if (saved !== false) {
        draft.clearDraft();
        onClose();
        if (!editingTask && (assignee ? assignee.id !== currentUser.id : departmentId)) onDelegated?.(id);
      } else if (dataStore.hasPendingWrite('tasks', id)) {
        setQueued({ id, snapshot: JSON.stringify({ ...formValues, pendingTaskId: newTaskId.current }) });
      } else {
        setSaveError('لم يؤكد الخادم حفظ المهمة. راجع الرسالة وأعد المحاولة.');
      }
    } finally {
      setSaving(false);
    }
  };

  const cancelAssignment = async () => {
    if (saving || queued || !await confirmUnsavedDiscard(draft.dirty || draft.recovered, {
      message: 'هل تريد إلغاء الإسناد وتجاهل بيانات مسودة التكليف؟',
      cancelLabel: 'البقاء في المعالج',
    })) return;
    draft.clearDraft();
    const origin = assignmentOrigin && relatedTaskPath({ relatedEntityType: assignmentOrigin.kind, relatedEntityId: assignmentOrigin.id });
    onClose();
    if (origin) navigateTo.emit(origin);
  };

  const location = assignmentLocationLabels(apiService.getSettings(), apiService.getUsers());
  const selectedDeadline = dueDate ? Date.parse(fromLocalInputValue(dueDate)) : NaN;
  const pastDueOpenTask = Number.isFinite(selectedDeadline) && selectedDeadline < now && !isTaskClosed(status);

  return (
    <FormPage drawer={!guided && !editingTask}
      isOpen={isOpen}
      draft={draft}
      closeDisabled={formBusy}
      onClose={() => { if (formBusy) return false; onClose(); }}
      title={guided ? 'معالج التكليف' : editingTask ? 'تعديل المهمة' : canAssign ? 'إسناد مهمة جديدة' : 'مهمة جديدة لنفسي'}
      maxWidth="md"
    >
      <form onSubmit={handleSubmit} noValidate aria-busy={formBusy} className="space-y-4">
        {workFocusId && <p className="rounded-lg bg-blue-50 p-2 text-sm text-blue-900">سترتبط المهمة بالمحدد بعد تأكيد حفظها.</p>}
        <EditLeaseNotice lease={lease} />
        {guided && <div className="flex flex-col gap-2">
          <button type="button" disabled={saving || !!queued} onClick={() => void cancelAssignment()}
            className="inline-flex min-h-11 items-center gap-2 self-end rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50">
            <X size={16} aria-hidden="true" />إلغاء الإسناد
          </button>
          <AssignmentStepHeading step={step} headingRef={stepHeading} />
        </div>}
        {saveError && <p role="alert" className="text-sm font-semibold text-rose-700">{saveError}</p>}
        <fieldset disabled={formBusy} className="space-y-4">
          {guided && step === 0 && <>
            <fieldset className="space-y-2">
              <legend className="mb-1 text-sm font-bold text-slate-700">طريقة إعداد التكليف</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="flex min-h-11 items-center gap-2 rounded-xl border border-slate-300 px-3 text-sm font-semibold has-[:checked]:border-blue-400 has-[:checked]:bg-blue-50">
                  <input type="radio" name="assignment-mode" checked={!templateMode} className="size-4 accent-blue-700" onChange={() => {
                    setTemplateMode(false);
                    setAppliedTemplate('');
                    setSaveError('');
                  }} /> الوضع الحر
                </label>
                <label className="flex min-h-11 items-center gap-2 rounded-xl border border-slate-300 px-3 text-sm font-semibold has-[:checked]:border-blue-400 has-[:checked]:bg-blue-50 has-[:disabled]:text-slate-500">
                  <input type="radio" name="assignment-mode" checked={templateMode} disabled={!matchingTemplates.length}
                    className="size-4 accent-blue-700" onChange={() => { setTemplateMode(true); setSaveError(''); }} /> من قالب
                </label>
              </div>
              {templateMode && matchingTemplates.length > 0 && <TaskTemplatePicker templates={matchingTemplates} categories={activeCategories} onApply={applyTemplate} />}
              {templateMode && appliedTemplate && <p className="text-sm text-slate-700">القالب المطبّق <strong>{appliedTemplate}</strong></p>}
            </fieldset>
            {messageOrigin ? <p className="text-sm text-slate-700">الرسالة المرتبطة <strong>{messageOrigin.label}</strong></p> :
              <AssignmentReferencePicker value={reference} onChange={next => {
                setReference(next);
                if (next && (!title.trim() || title === reference?.title)) setTitle(next.title);
              }} />}
          </>}
          {(!guided || step === 0) && <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="task-title-input" className="block text-xs font-bold text-slate-700">عنوان المهمة *</label>
              {title && (
                <button
                  type="button"
                  onClick={() => setTitle('')}
                  className="text-2xs text-slate-500 hover:text-rose-500"
                >
                  مسح
                </button>
              )}
            </div>
            <TaskWritingField label="العنوان" value={title} onChange={setTitle} maxLength={240}>
              <input
                id="task-title-input"
                {...fields.props('task-title-input', 'أدخل عنوان المهمة.')}
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="مثال: تجهيز التقرير أو متابعة طلب القسم"
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-bold focus:ring-2 focus:ring-blue-500"
              />
            </TaskWritingField>
            {fields.hint('task-title-input')}
            {!guided && !editingTask && matchingTemplates.length > 0 && <TaskTemplatePicker templates={matchingTemplates} categories={activeCategories}
              onApply={applyTemplate} />}
          </div>}

          {(!guided || step === 0) && <div>
            <label htmlFor="task-desc-textarea" className="block text-xs font-bold text-slate-700 mb-1">التفاصيل والتوجيهات</label>
            <TaskWritingField label="التفاصيل" value={description} onChange={setDescription} maxLength={4000}>
              <textarea
                id="task-desc-textarea"
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="وصف المطلوب، الخطوات الأساسية، وأي ملاحظات تنفيذية..."
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs focus:ring-2 focus:ring-blue-500"
              />
            </TaskWritingField>
            {canInsertDescription() && <DraftTextInsertion screen="tasks" fieldId="task-desc-textarea"
              label="التفاصيل والتوجيهات" subtitle={title || (guided ? 'مسودة التكليف' : 'مسودة المهمة')}
              value={description} canEdit={canInsertDescription} maxLength={4000} onChange={setDescription} />}
          </div>}

          {(!guided || step !== 2) && <div className={guided ? '' : 'grid grid-cols-1 gap-3 sm:grid-cols-2'}>
            {(!guided || step === 0) && <div>
              <label htmlFor="task-category-select" className="block text-xs font-bold text-slate-700 mb-1">تصنيف المهمة</label>
              <select
                id="task-category-select"
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-semibold focus:ring-2 focus:ring-blue-500 bg-white"
              >
                <option value="">بلا تصنيف</option>
                {activeCategories.map((cat) => (
                  <option key={cat.id} value={cat.id}>{cat.name}</option>
                ))}
              </select>
            </div>}

            {(!guided || step === 1) && <div>
              <label htmlFor="task-assignee-input" className="block text-xs font-bold text-slate-700 mb-1">المسؤول المكلّف</label>
              {bridgeManaged || canCreateOwn && !editingTask ? (
                <input
                  id="task-assignee-input"
                  type="text"
                  readOnly
                  value={bridgeManaged ? editingTask?.assigneeName || allUsers.find(user => user.id === originalAssignee)?.fullName || '—' : currentUser.fullName}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-semibold bg-slate-50 text-slate-700"
                />
              ) : (
                <UserNameSelect
                  id="task-assignee-input"
                  value={assigneeId ?? 'unselected'}
                  {...fields.props('task-assignee-input', 'اختر مسؤولًا نشطًا عن المهمة.')}
                  onChange={(e) => setAssigneeId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-semibold focus:ring-2 focus:ring-blue-500 bg-white"
                >
                  {assigneeId == null && <option value="unselected" disabled>اختر المسؤول عن المهمة</option>}
                  {!allowPool && assigneeId === '' && <option value="" disabled>بدون مسؤول</option>}
                  {allowPool && (
                    <option value="">تركها متاحة للاستلام في القسم</option>
                  )}
                  {assigneeId && !assignableUsers.some(user => user.id === assigneeId) && (
                    <option value={assigneeId} disabled>{allUsers.find(user => user.id === assigneeId)?.fullName || 'اختر مسؤولًا نشطًا'}</option>
                  )}
                  {assignableUsers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {[formatAssigneeOptionLabel(u, assigneeLoadMap.get(u.id)), location.user(u), availability.get(u.id)].filter(Boolean).join(' — ')}
                    </option>
                  ))}
                </UserNameSelect>
              )}
              {!editingTask && !canCreateOwn && effectiveAssigneeId === currentUser.id &&
                <p className="mt-1 text-xs text-slate-600">أنت المسؤول حاليًا. اختر موظفًا آخر لتفويض المهمة.</p>}
              {effectiveAssigneeId&&availability.has(effectiveAssigneeId)&&<p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600">
                <span className="rounded-md bg-sky-50 px-2 py-1 font-bold text-sky-800">{availability.get(effectiveAssigneeId)}</span>
                يمكنك الإسناد خارج المناوبة.
              </p>}
              {fields.hint('task-assignee-input')}
            </div>}
          </div>}

          {(!guided || step === 1) && <>
          {!bridgeManaged && poolSelected && activeDepartments.length > 0 && (
            <div>
              <label htmlFor="task-pool-department" className="block text-xs font-bold text-slate-700 mb-1">القسم المستهدف للاستلام</label>
              <select
                id="task-pool-department"
                {...fields.props('task-pool-department', 'اختر قسمًا ضمن نطاق إدارتك.')}
                value={departmentId}
                onChange={(e) => setDepartmentId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-semibold focus:ring-2 focus:ring-blue-500 bg-white"
              >
                <option value="">{teamIds ? 'اختر القسم المستهدف' : 'متاحة لجميع الأقسام'}</option>
                {activeDepartments.map((d) => <option key={d.id} value={d.id}>{location.department(d.id) || d.name}</option>)}
              </select>
              {fields.hint('task-pool-department')}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="task-priority-select" className="block text-xs font-bold text-slate-700 mb-1">درجة الأولوية</label>
              <select
                id="task-priority-select"
                value={priority}
                onChange={(e) => setPriority(e.target.value as NewsPriority)}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white font-bold focus:ring-2 focus:ring-blue-500"
              >
                {priority === 'MEDIUM' && <option value="MEDIUM">أولوية متوسطة</option>}
                {priority === 'CRITICAL' && <option value="CRITICAL">أولوية حرجة</option>}
                <option value="URGENT">🔴 عاجل وفوري</option>
                <option value="HIGH">🟠 أولوية عالية</option>
                <option value="NORMAL">🔵 أولوية عادية</option>
                <option value="LOW">⚪ أولوية منخفضة</option>
              </select>
            </div>

            {bridgeManaged && editingTask ? (
              <div className="col-span-2 lg:col-span-1">
                <CgWorkStatusControl key={editingTask.id} task={editingTask} user={currentUser} expectedVersion={openedVersion}
                  disabled={saving || !!queued || draft.dirty || draft.recovered} onSaved={onClose} onBusyChange={setSavingBridgeStatus}
                  onDecisionPending={setPendingBridgeDecision} />
                {(draft.dirty || draft.recovered) && <p className="mt-1 text-xs text-slate-600">احفظ تعديلات بيانات المهمة قبل تغيير حالة الإنجاز.</p>}
              </div>
            ) : (
              <div>
                <label htmlFor="task-status-select" className="block text-xs font-bold text-slate-700 mb-1">حالة المعالجة</label>
                <select id="task-status-select" value={status} onChange={event => setStatus(event.target.value as TaskStatus)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white font-bold focus:ring-2 focus:ring-blue-500">
                  {(editingTask ? optionsFor(editingTask, true) : INITIAL_STATUS_OPTIONS).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </div>
            )}
          </div>

          {status === 'BLOCKED' && (
            <div className="grid gap-3">
            <label className="block space-y-1 text-xs font-bold text-slate-700">
              سبب التوقف
              <textarea
                id="task-blocked-reason"
                {...fields.props('task-blocked-reason', 'أدخل سبب توقف المهمة.')}
                value={blockedReason}
                onChange={(event) => setBlockedReason(event.target.value)}
                maxLength={BLOCKED_REASON_LIMIT}
                required={workflow?.requireBlockedReason && (normalizeTaskStatus(editingTask?.status) !== 'BLOCKED' || !!editingTask?.blockedReason)}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                rows={3}
              />
              {fields.hint('task-blocked-reason')}
            </label>
            <div className="grid gap-1 text-xs font-bold">
              <label htmlFor="task-blocker-owner">مسؤول إزالة العائق</label>
              <UserNameSelect id="task-blocker-owner" className="min-h-11 rounded-lg border px-2" value={blockerOwner} onChange={e => setBlockerOwner(e.target.value)}>
                <option value="">غير محدد</option>
                {allUsers.filter(user => user.isActive !== false && !user.deletedAt).map(user => <option key={user.id} value={user.id}>{user.fullName}</option>)}
              </UserNameSelect>
            </div>
            <label className="grid gap-1 text-xs font-bold">موعد مراجعة العائق<GregorianDateField className="min-h-11 rounded-lg border px-2" type="datetime-local" value={reviewAt} onChange={e => setReviewAt(e.target.value)} /></label>
            </div>
          )}

          {editingTask && isTaskClosed(editingTask.status) && <label className="block text-xs font-semibold text-slate-700">
            سبب التصحيح (اختياري)
            <textarea rows={2} value={historyReason} maxLength={TASK_HISTORY_REASON_LIMIT} onChange={(event) => setHistoryReason(event.target.value)}
              className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600" />
          </label>}

          {canAssign && !bridgeManaged && <TaskScheduleFields recurrence={recurrence} onRecurrenceChange={setRecurrence} dependsOnTaskIds={dependsOnTaskIds} onDependenciesChange={setDependsOnTaskIds} tasks={apiService.getTasks()} editingId={editingTask?.id} generated={Boolean(editingTask?.recurrenceSourceId)} disabled={saving} />}
          </>}

          {(!guided || step === 0) && <>
          {/* Checklist Builder */}
          <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <div className="text-xs font-bold text-slate-700">قائمة التحقق ({checklist.length})</div>
            {checklist.length > 0 && (
              <ul className="space-y-1.5">
                {checklist.map((item) => (
                  <li key={item.id} className="flex items-center justify-between gap-2 rounded-lg bg-white px-2.5 py-1.5 border border-slate-200 text-xs">
                    <label className="flex items-center gap-2 flex-1 min-w-0">
                      <input
                        type="checkbox"
                        checked={item.done}
                        onChange={(e) => setChecklist((prev) => prev.map((c) => (c.id === item.id ? { ...c, done: e.target.checked } : c)))}
                        className="size-4 accent-emerald-600"
                      />
                      <span className={`truncate ${item.done ? 'line-through text-slate-400' : 'text-slate-800'}`}>{item.text}</span>
                    </label>
                    <button
                      type="button"
                      onClick={async () => {
                        if (editingTask?.checklist?.some(saved => saved.id === item.id) && !await confirmDialog({
                          title: 'حذف بند التحقق', message: `إزالة «${item.text}» من المهمة؟`, confirmLabel: 'إزالة البند', danger: true,
                        })) return;
                        setChecklist(prev => prev.filter(c => c.id !== item.id));
                      }}
                      aria-label={`إزالة البند ${item.text}`}
                      className="p-1 text-slate-400 hover:text-rose-600"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={newChecklistText}
                onChange={(e) => setNewChecklistText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddChecklistItem();
                  }
                }}
                placeholder="أضف بند تحقق جديد..."
                maxLength={200}
                className="flex-1 px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs bg-white"
              />
              <button
                type="button"
                onClick={handleAddChecklistItem}
                disabled={!newChecklistText.trim()}
                className="min-h-9 px-3 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 text-xs font-bold disabled:opacity-40"
              >
                إضافة
              </button>
            </div>
          </div>

          {/* Dynamic Custom Fields */}
          {applicableCustomFields(customFields, categoryId || undefined).length > 0 && (
            <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
              <div className="text-xs font-bold text-slate-700">حقول مخصصة</div>
              {applicableCustomFields(customFields, categoryId || undefined).map(field => <TaskCustomFieldInput
                key={field.id} field={field} value={customFieldValues[field.id]}
                required={(!editingTask && field.requiredOnCreate) || (enteringCompletion && field.requiredOnComplete)}
                onChange={value => setCustomFieldValues(previous => ({ ...previous, [field.id]: value }))} />)}
            </div>
          )}
          </>}

          {(!guided || step === 1) && <>
          {(workflow?.requireDeliverableOrNote || deliveryNote || status === 'IN_REVIEW' || status === 'COMPLETED') && (
            <div>
              <label htmlFor="task-delivery-note" className="block text-xs font-bold text-slate-700 mb-1">
                ملاحظة التسليم {workflow?.requireDeliverableOrNote && enteringCompletion ? '*' : ''}
              </label>
              <textarea
                id="task-delivery-note"
                rows={2}
                maxLength={3000}
                value={deliveryNote}
                onChange={(e) => setDeliveryNote(e.target.value)}
                placeholder="ملخص ما أُنجز أو رابط/مرجع التسليم..."
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs focus:ring-2 focus:ring-blue-500"
              />
            </div>
          )}

          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="task-due-date-input" className="block text-xs font-bold text-slate-700">تاريخ وموعد التسليم النهائي</label>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => handleSetDeadlinePreset(2)}
                  className="text-2xs font-bold text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded hover:bg-blue-100"
                >
                  +2س
                </button>
                <button
                  type="button"
                  onClick={() => handleSetDeadlinePreset(6)}
                  className="text-2xs text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded hover:bg-slate-200"
                >
                  +6س
                </button>
                <button
                  type="button"
                  onClick={() => handleSetDeadlinePreset(24)}
                  className="text-2xs text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded hover:bg-slate-200"
                >
                  غداً
                </button>
              </div>
            </div>
            <GregorianDateField
              id="task-due-date-input"
              {...fields.props('task-due-date-input', 'حدد موعد تسليم صالحًا.')}
              type="datetime-local"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-mono focus:ring-2 focus:ring-blue-500"
              dir="ltr"
            />
            {fields.hint('task-due-date-input')}
            {canAssign && !bridgeManaged && <label className="mt-2 grid gap-1 text-xs font-bold">الجهد المقدّر بالدقائق
              <input type="number" min={1} max={100000} {...fields.props('estimate', 'أدخل عددًا صحيحًا من 1 إلى 100000 دقيقة.')} value={estimate} onChange={e => setEstimate(e.target.value)} className="min-h-11 rounded-lg border px-2" />
              {fields.hint('estimate')}
            </label>}
            {pastDueOpenTask && <p role="status" className="mt-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">موعد التسليم الذي اخترته مضى، والمهمة ما زالت مفتوحة.</p>}
          </div>

          <WorkReminderFields value={reminderOptions} onChange={setReminderOptions} />
          </>}
          {guided && step === 2 && <AssignmentReview title={title} details={description} rows={[
            { label: 'الإسناد', value: assignee?.fullName ?? (departmentId ? location.department(departmentId) || 'القسم المحدد' : 'متاحة للاستلام لجميع الأقسام') },
            { label: 'موعد التسليم', value: deadline && new Date(deadline).toLocaleString(appLocale(), { dateStyle: 'medium', timeStyle: 'short', ...zoneOptions() }) },
            { label: 'الأولوية', value: priorityLabel(priority) },
            { label: 'طريقة الإعداد', value: templateMode ? appliedTemplate : 'الوضع الحر' },
            { label: 'حالة المعالجة', value: INITIAL_STATUS_OPTIONS.find(option => option.value === status)?.label },
            { label: 'التصنيف', value: activeCategories.find(category => category.id === categoryId)?.name ?? 'بلا تصنيف' },
            ...((messageOrigin?.label || reference?.title) ? [{ label: 'المحتوى المرتبط', value: messageOrigin?.label || reference?.title }] : []),
            ...(checklist.length ? [{ label: 'قائمة التحقق', value: <ul className="list-disc ps-4">{checklist.map(item => <li key={item.id}>{item.text}</li>)}</ul> }] : []),
            ...(dependsOnTaskIds.length ? [{ label: 'التبعيات', value: dependsOnTaskIds.length }] : []),
          ]} />}
        </fieldset>
        <FormSaveBar draft={draft} saving={formBusy}
          status={pendingBridgeDecision ? 'طبّق حالة الجرافيك أو ألغِ اختيارها قبل حفظ بيانات المهمة.' :
            confirmedSnapshot === snapshot ? 'حُفظت المهمة على الخادم' : undefined}>
          <button type="button" disabled={formBusy} onClick={() => void draft.close(onClose)}
            className="min-h-11 rounded-lg px-3 text-sm font-semibold text-slate-700 hover:bg-slate-100">{guided ? (draft.dirty && !draft.error ? 'إغلاق مع الاحتفاظ بالمسودة' : 'إغلاق المعالج') : 'إلغاء'}</button>
          {guided && step !== 0 && <button type="button" disabled={saving}
            onClick={() => moveToStep(step === 2 ? 1 : 0)}
            className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-700 hover:bg-slate-100">السابق</button>}
          <button type="submit" disabled={leaseBlocked || formBusy || pendingBridgeDecision || queued?.snapshot === snapshot}
            className="min-h-11 rounded-lg bg-blue-700 px-4 text-sm font-bold text-white hover:bg-blue-800 disabled:opacity-50">
            {guided ? (step === 2 ? 'تأكيد الإسناد' : 'التالي') : 'حفظ المهمة'}
          </button>
        </FormSaveBar>
      </form>
    </FormPage>
  );
};

export const TaskFormPage: React.FC<TaskFormPageProps> = (props) => {
  if (!props.isOpen) return null;
  const sessionKey = props.editingTask?.id || (props.messageOrigin ? `msg:${props.messageOrigin.channel}:${props.messageOrigin.messageId}` :
    props.assignmentOrigin ? `context:${props.assignmentOrigin.kind}:${props.assignmentOrigin.proposal?.id ?? props.assignmentOrigin.id}` : props.suggestedAssignee ? `person:${props.suggestedAssignee}` : 'new');
  return <TaskFormBody key={sessionKey} {...props} />;
};

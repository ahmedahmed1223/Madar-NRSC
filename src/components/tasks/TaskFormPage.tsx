import { taskAssigneeId } from '../../shared/assignedWork';
import React, { useRef, useState } from 'react';
import { X } from 'lucide-react';
import { FormPage } from '../common/FormPage';
import { TaskScheduleFields } from './TaskScheduleFields';
import { WorkReminderFields } from '../common/WorkReminderFields';
import { BLOCKED_REASON_LIMIT, INITIAL_STATUS_OPTIONS } from './taskUiHelpers';
import { useFormDraft } from '../../hooks/useFormDraft';
import { confirmDialog } from '../../services/dialogs';
import { apiService } from '../../services/api';
import type { MessageTaskOrigin } from '../../services/messageWorkspace';
import { formatAssigneeOptionLabel, type AssigneeLoadInfo } from '../../services/taskBoard';
import { fromLocalInputValue, toLocalInputValue } from '../../shared/dates';
import type { Department } from '../../shared/departments';
import { newId } from '../../shared/ids';
import {
  applicableCustomFields,
  customFieldsValueError,
  type TaskCategoryDef,
  type TaskChecklistItem,
  type TaskCustomFieldDef,
  type TaskTemplateDef,
} from '../../shared/taskCustomization';
import { isTaskClosed, normalizeTaskStatus, type TaskWorkflowRules } from '../../shared/taskWorkflow';
import type { WorkReminderOptions } from '../../shared/workReminders';
import type { EditorialTask, NewsPriority, TaskStatus, User } from '../../types';

export interface TaskFormPageProps {
  isOpen: boolean;
  editingTask: EditorialTask | null;
  messageOrigin: MessageTaskOrigin | null;
  onClose: () => void;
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
  onClose,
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
  const defaultAssigneeId = editingTask
    ? taskAssigneeId(editingTask) || ''
    : canCreateOwn
      ? currentUser.id
      : teamIds && !teamIds.has(currentUser.id)
        ? assignableUsers[0]?.id || ''
        : currentUser.id;

  const [title, setTitle] = useState(() => editingTask?.title ?? messageOrigin?.suggestedTitle ?? '');
  const [description, setDescription] = useState(() => editingTask?.description || '');
  const [priority, setPriority] = useState<NewsPriority>(() => editingTask?.priority || 'NORMAL');
  const [categoryId, setCategoryId] = useState(() => editingTask ? (editingTask.categoryId || '') : (activeCategories[0]?.id || ''));
  const [departmentId, setDepartmentId] = useState(() => editingTask ? (editingTask.departmentId || '') : (actorDeptId || ''));
  const [dueDate, setDueDate] = useState(() =>
    editingTask ? toLocalInputValue(editingTask.dueDate || new Date()) : toLocalInputValue(new Date(Date.now() + 86400000)),
  );
  const [recurrence, setRecurrence] = useState<EditorialTask['recurrence']>(() => editingTask?.recurrence);
  const [dependsOnTaskIds, setDependsOnTaskIds] = useState<string[]>(() => editingTask?.dependsOnTaskIds || []);
  const [reminderOptions, setReminderOptions] = useState<WorkReminderOptions | undefined>(() => editingTask?.reminderOptions);
  const [assigneeId, setAssigneeId] = useState(defaultAssigneeId);
  const [status, setStatus] = useState<TaskStatus>(() => (editingTask ? (normalizeTaskStatus(editingTask.status) as TaskStatus) : 'TODO'));
  const [blockedReason, setBlockedReason] = useState(() => editingTask?.blockedReason || '');
  const [deliveryNote, setDeliveryNote] = useState(() => editingTask?.deliveryNote || '');
  const [checklist, setChecklist] = useState<TaskChecklistItem[]>(() => (Array.isArray(editingTask?.checklist) ? editingTask.checklist : []));
  const [newChecklistText, setNewChecklistText] = useState('');
  const [customFieldValues, setCustomFieldValues] = useState<Record<string, string | number | boolean>>(() => editingTask?.customFieldValues || {});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const newTaskId = useRef<string | null>(null);

  const draft = useFormDraft(
    `task:${currentUser.id}:${editingTask?.id || (messageOrigin ? `message:${messageOrigin.channel}:${messageOrigin.messageId}` : 'new')}`,
    isOpen,
    { title, description, priority, categoryId, departmentId, dueDate, assigneeId, status, blockedReason, deliveryNote, checklist, customFieldValues, reminderOptions, recurrence, dependsOnTaskIds },
    (value) => {
      setTitle(value.title);
      setDescription(value.description);
      setPriority(value.priority);
      setCategoryId(value.categoryId || '');
      setDepartmentId(value.departmentId || '');
      setDueDate(value.dueDate);
      setAssigneeId(value.assigneeId);
      setStatus(normalizeTaskStatus(value.status));
      setBlockedReason(value.blockedReason || '');
      setDeliveryNote(value.deliveryNote || '');
      setChecklist(Array.isArray(value.checklist) ? value.checklist : []);
      setCustomFieldValues(value.customFieldValues || {});
      setReminderOptions(value.reminderOptions);
      setRecurrence(value.recurrence);
      setDependsOnTaskIds(Array.isArray(value.dependsOnTaskIds) ? value.dependsOnTaskIds : []);
    },
  );

  const applyTemplate = (tmpl: TaskTemplateDef) => {
    setTitle(tmpl.title);
    if (tmpl.description) setDescription(tmpl.description);
    if (tmpl.categoryId) setCategoryId(tmpl.categoryId);
    if (tmpl.priority) setPriority(tmpl.priority);
    if (tmpl.dueHours) {
      setDueDate(toLocalInputValue(new Date(Date.now() + tmpl.dueHours * 3600 * 1000)));
    }
    if (tmpl.checklist?.length) {
      setChecklist(tmpl.checklist.map((text) => ({ id: newId('chk'), text, done: false })));
    }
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || saving || !(editingTask ? canManage(editingTask) : canCreateTask)) return;
    const reason = blockedReason.trim();
    const current = editingTask && apiService.getTasks().find(item => item.id === editingTask.id);
    if (editingTask && (!current || normalizeTaskStatus(current.status) !== normalizeTaskStatus(editingTask.status) || current.blockedReason !== editingTask.blockedReason)) {
      setSaveError('تغيّرت حالة المهمة منذ فتحها. افتح نسختها الحالية ثم أعد المحاولة.');
      return;
    }
    if (status === 'BLOCKED' && workflow?.requireBlockedReason && !reason && (normalizeTaskStatus(editingTask?.status) !== 'BLOCKED' || !!editingTask?.blockedReason)) {
      setSaveError('أدخل سبب توقف المهمة.');
      return;
    }
    if (!(editingTask ? optionsFor(editingTask, true) : INITIAL_STATUS_OPTIONS).some(option => option.value === status)) {
      setSaveError('الحالة المختارة غير متاحة لهذه المهمة. اختر حالة من القائمة.');
      return;
    }
    const effectiveAssigneeId = canCreateOwn && !editingTask ? currentUser.id : assigneeId;
    const allowPool = canAssign && workflow?.allowSelfClaim === true;
    const originalAssignee = taskAssigneeId(editingTask);
    const assignee = effectiveAssigneeId
      ? (effectiveAssigneeId === originalAssignee ? allUsers : assignableUsers).find(u => u.id === effectiveAssigneeId)
      : undefined;
    if (!assignee && !(allowPool && !effectiveAssigneeId)) {
      setSaveError('اختر مسؤولًا نشطًا عن المهمة.');
      return;
    }
    const deadline = fromLocalInputValue(dueDate);
    if (!deadline) {
      setSaveError('حدد موعد تسليم صالحًا.');
      return;
    }
    const enteringComplete = editingTask && normalizeTaskStatus(editingTask.status) !== status && (status === 'IN_REVIEW' || status === 'COMPLETED');
    const cfError = customFieldsValueError(
      customFields,
      customFieldValues,
      !editingTask ? 'create' : enteringComplete ? 'complete' : 'update',
      categoryId || undefined,
    );
    if (cfError) {
      setSaveError(cfError);
      return;
    }
    setSaving(true);
    setSaveError('');
    try {
      if (editingTask) {
        const nameChange = title.trim() !== editingTask.title.trim() ? `تغيير العنوان إلى «${title.trim()}».` : '';
        const moved = originalAssignee !== assignee?.id || (!assignee && (editingTask.departmentId || '') !== departmentId);
        const move = moved ? `إسناد المهمة إلى ${assignee?.fullName || 'مجموعة مهام القسم'}.` : '';
        if ((nameChange || move) && !await confirmDialog({
          title: 'تأكيد تعديل المهمة', message: [nameChange, move].filter(Boolean).join(' '), confirmLabel: 'حفظ التعديل',
        })) return;
      }
      const id = editingTask?.id || newTaskId.current || newId('tsk');
      if (!editingTask) newTaskId.current = id;
      const saved = await onSaveTask({
        id,
        title,
        description,
        priority,
        ...(categoryId ? { categoryId } : { categoryId: undefined }),
        ...(!assignee && departmentId ? { departmentId } : { departmentId: undefined }),
        dueDate: deadline,
        reminderOptions,
        ...(canAssign ? { recurrence, dependsOnTaskIds } : {}),
        assigneeName: assignee?.fullName,
        status,
        ...(status === 'BLOCKED' && (reason || editingTask?.blockedReason) ? { blockedReason: reason } : {}),
        ...(deliveryNote.trim() ? { deliveryNote: deliveryNote.trim() } : { deliveryNote: undefined }),
        checklist,
        customFieldValues,
        assigneeId: assignee?.id,
        assigneeAvatar: assignee?.avatarUrl,
        ...(editingTask ? {} : { createdById: currentUser.id, createdByName: currentUser.fullName }),
        ...(messageOrigin ? {
          relatedEntityType: 'MESSAGE',
          relatedEntityId: `${messageOrigin.channel}/entry/${messageOrigin.messageId}`,
          relatedEntityTitle: messageOrigin.label,
        } : {}),
      });
      if (saved !== false) {
        draft.clearDraft();
        onClose();
      } else {
        setSaveError('لم يؤكد الخادم حفظ المهمة. احتفظنا بالبيانات لإعادة المحاولة.');
      }
    } finally {
      setSaving(false);
    }
  };

  const selectedDeadline = dueDate ? Date.parse(fromLocalInputValue(dueDate)) : NaN;
  const pastDueOpenTask = Number.isFinite(selectedDeadline) && selectedDeadline < now && !isTaskClosed(status);

  return (
    <FormPage
      isOpen={isOpen}
      draft={draft}
      onClose={() => { if (saving) return false; onClose(); }}
      title={editingTask ? 'تعديل المهمة' : canAssign ? 'إسناد مهمة جديدة' : 'مهمة جديدة لنفسي'}
      maxWidth="md"
    >
      <form onSubmit={handleSubmit} aria-busy={saving} className="space-y-4">
        {saveError && <p role="alert" className="text-sm font-semibold text-rose-700">{saveError}</p>}
        <fieldset disabled={saving} className="space-y-4">
          <div>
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
            <input
              id="task-title-input"
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="مثال: تجهيز التقرير أو متابعة طلب القسم"
              className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-bold focus:ring-2 focus:ring-blue-500"
            />
            {/* Quick Task Templates */}
            {templates.length > 0 && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1">
                <span className="text-2xs text-slate-500 font-bold">قوالب سريعة:</span>
                {templates.map((tmpl) => (
                  <button
                    key={tmpl.id}
                    type="button"
                    onClick={() => applyTemplate(tmpl)}
                    className="min-h-11 text-xs bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-700 px-2.5 rounded-lg transition-colors"
                  >
                    {tmpl.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div>
            <label htmlFor="task-desc-textarea" className="block text-xs font-bold text-slate-700 mb-1">التفاصيل والتوجيهات</label>
            <textarea
              id="task-desc-textarea"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="وصف المطلوب، الخطوات الأساسية، وأي ملاحظات تنفيذية..."
              className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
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
            </div>

            <div>
              <label htmlFor="task-assignee-input" className="block text-xs font-bold text-slate-700 mb-1">المسؤول المكلّف</label>
              {canCreateOwn && !editingTask ? (
                <input
                  id="task-assignee-input"
                  type="text"
                  readOnly
                  value={currentUser.fullName}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-semibold bg-slate-50 text-slate-700"
                />
              ) : (
                <select
                  id="task-assignee-input"
                  value={assigneeId}
                  onChange={(e) => setAssigneeId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-semibold focus:ring-2 focus:ring-blue-500 bg-white"
                >
                  {canAssign && workflow?.allowSelfClaim && (
                    <option value="">تركها متاحة للاستلام في القسم</option>
                  )}
                  {assigneeId && !assignableUsers.some(user => user.id === assigneeId) && (
                    <option value={assigneeId} disabled>{allUsers.find(user => user.id === assigneeId)?.fullName || 'اختر مسؤولًا نشطًا'}</option>
                  )}
                  {assignableUsers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {formatAssigneeOptionLabel(u, assigneeLoadMap.get(u.id))}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {canAssign && workflow?.allowSelfClaim && !assigneeId && activeDepartments.length > 0 && (
            <div>
              <label htmlFor="task-pool-department" className="block text-xs font-bold text-slate-700 mb-1">القسم المستهدف للاستلام</label>
              <select
                id="task-pool-department"
                value={departmentId}
                onChange={(e) => setDepartmentId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-semibold focus:ring-2 focus:ring-blue-500 bg-white"
              >
                <option value="">متاحة لجميع الأقسام</option>
                {activeDepartments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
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
                <option value="URGENT">🔴 عاجل وفوري</option>
                <option value="HIGH">🟠 أولوية عالية</option>
                <option value="NORMAL">🔵 أولوية عادية</option>
                <option value="LOW">⚪ أولوية منخفضة</option>
              </select>
            </div>

            <div>
              <label htmlFor="task-status-select" className="block text-xs font-bold text-slate-700 mb-1">حالة المعالجة</label>
              <select
                id="task-status-select"
                value={status}
                onChange={(e) => setStatus(e.target.value as TaskStatus)}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white font-bold focus:ring-2 focus:ring-blue-500"
              >
                {(editingTask ? optionsFor(editingTask, true) : INITIAL_STATUS_OPTIONS).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
          </div>

          {status === 'BLOCKED' && (
            <label className="block space-y-1 text-xs font-bold text-slate-700">
              سبب التوقف
              <textarea
                value={blockedReason}
                onChange={(event) => setBlockedReason(event.target.value)}
                maxLength={BLOCKED_REASON_LIMIT}
                required={workflow?.requireBlockedReason && (normalizeTaskStatus(editingTask?.status) !== 'BLOCKED' || !!editingTask?.blockedReason)}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                rows={3}
              />
            </label>
          )}

          {canAssign && <TaskScheduleFields recurrence={recurrence} onRecurrenceChange={setRecurrence} dependsOnTaskIds={dependsOnTaskIds} onDependenciesChange={setDependsOnTaskIds} tasks={apiService.getTasks()} editingId={editingTask?.id} disabled={saving} />}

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
                className="min-h-9 px-3 rounded-lg bg-slate-800 text-white text-xs font-bold disabled:opacity-40"
              >
                إضافة
              </button>
            </div>
          </div>

          {/* Dynamic Custom Fields */}
          {applicableCustomFields(customFields, categoryId || undefined).length > 0 && (
            <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
              <div className="text-xs font-bold text-slate-700">حقول مخصصة</div>
              {applicableCustomFields(customFields, categoryId || undefined).map((field) => {
                const rawVal = customFieldValues[field.id];
                const isReq = (!editingTask && field.requiredOnCreate) ||
                  ((status === 'IN_REVIEW' || status === 'COMPLETED') && field.requiredOnComplete);
                return (
                  <div key={field.id}>
                    {field.kind === 'checkbox' ? (
                      <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                        <input
                          type="checkbox"
                          checked={rawVal === true}
                          onChange={(e) => setCustomFieldValues((prev) => ({ ...prev, [field.id]: e.target.checked }))}
                          className="size-4 accent-blue-600"
                        />
                        {field.label}{isReq ? ' *' : ''}
                      </label>
                    ) : (
                      <>
                        <label htmlFor={`task-cf-${field.id}`} className="block text-xs font-bold text-slate-700 mb-1">
                          {field.label}{isReq ? ' *' : ''}
                        </label>
                        {field.kind === 'select' ? (
                          <select
                            id={`task-cf-${field.id}`}
                            value={typeof rawVal === 'string' ? rawVal : ''}
                            required={isReq}
                            onChange={(e) => setCustomFieldValues((prev) => ({ ...prev, [field.id]: e.target.value }))}
                            className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white"
                          >
                            <option value="">اختر...</option>
                            {(field.options || []).map((opt) => <option key={opt} value={opt}>{opt}</option>)}
                          </select>
                        ) : (
                          <input
                            id={`task-cf-${field.id}`}
                            type={field.kind === 'number' ? 'number' : field.kind === 'url' ? 'url' : 'text'}
                            required={isReq}
                            value={rawVal === undefined || rawVal === null ? '' : String(rawVal)}
                            onChange={(e) => {
                              const v = e.target.value;
                              setCustomFieldValues((prev) => {
                                const next = { ...prev };
                                if (v === '') {
                                  delete next[field.id];
                                } else {
                                  next[field.id] = field.kind === 'number' ? Number(v) : v;
                                }
                                return next;
                              });
                            }}
                            className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white"
                          />
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {(workflow?.requireDeliverableOrNote || deliveryNote || status === 'IN_REVIEW' || status === 'COMPLETED') && (
            <div>
              <label htmlFor="task-delivery-note" className="block text-xs font-bold text-slate-700 mb-1">
                ملاحظة التسليم {workflow?.requireDeliverableOrNote && (status === 'IN_REVIEW' || status === 'COMPLETED') ? '*' : ''}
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
            <input
              id="task-due-date-input"
              type="datetime-local"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-mono focus:ring-2 focus:ring-blue-500"
              dir="ltr"
            />
            {pastDueOpenTask && <p role="status" className="mt-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">موعد التسليم الذي اخترته مضى، والمهمة ما زالت مفتوحة.</p>}
          </div>

          <WorkReminderFields value={reminderOptions} onChange={setReminderOptions} />
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => void draft.close(onClose)}
              className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 text-xs font-bold bg-blue-600 text-white rounded-xl hover:bg-blue-700 shadow-xs"
            >
              {saving ? 'بانتظار تأكيد الخادم…' : 'حفظ المهمة'}
            </button>
          </div>
        </fieldset>
      </form>
    </FormPage>
  );
};

export const TaskFormPage: React.FC<TaskFormPageProps> = (props) => {
  if (!props.isOpen) return null;
  const sessionKey = props.editingTask?.id || (props.messageOrigin ? `msg:${props.messageOrigin.channel}:${props.messageOrigin.messageId}` : 'new');
  return <TaskFormBody key={sessionKey} {...props} />;
};

import { ArchiveAttachments } from '../archive/MediaArchive';
import { WorkFocusRecordLinks } from '../workFocus/WorkFocusRecordLinks';
import { WorkspaceAssistant } from '../workspace/WorkspaceAssistant';
import { TaskCustomFieldInput } from './TaskCustomFieldInput';
import { TaskWritingField } from './TaskWritingField';
import type { TaskCustomFieldValue } from '../../shared/taskCustomization';
import { assignedWorkOnly, taskAssigneeId, taskAssigneeName } from '../../shared/assignedWork';
import { TASK_RECURRENCE_LABELS } from '../../shared/taskScheduling';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { CgWorkStatusControl } from './CgWorkStatusControl';
import { mayEditOwnTaskDetails } from '../../shared/taskEdits';
import { TASK_HISTORY_REASON_LIMIT } from '../../shared/taskTimeline';
import { TaskActivityTimeline } from './TaskActivityTimeline';
import { ExternalLinkPanel } from '../common/ExternalLinkPanel';
import { WorkCreatedAt } from '../common/WorkCreatedAt';
import { VoiceNoteRecorder } from '../shared/VoiceNoteRecorder';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  Clock,
  Edit2,
  ExternalLink,
  FileText,
  Layers,
  Link2,
  Loader2,
  Lock,
  Paperclip,
  Pin,
  Play,
  Plus,
  Send,
  Trash2,
  Upload,
  User as UserIcon,
  X,
} from 'lucide-react';
import type { EditorialTask, TaskStatus, User } from '../../types';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { priorityLabel, statusLabel } from '../../shared/labels';
import { newId } from '../../shared/ids';
import {
  isTaskClosed,
  normalizeTaskStatus,
  taskDurationLabel,
  taskOverdueLabel,
  taskOverdueMs,
  taskTiming,
  taskWorkflowOptions,
  type CanonicalTaskStatus,
  type TaskWorkflowRules,
} from '../../shared/taskWorkflow';
import {
  applicableCustomFields,
  customFieldsValueError,
  taskCategoryById,
  type TaskCategoryColor,
  type TaskCategoryDef,
  type TaskCustomFieldDef,
} from '../../shared/taskCustomization';
import type { TaskDeliverable } from '../../shared/workContext';
import { RELATED_ENTITY_LABELS, canOpenWorkTarget } from '../../services/taskBoard';
import { confirmDialog } from '../../services/dialogs';
import { notify } from '../../services/notify';
import { useModalFocus } from '../../hooks/useModalFocus';
import { Badge } from '../common/Badge';
import { useConfirmedStatusMotion } from '../common/useConfirmedStatusMotion';
import { CommentThread } from '../comments/CommentThread';

export interface TaskDetailDrawerProps {
  task: EditorialTask | null;
  onClose: () => void;
  presentation?: 'modal' | 'inline';
  accessPending?: boolean;
  workspacePin?: { pinned: boolean; toggle: () => void };
  currentUser: User;
  users: User[];
  categories: TaskCategoryDef[];
  customFields: TaskCustomFieldDef[];
  workflow?: TaskWorkflowRules;
  canManage: boolean;
  canEditExecution: boolean;
  canClaim: boolean;
  canPromoteToCard?: boolean;
  pending: boolean;
  onSaveTask: (patch: Partial<EditorialTask>) => boolean | void | Promise<boolean | void>;
  onEdit?: (task: EditorialTask) => void;
  onDelete?: (task: EditorialTask) => void;
  onClaim?: (task: EditorialTask) => void | Promise<void>;
  onPromoteToCard?: (task: EditorialTask) => void;
  onOpenLink?: (path: string) => void;
  relatedPath?: string | null;
}

const CATEGORY_BADGE_CLASS: Record<TaskCategoryColor, string> = {
  blue: 'bg-blue-50 text-blue-700 border-blue-200',
  emerald: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  amber: 'bg-amber-50 text-amber-800 border-amber-200',
  violet: 'bg-violet-50 text-violet-700 border-violet-200',
  sky: 'bg-sky-50 text-sky-700 border-sky-200',
  slate: 'bg-slate-100 text-slate-700 border-slate-200',
};

const priorityVariant = (p?: string) => (p === 'URGENT' || p === 'CRITICAL' ? 'danger' : p === 'HIGH' ? 'warning' : 'default');
const statusVariant = (s: CanonicalTaskStatus) =>
  s === 'COMPLETED' ? 'success' : s === 'IN_PROGRESS' ? 'primary' : s === 'BLOCKED' ? 'danger' : s === 'CANCELLED' ? 'default' : 'warning';

function formatBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDateTime(iso?: string): string {
  if (!iso || !Number.isFinite(Date.parse(iso))) return '—';
  return new Date(iso).toLocaleString(appLocale(), { ...zoneOptions(), dateStyle: 'short', timeStyle: 'short' });
}

export const TaskDetailDrawer: React.FC<TaskDetailDrawerProps> = ({
  task,
  onClose,
  presentation = 'modal',
  accessPending = false,
  workspacePin,
  currentUser,
  users,
  categories,
  customFields,
  workflow,
  canManage,
  canEditExecution,
  canClaim,
  canPromoteToCard,
  pending,
  onSaveTask,
  onEdit,
  onDelete,
  onClaim,
  onPromoteToCard,
  onOpenLink,
  relatedPath,
}) => {
  const drawerRef = useRef<HTMLDivElement>(null);
  const { confirmStatus, statusRef } = useConfirmedStatusMotion();
  const [voiceHost, setVoiceHost] = useState<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const inline = presentation === 'inline';
  const isOpen = !!task && !accessPending;

  useModalFocus(isOpen && !inline, drawerRef, { close: onClose });
  useEffect(() => {
    if (inline && isOpen) headingRef.current?.focus({ preventScroll: true });
  }, [inline, isOpen, task?.id]);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!task) return;
    setNow(Date.now());
    const intervalMs = task.execution?.runningSince ? 10_000 : 60_000;
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [task?.id, task?.execution?.runningSince]);

  const [deliveryNote, setDeliveryNote] = useState('');
  const [cfValues, setCfValues] = useState<Record<string, TaskCustomFieldValue>>({});
  const [blockFormOpen, setBlockFormOpen] = useState(false);
  const [blockReason, setBlockReason] = useState('');
  const [linkFormOpen, setLinkFormOpen] = useState(false);
  const [linkName, setLinkName] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [detailsDraft, setDetailsDraft] = useState<{ id: string; title: string; description: string; originalTitle: string; originalDescription: string }>();
  const [historyReason, setHistoryReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [actionError, setActionError] = useState('');

  useEffect(() => {
    if (!task) return;
    setBlockFormOpen(false);
    setBlockReason(task.blockedReason || '');
    setLinkFormOpen(false);
    setLinkName('');
    setLinkUrl('');
    setActionError('');
  }, [task?.id, task?.deliveryNote, task?.blockedReason, JSON.stringify(task?.customFieldValues || {})]);

  useEffect(() => { setDetailsDraft(undefined); setHistoryReason(''); }, [task?.id]);
  useEffect(() => { setDeliveryNote(task?.deliveryNote || ''); }, [task?.id, task?.deliveryNote]);
  useEffect(() => { setCfValues(task?.customFieldValues || {}); }, [task?.id, JSON.stringify(task?.customFieldValues || {})]);

  const userNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const u of users) map.set(u.id, u.fullName);
    return map;
  }, [users]);

  if (!task) return null;

  const currentStatus = normalizeTaskStatus(task.status);
  const canExplainTransition = currentStatus === 'IN_REVIEW' || isTaskClosed(currentStatus);
  const allowedNext = canEditExecution && !task.cgOrigin ? taskWorkflowOptions(task.status, workflow, canManage) : [];
  const category = taskCategoryById(categories, task.categoryId);
  const fields = applicableCustomFields(customFields, task.categoryId);
  const deliverables = task.deliverables || [];
  const checklist = task.checklist || [];
  const checklistDone = checklist.filter((i) => i.done).length;
  const overdueLabel = taskOverdueLabel(taskOverdueMs(task, now));
  const { activeSeconds, elapsedSeconds } = taskTiming(task, now);
  const assigneeName =
    taskAssigneeName(task) ||
    userNameById.get(taskAssigneeId(task) || '') ||
    'غير مسندة';
  const creatorName =
    task.creatorName ||
    (task as EditorialTask & { createdByName?: string }).createdByName ||
    userNameById.get(task.creatorId || (task as EditorialTask & { createdById?: string }).createdById || '') ||
    '—';

  const noteDirty = deliveryNote.trim() !== (task.deliveryNote || '').trim();
  const cfDirty = JSON.stringify(cfValues) !== JSON.stringify(task.customFieldValues || {});

  // Completion gate evaluation for IN_REVIEW / COMPLETED transitions
  const completionBlockers: string[] = [];
  if (allowedNext.includes('IN_REVIEW') || allowedNext.includes('COMPLETED')) {
    if (workflow?.requireChecklistComplete && checklist.some((i) => !i.done)) {
      const remaining = checklist.length - checklistDone;
      completionBlockers.push(`أكمل بنود قائمة التحقق المتبقية (${remaining}) قبل التسليم أو الإكمال.`);
    }
    if (workflow?.requireDeliverableOrNote && !deliveryNote.trim() && deliverables.length === 0) {
      completionBlockers.push('أرفق مخرجاً (ملف أو رابط) أو اكتب ملاحظة تسليم قبل الإرسال أو الإكمال.');
    }
    const cfCompleteErr = customFieldsValueError(customFields, cfValues, 'complete', task.categoryId);
    if (cfCompleteErr) completionBlockers.push(cfCompleteErr);
  }

  const nextAction = task.cgOrigin || isTaskClosed(currentStatus) ? '' :
    completionBlockers[0] || (canClaim ? 'استلم المهمة لتصبح مسؤولًا عن تنفيذها.' :
      currentStatus === 'IN_REVIEW' ? 'بانتظار قرار المراجعة.' :
      currentStatus === 'BLOCKED' ? 'راجع سبب التوقف قبل استئناف التنفيذ.' :
      currentStatus === 'TODO' ? 'بانتظار بدء التنفيذ.' :
      allowedNext.includes('IN_REVIEW') ? 'أرسل نتيجة التنفيذ للمراجعة.' :
      allowedNext.includes('COMPLETED') ? 'سجّل الإكمال بعد تنفيذ المطلوب.' : '');

  const runSave = async (patch: Partial<EditorialTask>, successMessage?: string) => {
    setBusy(true);
    setActionError('');
    try {
      const ok = await onSaveTask({ id: task.id, ...patch });
      if (ok === false || (patch.status && ok !== true)) {
        setActionError('لم يؤكد الخادم التعديل. راجع البيانات وحاول مجدداً.');
        return false;
      }
      if (patch.status) confirmStatus(task.id, currentStatus, normalizeTaskStatus(patch.status), ok);
      if (successMessage) notify({ type: 'success', message: successMessage });
      return true;
    } catch (err: any) {
      setActionError(err?.message || 'تعذر حفظ التعديل');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleTransition = async (next: CanonicalTaskStatus) => {
    if (next === 'BLOCKED') {
      setBlockFormOpen(true);
      setActionError('');
      return;
    }
    if ((next === 'IN_REVIEW' || next === 'COMPLETED') && completionBlockers.length > 0) {
      setActionError(completionBlockers[0]);
      return;
    }
    const patch: Partial<EditorialTask> = { status: next as TaskStatus,
      ...(canExplainTransition && historyReason.trim() ? { historyReason: historyReason.trim() } : {}) };
    if (noteDirty) patch.deliveryNote = deliveryNote.trim() || undefined;
    if (cfDirty) patch.customFieldValues = cfValues;
    if (await runSave(patch, `تم تحديث الحالة إلى «${statusLabel(next, 'task')}»`)) setHistoryReason('');
  };

  const handleConfirmBlock = async (e: React.FormEvent) => {
    e.preventDefault();
    const reason = blockReason.trim();
    if (workflow?.requireBlockedReason && !reason) {
      setActionError('اذكر سبب تعطل المهمة قبل حفظ الحالة.');
      return;
    }
    const ok = await runSave({ status: 'BLOCKED', blockedReason: reason || undefined }, 'تم تسجيل توقف المهمة');
    if (ok) setBlockFormOpen(false);
  };

  const handleToggleChecklist = async (itemId: string) => {
    if (!canEditExecution || busy || pending) return;
    const nextChecklist = checklist.map((item) =>
      item.id === itemId ? { ...item, done: !item.done } : item,
    );
    await runSave({ checklist: nextChecklist });
  };

  const handleSaveDeliveryNote = async () => {
    if (!canEditExecution || busy || pending || !noteDirty) return;
    await runSave({ deliveryNote: deliveryNote.trim() || undefined }, 'تم حفظ ملاحظة التسليم');
  };

  const handleSaveCustomFields = async () => {
    if (!canEditExecution || busy || pending || !cfDirty) return;
    const err = customFieldsValueError(customFields, cfValues, 'update', task.categoryId);
    if (err) {
      setActionError(err);
      return;
    }
    await runSave({ customFieldValues: cfValues }, 'تم حفظ الحقول المخصصة');
  };

  const uploadDeliverable = async (file: File) => {
    if (!canEditExecution || uploading || busy) throw new Error('رفع الملف غير متاح الآن');
    if (deliverables.length >= 20) {
      throw new Error('الحد الأقصى 20 مرفق تسليم للمهمة.');
    }
    setUploading(true);
    setActionError('');
    try {
      const res = await fetch('/api/v1/work/upload', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'X-NRCS-Client': 'web',
          'Content-Type': file.type || 'application/octet-stream',
          'X-File-Name': encodeURIComponent(file.name),
        },
        body: file,
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.deliverable) {
        throw new Error(body?.error || body?.message || `فشل رفع الملف (${res.status})`);
      }
      const nextDeliverables: TaskDeliverable[] = [...deliverables, body.deliverable];
      if (!await runSave({ deliverables: nextDeliverables }, `تم إرفاق «${file.name}»`)) throw new Error('لم يؤكد الخادم إرفاق الملف');
    } catch (err: any) {
      setActionError(err?.message || 'تعذر رفع ملف التسليم');
      throw err;
    } finally {
      setUploading(false);
    }
  };

  const handleUploadDeliverable = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) { try { await uploadDeliverable(file); } catch (error) { setActionError(error instanceof Error ? error.message : 'تعذر رفع ملف التسليم'); } }
  };

  const handleAddLink = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = linkUrl.trim();
    if (!/^https?:\/\/\S+$/i.test(url)) {
      setActionError('أدخل رابطاً صالحاً يبدأ بـ http:// أو https://');
      return;
    }
    if (deliverables.length >= 20) {
      setActionError('الحد الأقصى 20 مرفق تسليم للمهمة.');
      return;
    }
    const item: TaskDeliverable = {
      id: newId('dlv'),
      kind: 'link',
      name: linkName.trim() || url,
      url,
    };
    const ok = await runSave({ deliverables: [...deliverables, item] }, 'تمت إضافة رابط التسليم');
    if (ok) {
      setLinkName('');
      setLinkUrl('');
      setLinkFormOpen(false);
    }
  };

  const handleRemoveDeliverable = async (item: TaskDeliverable) => {
    const ok = await confirmDialog({
      title: 'حذف مرفق التسليم',
      message: `حذف «${item.name}» من مخرجات هذه المهمة؟`,
      confirmLabel: 'حذف',
      danger: true,
    });
    if (!ok) return;
    await runSave({ deliverables: deliverables.filter((d) => d.id !== item.id) }, 'تم حذف مرفق التسليم');
  };

  const transitionButtonMeta = (next: CanonicalTaskStatus): { label: string; className: string; icon?: React.ReactNode } => {
    switch (next) {
      case 'IN_PROGRESS':
        return {
          label: currentStatus === 'TODO' ? 'بدء التنفيذ الآن' : currentStatus === 'IN_REVIEW' ? 'إرجاع للتعديل' : isTaskClosed(currentStatus) ? 'إعادة الفتح للعمل' : 'استئناف التنفيذ',
          className: 'bg-blue-600 hover:bg-blue-700 text-white',
          icon: <Play className="w-3.5 h-3.5" aria-hidden="true" />,
        };
      case 'IN_REVIEW':
        return {
          label: 'إرسال للمراجعة',
          className: currentStatus === 'IN_PROGRESS' ? 'bg-blue-600 hover:bg-blue-700 text-white' : 'bg-white border border-blue-300 text-blue-700 hover:bg-blue-50',
          icon: <Send className="w-3.5 h-3.5 rotate-180" aria-hidden="true" />,
        };
      case 'COMPLETED':
        return {
          label: 'إكمال المهمة',
          className: 'bg-emerald-600 hover:bg-emerald-700 text-white',
          icon: <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />,
        };
      case 'BLOCKED':
        return {
          label: 'تسجيل توقف / عائق',
          className: 'bg-amber-50 border border-amber-300 text-amber-900 hover:bg-amber-100',
          icon: <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />,
        };
      case 'TODO':
        return {
          label: isTaskClosed(currentStatus) ? 'إعادة فتح المهمة' : 'إعادة للانتظار',
          className: 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-50',
        };
      case 'CANCELLED':
        return {
          label: 'إلغاء المهمة',
          className: 'bg-white border border-rose-200 text-rose-700 hover:bg-rose-50',
        };
    }
  };

  const hasContext = !!task.relatedEntityId && !!task.relatedEntityType && task.relatedEntityType !== 'GENERAL';
  const snap = task.contextSnapshot;
  const contextKindLabel = RELATED_ENTITY_LABELS[snap?.kind || task.relatedEntityType || ''] || 'سجل مرتبط';
  const contextTitle = snap?.title || task.relatedEntityTitle || 'بلا عنوان';
  const contextOpenable = !!relatedPath && !!onOpenLink && canOpenWorkTarget(currentUser, relatedPath);
  const disabled = busy || pending;
  const canEditOwnDetails = !canManage && canEditExecution &&
    !assignedWorkOnly(perm => RbacService.hasPermission(currentUser, perm)) && mayEditOwnTaskDetails(task, currentUser.id, workflow);
  const ownDetails = canEditOwnDetails && detailsDraft?.id === task.id ? detailsDraft : undefined;
  const updateOwnDetails = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!ownDetails || !ownDetails.title.trim() || disabled) return;
    if (task.title !== ownDetails.originalTitle || (task.description || '') !== ownDetails.originalDescription) {
      setActionError('تغيّرت بيانات المهمة. ألغِ التعديل وافتح أحدث نسخة.');
      return;
    }
    if (await runSave({ title: ownDetails.title.trim(), description: ownDetails.description.trim() }, 'حُفظ تعديل المهمة.')) {
      setDetailsDraft(undefined);
    }
  };


  return (
    <>
    {canEditExecution && <VoiceNoteRecorder key={task.id}
      disabled={disabled || uploading || deliverables.length >= 20 || accessPending}
      onRecorded={uploadDeliverable} portalHost={accessPending ? null : voiceHost} suspendCapture={accessPending} />}
    {accessPending ? <p role="status" className="rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-700">جارٍ التحقق من صلاحية عرض المهمة…</p> : (
    <div
      className={inline ? 'sticky top-3 min-w-0 self-start' : 'fixed inset-0 z-50 flex justify-end bg-slate-900/50 backdrop-blur-xs'}
      onMouseDown={inline ? undefined : (event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={drawerRef}
        role={inline ? 'region' : 'dialog'}
        aria-modal={inline ? undefined : true}
        aria-labelledby={titleId}
        tabIndex={-1}
        data-testid="task-detail-drawer"
        onKeyDown={inline ? (event) => {
          if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing ||
              (event.target instanceof HTMLElement && event.target.closest('[role="dialog"], [role="alertdialog"]'))) return;
          event.preventDefault();
          event.stopPropagation();
          onClose();
        } : undefined}
        className={inline
          ? 'relative flex max-h-[calc(100dvh-9rem)] min-h-52 w-full min-w-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white'
          : 'relative flex h-full w-full max-w-2xl flex-col border-r border-slate-200 bg-white shadow-2xl outline-hidden'}
      >
        {/* Header */}
        <header className="shrink-0 px-5 py-4 border-b border-slate-200 bg-slate-50/80 space-y-2.5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant={statusVariant(currentStatus)} size="sm">
                  <span className="inline-block" ref={statusRef(task.id, currentStatus)}>{statusLabel(currentStatus, 'task')}</span>
                </Badge>
                <Badge variant={priorityVariant(task.priority)} size="sm">
                  {priorityLabel(task.priority)}
                </Badge>
                {category && (
                  <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-2xs font-bold ${CATEGORY_BADGE_CLASS[category.color]}`}>
                    {category.name}
                  </span>
                )}
                {(task.recurrence || task.recurrenceSourceId) && (
                  <span className="rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 text-2xs font-bold text-blue-800">
                    {task.recurrenceSourceId ? 'موعد من مهمة دورية' : 'مهمة دورية · ' + TASK_RECURRENCE_LABELS[task.recurrence!.frequency]}
                  </span>
                )}
                {overdueLabel && (
                  <span className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200 text-2xs font-bold">
                    متأخرة منذ {overdueLabel}
                  </span>
                )}
              </div>
              <h2 id={titleId} ref={headingRef} tabIndex={inline ? -1 : undefined} className="text-base sm:text-lg font-bold text-slate-900 leading-snug wrap-anywhere">
                <bdi dir="auto" className="[overflow-wrap:anywhere]">{task.title}</bdi>
              </h2>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {canManage && onEdit && (
                <button
                  type="button"
                  onClick={() => onEdit(task)}
                  aria-label="تعديل بيانات المهمة"
                  title="تعديل بيانات المهمة"
                  className="min-w-11 min-h-11 flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-200/70"
                >
                  <Edit2 className="w-4 h-4" aria-hidden="true" />
                </button>
              )}
              {canEditOwnDetails && !ownDetails && <button type="button" aria-label="تعديل بيانات المهمة" title="تعديل بيانات المهمة"
                className="flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100"
                disabled={disabled} onClick={() => setDetailsDraft({ id: task.id, title: task.title, originalTitle: task.title,
                  description: task.description || '', originalDescription: task.description || '' })}>
                <Edit2 className="h-4 w-4" aria-hidden="true" />
              </button>}
              {canManage && onDelete && (
                <button
                  type="button"
                  onClick={() => onDelete(task)}
                  aria-label="حذف المهمة"
                  title="حذف المهمة"
                  className="min-w-11 min-h-11 flex items-center justify-center rounded-lg text-rose-600 hover:bg-rose-50"
                >
                  <Trash2 className="w-4 h-4" aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label="إغلاق تفاصيل المهمة"
                title="إغلاق"
                className="min-w-11 min-h-11 flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-200/70"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {workspacePin && <button type="button" aria-pressed={workspacePin.pinned}
            onClick={workspacePin.toggle}
            className="inline-flex min-h-11 items-center gap-2 self-start rounded-lg border border-slate-200 px-3 text-xs font-semibold text-slate-700 hover:bg-white focus-visible:outline-2 focus-visible:outline-blue-700">
            <Pin size={15} aria-hidden="true" />
            {workspacePin.pinned ? 'إلغاء تثبيت تبويب المهمة' : 'تثبيت المهمة في تبويبات العمل'}
          </button>}
          {/* Meta strip */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-600">
            <span className="inline-flex items-center gap-1">
              <UserIcon className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
              المسؤول: <strong className="text-slate-800">{assigneeName}</strong>
            </span>
            <span>
              المُكلِّف: <strong className="text-slate-800">{creatorName}</strong>
            </span>
            <WorkCreatedAt createdAt={task.createdAt} />
            <span className="inline-flex items-center gap-1 tabular-nums">
              <Clock className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
              الاستحقاق: <strong className={overdueLabel ? 'text-amber-800' : 'text-slate-800'}>{formatDateTime(task.dueDate)}</strong>
            </span>
          </div>

          {elapsedSeconds !== null && (
            <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums text-slate-600 pt-1 border-t border-slate-200/70">
              <span className="inline-flex items-center gap-1.5">
                {task.execution?.runningSince && !isTaskClosed(currentStatus) && (
                  <span className="w-2 h-2 rounded-full bg-blue-600 animate-pulse" aria-hidden="true" />
                )}
                مدة التنفيذ الفعلي: <strong className="text-slate-900">{taskDurationLabel(activeSeconds)}</strong>
              </span>
              <span>
                المدة الكلية منذ البدء: <strong className="text-slate-900">{taskDurationLabel(elapsedSeconds)}</strong>
              </span>
            </div>
          )}
        </header>

        {/* Scrollable Workspace Body */}
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain p-5">
          {nextAction && <p className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900">
            <strong className="me-2">الإجراء التالي</strong>{nextAction}
          </p>}
          {task.cgOrigin && <section aria-label="إنجاز جسر الجرافيك" className="space-y-2 rounded-lg border border-slate-200 p-3">
            <h3 className="font-semibold">إنجاز جسر الجرافيك</h3>
            <CgWorkStatusControl key={task.id} task={task} user={currentUser} disabled={disabled} />
          </section>}
          <WorkFocusRecordLinks kind="tasks" recordId={task.id} />
          {currentStatus === 'COMPLETED' && task.completedAt && !task.cgOrigin && taskAssigneeId(task) === currentUser.id &&
            onOpenLink && RbacService.canOpenScreen(currentUser, 'work-log') && (
              <WorkspaceAssistant key={currentUser.id + ':' + task.id} taskId={task.id} onNavigate={onOpenLink} />
            )}
          {/* Blocked reason callout */}
          {currentStatus === 'BLOCKED' && task.blockedReason && (
            <div role="status" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" aria-hidden="true" />
              <div>
                <strong className="block mb-0.5">سبب التوقف المسجّل:</strong>
                <p className="whitespace-pre-line">{task.blockedReason}</p>
              </div>
            </div>
          )}

          {/* Always-visible action/upload error banner (Wave 3 Minor #1) */}
          {actionError && (
            <p role="alert" className="text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
              {actionError}
            </p>
          )}

          <TaskActivityTimeline key={'task-timeline-' + task.id} task={task} userNames={userNameById} pending={pending} />

          {/* One-Click Status Action Bar & Promote to Assignment */}
          {(canClaim || allowedNext.length > 0 || (canPromoteToCard && !!onPromoteToCard && !isTaskClosed(currentStatus) && task.relatedEntityType !== 'CARD')) && (
            <section aria-label="إجراءات حالة المهمة" className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-3">
              {canExplainTransition && allowedNext.length > 0 && <label className="block text-xs font-semibold text-slate-700">
                سبب التغيير (اختياري)
                <input type="text" value={historyReason} maxLength={TASK_HISTORY_REASON_LIMIT} disabled={disabled}
                  onChange={(event) => setHistoryReason(event.target.value)}
                  className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm focus-visible:outline-2 focus-visible:outline-blue-600" />
              </label>}
              <div className="flex flex-wrap items-center gap-2">
                {canClaim && onClaim && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => void onClaim(task)}
                    className="inline-flex items-center gap-1.5 min-h-11 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50"
                  >
                    <CheckSquare className="w-4 h-4" aria-hidden="true" />
                    استلام المهمة
                  </button>
                )}
                {allowedNext.map((next) => {
                  const meta = transitionButtonMeta(next);
                  return (
                    <button
                      key={next}
                      type="button"
                      disabled={disabled}
                      onClick={() => void handleTransition(next)}
                      className={`inline-flex items-center gap-1.5 min-h-11 px-3.5 rounded-xl text-xs font-bold transition-colors disabled:opacity-50 ${meta.className}`}
                    >
                      {meta.icon}
                      {meta.label}
                    </button>
                  );
                })}
                {canPromoteToCard && onPromoteToCard && !isTaskClosed(currentStatus) && task.relatedEntityType !== 'CARD' && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onPromoteToCard(task)}
                    className="inline-flex items-center gap-1.5 min-h-11 px-3.5 rounded-xl border border-violet-300 bg-violet-50 hover:bg-violet-100 text-violet-800 text-xs font-bold transition-colors disabled:opacity-50"
                  >
                    <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                    تحويل إلى تكليف متعدد الخطوات
                  </button>
                )}
              </div>

              {blockFormOpen && (
                <form onSubmit={handleConfirmBlock} className="rounded-xl border border-amber-200 bg-white p-3 space-y-2">
                  <label htmlFor="drawer-block-reason" className="block text-xs font-bold text-slate-800">
                    سبب التوقف أو العائق {workflow?.requireBlockedReason ? '(مطلوب)' : '(اختياري)'}
                  </label>
                  <textarea
                    id="drawer-block-reason"
                    rows={2}
                    maxLength={500}
                    value={blockReason}
                    onChange={(e) => setBlockReason(e.target.value)}
                    placeholder="وضّح ما يعطّل تنفيذ المهمة..."
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs bg-white"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      disabled={disabled}
                      className="min-h-10 px-3.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold disabled:opacity-50"
                    >
                      تأكيد التوقف
                    </button>
                    <button
                      type="button"
                      onClick={() => setBlockFormOpen(false)}
                      className="min-h-10 px-3 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700"
                    >
                      تراجع
                    </button>
                  </div>
                </form>
              )}

              {completionBlockers.length > 0 && (
                <div data-testid="task-completion-gates" className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-900 space-y-1">
                  <p className="font-bold flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-700" aria-hidden="true" />
                    متطلبات قبل التسليم أو الإكمال:
                  </p>
                  <ul className="list-disc list-inside space-y-0.5 text-2xs">
                    {completionBlockers.map((msg, i) => (
                      <li key={i}>{msg}</li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}

          {/* Instructions & Safe Context */}
          <section className="space-y-3">
            <h3 className="text-xs font-bold text-slate-800">التعليمات والتفاصيل</h3>
            {ownDetails ? <form className="grid gap-3" onSubmit={event => void updateOwnDetails(event)} aria-label="تعديل بيانات مهمتي">
              <fieldset disabled={disabled} className="grid min-w-0 gap-1 text-sm font-semibold">
                <label htmlFor={titleId + '-task-title'}>عنوان المهمة</label>
                <TaskWritingField label="العنوان" value={ownDetails.title} maxLength={240}
                  onChange={title => setDetailsDraft({ ...ownDetails, title })}>
                  <input id={titleId + '-task-title'} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3" autoFocus value={ownDetails.title}
                    onChange={event => setDetailsDraft({ ...ownDetails, title: event.target.value })} maxLength={240} required />
                </TaskWritingField>
                <label htmlFor={titleId + '-task-description'}>وصف المهمة</label>
                <TaskWritingField label="الوصف" value={ownDetails.description} maxLength={4000}
                  onChange={description => setDetailsDraft({ ...ownDetails, description })}>
                  <textarea id={titleId + '-task-description'} className="min-h-24 resize-y rounded-lg border border-slate-300 bg-white p-3" value={ownDetails.description}
                    onChange={event => setDetailsDraft({ ...ownDetails, description: event.target.value })} maxLength={4000} />
                </TaskWritingField>
              </fieldset>
              <div className="flex flex-wrap gap-2">
                <button type="submit" disabled={disabled || !ownDetails.title.trim() ||
                  (ownDetails.title === ownDetails.originalTitle && ownDetails.description === ownDetails.originalDescription)}
                  className="min-h-11 rounded-lg bg-blue-700 px-4 font-semibold text-white disabled:opacity-50">حفظ التعديل</button>
                <button type="button" disabled={disabled} onClick={() => setDetailsDraft(undefined)}
                  className="min-h-11 rounded-lg border border-slate-300 px-4 font-semibold">إلغاء</button>
              </div>
            </form> : task.description ? (
              <p className="text-xs text-slate-700 whitespace-pre-line leading-relaxed bg-slate-50/60 border border-slate-200 rounded-xl p-3.5">
                {task.description}
              </p>
            ) : (
              <p className="text-xs text-slate-500">لا توجد تعليمات إضافية لهذه المهمة.</p>
            )}

            {hasContext && (
              <div
                data-testid={contextOpenable ? 'work-context-link-card' : 'work-context-badge'}
                className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-1.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs font-bold text-slate-800">
                      {contextOpenable ? (
                        <Link2 className="w-3.5 h-3.5 text-blue-600 shrink-0" aria-hidden="true" />
                      ) : (
                        <Lock className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
                      )}
                      <span>{contextKindLabel}: {contextTitle}</span>
                    </div>
                    {(snap?.subtitle || snap?.targetAt) && (
                      <p className="text-2xs text-slate-500 tabular-nums">
                        {[snap?.subtitle, snap?.targetAt ? formatDateTime(snap.targetAt) : ''].filter(Boolean).join(' · ')}
                      </p>
                    )}
                  </div>
                  {contextOpenable && (
                    <button
                      type="button"
                      onClick={() => onOpenLink(relatedPath)}
                      className="shrink-0 inline-flex items-center gap-1 min-h-10 px-3 rounded-lg bg-blue-50 text-blue-700 hover:bg-blue-100 text-xs font-bold"
                    >
                      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                      فتح المصدر
                    </button>
                  )}
                </div>
                {snap?.excerpt && <p className="text-xs text-slate-600 leading-relaxed">{snap.excerpt}</p>}
              </div>
            )}
          </section>

          {/* Custom Fields */}
          {fields.length > 0 && (
            <section className="space-y-2.5 rounded-2xl border border-slate-200 p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-slate-800">الحقول المخصصة</h3>
                {canEditExecution && cfDirty && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => void handleSaveCustomFields()}
                    className="min-h-9 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-2xs font-bold disabled:opacity-50"
                  >
                    حفظ الحقول
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {fields.map(field => <TaskCustomFieldInput key={field.id} field={field} value={cfValues[field.id]}
                  disabled={!canEditExecution || disabled}
                  onChange={value => setCfValues(previous => ({ ...previous, [field.id]: value }))} />)}
              </div>
            </section>
          )}

          {/* Interactive Checklist */}
          {checklist.length > 0 && (
            <section className="space-y-2.5 rounded-2xl border border-slate-200 p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                  <CheckSquare className="w-4 h-4 text-emerald-600" aria-hidden="true" />
                  قائمة التحقق
                </h3>
                <span className="text-xs font-bold tabular-nums text-slate-600">
                  {checklistDone} / {checklist.length}
                </span>
              </div>
              <div
                className="h-2 rounded-full bg-slate-100 overflow-hidden"
                role="progressbar"
                aria-label="تقدم قائمة التحقق"
                aria-valuemin={0}
                aria-valuemax={checklist.length}
                aria-valuenow={checklistDone}
              >
                <div
                  className="h-full bg-emerald-500 transition-all"
                  style={{ width: `${(checklistDone / checklist.length) * 100}%` }}
                />
              </div>
              <ul className="divide-y divide-slate-100">
                {checklist.map((item) => (
                  <li key={item.id}>
                    <label className="flex items-center gap-2.5 min-h-11 py-1.5 text-xs text-slate-800 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={item.done}
                        disabled={!canEditExecution || disabled}
                        onChange={() => void handleToggleChecklist(item.id)}
                        className="size-4 accent-emerald-600 shrink-0"
                      />
                      <span className={`flex-1 ${item.done ? 'line-through text-slate-600' : ''}`}>
                        {item.text}
                      </span>
                      {item.done && item.doneAt && (
                        <span className="text-2xs text-slate-600 tabular-nums shrink-0">
                          {formatDateTime(item.doneAt)}
                        </span>
                      )}
                    </label>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {!!task.dependsOnTaskIds?.length && <section aria-label="متطلبات بدء المهمة" className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3">
            <h3 className="text-xs font-bold text-slate-800">المهام السابقة المطلوبة</h3>
            <p className="text-xs text-slate-600">يجب إكمال هذه المهام قبل بدء التنفيذ أو المراجعة أو الإكمال.</p>
            <ul className="space-y-1 text-xs text-slate-700">{task.dependsOnTaskIds.map(id => { const predecessor = apiService.getTasks().find(item => item.id === id); return <li key={id}>{predecessor ? <>{predecessor.title} · {normalizeTaskStatus(predecessor.status) === 'COMPLETED' ? 'مكتملة' : 'بانتظار الإكمال'}</> : 'مهمة سابقة غير متاحة ضمن صلاحياتك'}</li>; })}</ul>
          </section>}

          {/* Deliverables & Handoff Box */}
          <ArchiveAttachments key={task.id} type="tasks" recordId={task.id} />
          <section className="space-y-3 rounded-2xl border border-slate-200 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                <Paperclip className="w-4 h-4 text-blue-600" aria-hidden="true" />
                مخرجات العمل وملاحظة التسليم ({deliverables.length})
              </h3>
              {canEditExecution && (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    onChange={(e) => void handleUploadDeliverable(e)}
                    className="sr-only"
                    aria-label="رفع ملف تسليم"
                  />
                  <button
                    type="button"
                    disabled={disabled || uploading}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 min-h-10 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold disabled:opacity-50"
                  >
                    {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Upload className="w-3.5 h-3.5" aria-hidden="true" />}
                    {uploading ? 'جارٍ الرفع…' : 'رفع ملف تسليم'}
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => setLinkFormOpen((v) => !v)}
                    className="inline-flex items-center gap-1.5 min-h-10 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold disabled:opacity-50"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    إضافة رابط تسليم
                  </button>
                </div>
              )}
            </div>

            {canEditExecution && <ExternalLinkPanel key={`drop:${task.id}`} kind="work" targetCollection="tasks" targetId={task.id} />}

            {canEditExecution && <div ref={setVoiceHost} />}

            {linkFormOpen && canEditExecution && (
              <form onSubmit={handleAddLink} className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    maxLength={240}
                    value={linkName}
                    onChange={(e) => setLinkName(e.target.value)}
                    placeholder="اسم المخرج (مثلاً: النسخة النهائية)"
                    aria-label="اسم رابط التسليم"
                    className="min-h-10 px-3 rounded-lg border border-slate-300 bg-white text-xs"
                  />
                  <input
                    type="url"
                    required
                    value={linkUrl}
                    onChange={(e) => setLinkUrl(e.target.value)}
                    placeholder="https://..."
                    aria-label="رابط التسليم"
                    dir="ltr"
                    className="min-h-10 px-3 rounded-lg border border-slate-300 bg-white text-xs text-left"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    disabled={disabled || !linkUrl.trim()}
                    className="min-h-10 px-3.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold disabled:opacity-50"
                  >
                    حفظ الرابط
                  </button>
                  <button
                    type="button"
                    onClick={() => setLinkFormOpen(false)}
                    className="min-h-10 px-3 rounded-lg border border-slate-300 text-xs text-slate-700"
                  >
                    إلغاء
                  </button>
                </div>
              </form>
            )}

            {deliverables.length === 0 ? (
              <p className="text-2xs text-slate-500">لم تُرفق مخرجات بعد.</p>
            ) : (
              <ul className="space-y-2">
                {deliverables.map((d) => {
                  const ownerId = d.addedById || d.uploadedById;
                  const ownerName = d.addedByName || d.uploadedByName || (ownerId ? userNameById.get(ownerId) : '');
                  const canRemove = canManage || (canEditExecution && ownerId === currentUser.id);
                  return (
                    <li key={d.id} className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2">
                      <div className="min-w-0 flex items-center gap-2">
                        {d.kind === 'file' ? (
                          <FileText className="w-4 h-4 text-blue-600 shrink-0" aria-hidden="true" />
                        ) : (
                          <Link2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                        )}
                        <div className="min-w-0">
                          <a
                            href={d.url}
                            target="_blank"
                            rel="noreferrer"
                            className="block text-xs font-bold text-blue-700 hover:underline truncate"
                          >
                            {d.name}
                          </a>
                          <div className="flex flex-wrap items-center gap-2 text-2xs text-slate-500 tabular-nums">
                            {d.sizeBytes ? <span>{formatBytes(d.sizeBytes)}</span> : null}
                            {ownerName ? <span>بواسطة {ownerName}</span> : null}
                            {d.addedAt ? <span>{formatDateTime(d.addedAt)}</span> : null}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <a
                          href={d.url}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={`فتح ${d.name}`}
                          className="min-w-10 min-h-10 flex items-center justify-center rounded-lg text-slate-500 hover:text-blue-700 hover:bg-blue-50"
                        >
                          <ExternalLink className="w-4 h-4" aria-hidden="true" />
                        </a>
                        {canRemove && (
                          <button
                            type="button"
                            disabled={disabled}
                            onClick={() => void handleRemoveDeliverable(d)}
                            aria-label={`حذف ${d.name}`}
                            className="min-w-10 min-h-10 flex items-center justify-center rounded-lg text-slate-600 hover:text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                          >
                            <Trash2 className="w-4 h-4" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            {/* Delivery Note */}
            <div className="space-y-1.5 pt-2 border-t border-slate-100">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="drawer-delivery-note" className="text-xs font-bold text-slate-700">
                  ملخص ما تم إنجازه / ملاحظات التسليم
                </label>
                <span className="text-2xs text-slate-600 tabular-nums">{deliveryNote.length}/2000</span>
              </div>
              <textarea
                id="drawer-delivery-note"
                rows={3}
                maxLength={2000}
                disabled={!canEditExecution || disabled}
                value={deliveryNote}
                onChange={(e) => setDeliveryNote(e.target.value)}
                placeholder="اكتب ملخص الإنجاز أو أي ملاحظات للمراجع…"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-800 disabled:bg-slate-50"
              />
              {canEditExecution && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={disabled || !noteDirty}
                    onClick={() => void handleSaveDeliveryNote()}
                    className="min-h-10 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold disabled:opacity-40"
                  >
                    حفظ ملاحظة التسليم
                  </button>
                </div>
              )}
            </div>
          </section>

          {/* Team Comments & @mentions */}
          <div className="rounded-2xl border border-slate-200 p-4">
            <CommentThread
              target={{ kind: 'task', id: task.id, title: task.title }}
              currentUser={currentUser}
              users={users}
              title="تعليقات المهمة والإشارات"
            />
          </div>
        </div>
      </div>
    </div>
    )}
    </>
  );
};

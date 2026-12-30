import { GregorianDateField } from '../common/GregorianDateReadback';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowRight, CheckCircle2, Copy, ExternalLink, FileText, Gavel, LayoutTemplate, Link2, Lock, Paperclip, Pencil, Play, Send, Sparkles, Undo2, UserPlus, Users, X } from 'lucide-react';
import { ExternalLinkPanel } from '../common/ExternalLinkPanel';
import { WorkCreatedAt } from '../common/WorkCreatedAt';
import { useConfirmedStatusMotion } from '../common/useConfirmedStatusMotion';
import { WorkFocusRecordLinks } from '../workFocus/WorkFocusRecordLinks';
import { VoiceNoteRecorder } from '../shared/VoiceNoteRecorder';
import { apiFetch } from '../../services/http';
import type { TaskDeliverable } from '../../shared/workContext';
import { dataStore } from '../../services/dataStore';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { RELATED_ENTITY_LABELS } from '../../services/taskBoard';
import { canOpenWorkTarget, cardTargetPath } from '../../services/workTargetAccess';
import { createDepartmentLabeler } from '../../services/departmentLabels';
import { CardBriefReview } from './CardBriefReview';
import { CardConsolidationControl } from './CardConsolidationControl';
import { PartialOutputDialog } from './PartialOutputDialog';
import { PartialReviewActions } from './PartialReviewActions';
import { CardTimingValues } from './CardTimingValues';
import { CardLogText, ScriptApprovalBadge, cardStateLabel, scriptApprovalLabel } from './CardReview';
import { MessageOriginLabel } from '../messages/MessageOriginLabel';
import { CommentThread } from '../comments/CommentThread';
import { claimCardStep, pendingStepDependencies, stepReceiptDeadline, stepReceiptPending, stepStartError } from '../../shared/cardExecution';
import { matchesQuery } from '../../shared/search';
import { newId } from '../../shared/ids';
import { fromLocalInputValue, stationTimeZone } from '../../shared/dates';
import { stepLaborMinutes } from '../../shared/cardExecutionTiming';
import { confirmDialog, promptDialog } from '../../services/dialogs';
import { confirmSaved } from '../../services/confirmSave';
import { notify } from '../../services/notify';
import { navigateTo } from '../../services/uiEvents';
import { copyTextToClipboard } from '../../services/clipboard';
import {
  CARD_STATE_NAMES,
  REVIEW_STEP_TYPES,
  canClaimStep,
  canGovernCard,
  canReviewCardStep,
  canReviewPartial,
  canRevisePartial,
  partialReviewFor,
  canSendBack,
  cardContributions,
  cardCloseError,
  cardHoldReason,
  cardKindName,
  cardProgress,
  cardState,
  complexityName,
  hasConfiguredWorkflow,
  isCardLate,
  isStepOpen,
  isStepOwnLate,
  openStepsBefore,
  sendBackTargets,
  stepAssigneeLabel,
  stepStatusName,
  stepTypeName,
  stepTypesOf,
  type CardLogEntry,
  type CardStep,
  type ProductionCard,
} from '../../shared/productionCards';
import { stationName, stationScope, stationsOf } from '../../shared/stations';
import { assignmentScope } from '../../shared/assignmentScope';
import { minutesLabel } from '../../shared/workload';
import { AR, countLabel } from '../../shared/arabicPlural';
import { CARD_STATE_STYLE, INPUT, LABEL, STEP_STATUS_STYLE, candidateLabel, cardCandidates, stepDeadline, when, useCardAssigneeDuty } from './cardUi';
import { buildCardWorkflowGraph, type WorkflowGraphNode } from '../../shared/workflowGraph';
import { WorkflowFlowchart } from '../workflow/WorkflowFlowchart';

interface CardDetailProps {
  card: ProductionCard;
  /** Back to the list of cards. */
  onClose: () => void;
  onEdit: (card: ProductionCard) => void;
  onOpenTarget?: (card: ProductionCard) => void;
  /** «حفظ كقالب»: turns this assignment's chain of steps into a reusable workflow template. */
  onSaveAsTemplate?: (card: ProductionCard) => void;
  now?: number;
}

const BTN = 'inline-flex items-center gap-1.5 min-h-11 px-3 py-2 rounded-lg text-xs font-bold disabled:opacity-50';
const MEDIA_TYPE_NAMES: Record<string, string> = { IMAGE: 'صورة', VIDEO: 'فيديو', AUDIO: 'صوت', DOCUMENT: 'وثيقة', PDF: 'PDF' };

/** The open panel under a step: finishing it, reporting a blocker, sending work back, or handing it to someone else. */
type ActionFeedback = { ok: boolean; text: string; pending?: boolean; stepId?: string };

function CardActionStatus({ feedback }: { feedback: ActionFeedback }) {
  const tone = feedback.pending ? 'border-blue-200 bg-blue-50 text-blue-900'
    : feedback.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
      : 'border-rose-200 bg-rose-50 text-rose-800';
  return <p role={feedback.ok || feedback.pending ? 'status' : 'alert'}
    className={'rounded-lg border p-2 text-sm font-semibold [overflow-wrap:anywhere] ' + tone}>{feedback.text}</p>;
}

type Panel = { stepId: string; kind: 'done' | 'block' | 'back' | 'reviewBack' | 'reassign' } | null;

/** One production card: its steps and handoffs, the script, the material and the documented trail. */
export const CardDetail: React.FC<CardDetailProps> = ({ card, onClose, onEdit, onOpenTarget, onSaveAsTemplate, now = Date.now() }) => {
  const duty = useCardAssigneeDuty();
  const settings = apiService.getSettings();
  const zone = useMemo(() => stationTimeZone(settings.defaultTimezone), [settings.defaultTimezone]);
  const labelDepartment = useMemo(createDepartmentLabeler, [settings]);
  const stations = stationsOf(settings);
  const stepTypes = stepTypesOf(settings);
  const actor = apiService.cardActor(card);
  const canViewMedia = RbacService.hasPermission(apiService.getCurrentUser(), 'media.view');
  const [message, setMessage] = useState<ActionFeedback | null>(null);
  const { confirmStatus, statusRef } = useConfirmedStatusMotion();
  const inFlight = useRef(false);
  const [actionPending, setActionPending] = useState(false);
  const messageRef = useRef<HTMLDivElement>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [partialTarget, setPartialTarget] = useState<{ stepId: string; reviseOutputId?: string } | null>(null);
  const [doneNote, setDoneNote] = useState('');
  const [doneMinutes, setDoneMinutes] = useState('');
  const [reason, setReason] = useState('');
  const [reviewDueAt, setReviewDueAt] = useState('');
  const [waitingOn, setWaitingOn] = useState('');
  const [backTo, setBackTo] = useState('');
  const [reassignTo, setReassignTo] = useState('');
  const [script, setScript] = useState('');
  const [note, setNote] = useState('');
  const [decision, setDecision] = useState(false);
  const [briefReviewOpen, setBriefReviewOpen] = useState(false);
  const [gaps, setGaps] = useState<string[]>([]);
  const [linkLabel, setLinkLabel] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [mediaQuery, setMediaQuery] = useState('');
  const [mediaPick, setMediaPick] = useState('');
  const [uploadingDeliverable, setUploadingDeliverable] = useState(false);

  useEffect(() => {
    setPanel(null);
    setPartialTarget(null);
    setMessage(null);
    setNote('');
    setDecision(false);
    setGaps([]);
    setBriefReviewOpen(false);
  }, [card.id]);
  // The editable copy follows the stored script (a colleague may have saved a newer one).
  useEffect(() => setScript(card.script || ''), [card.id, card.script]);
  // A message on the card is brought into view, wherever the action was taken.
  useEffect(() => {
    if (message && !message.stepId) messageRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [message]);

  const open = card.status === 'OPEN';
  const state = cardState(card);
  const late = isCardLate(card);
  const progress = cardProgress(card);
  const actionableSteps = open ? card.steps.filter(step => isStepOpen(step) &&
    (step.status === 'IN_REVIEW' || !stepStartError(card, step))) : [];
  const myNextStep = actionableSteps.find(step => step.assigneeId === actor.id);
  const nextStep = myNextStep ?? actionableSteps[0] ?? (open ? card.steps.find(isStepOpen) : undefined);
  const hold = cardHoldReason(card, stepTypes, Date.now(), stations);
  const isOwner = card.ownerId === actor.id;
  const worksOnCard = card.steps.some((s) => s.assigneeId === actor.id);
  const canEditScript = open && (actor.canManage || (actor.canWork && (worksOnCard || isOwner)));
  const canEditMaterial = canEditScript;
  const uploadVoiceNote = async (file: File) => {
    if (!canEditMaterial || uploadingDeliverable) throw new Error('رفع الملف غير متاح الآن');
    setUploadingDeliverable(true);
    try {
      const response = await apiFetch<{ deliverable: TaskDeliverable }>('/api/v1/work/upload', { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) }, body: file });
      apiService.updateCard(card.id, current => {
        if ((current.deliverables || []).length >= 20) throw new Error('الحد الأقصى 20 مرفق تسليم');
        return { ...current, deliverables: [...(current.deliverables || []), response.deliverable] };
      });
      if (!await confirmSaved('productionCards', card.id, 'أُرفقت الملاحظة الصوتية')) throw new Error('لم يؤكد الخادم إرفاق التسجيل');
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : 'تعذر إرفاق التسجيل' });
      throw error;
    } finally { setUploadingDeliverable(false); }
  };
  const canReassign = open && (actor.canManage || (isOwner && actor.canWork));
  const canDecide = actor.canManage || isOwner;
  const governs = canGovernCard(card, actor, stations);
  const closeBlocker = cardCloseError(card);
  const contributions = cardContributions(card, stepTypes);
  const latestDecision = [...(card.log || [])].reverse().find((e) => e.decision);

  // Colleagues a supervisor can hand work to (in the stations they follow), with how much open work each already holds.
  const people = useMemo(() => {
    if (!open) return [];
    const scope = stationScope(stations, actor);
    return cardCandidates().filter((p) => !p.stationId || scope.has(p.stationId));
    // The list is rebuilt when the card changes; colleagues and settings rarely change meanwhile.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card, open, actor.stationId]);
  const personLabel = (p: (typeof people)[number]) => [candidateLabel(p, stations), duty(p.id)].join(' · ');
  const eligibility = assignmentScope(apiService.getCurrentUser(), settings);
  const eligiblePeople = new Set(apiService.getUsers().filter(user => !eligibility.errorFor(user)).map(user => user.id));

  const library = useMemo(() => canViewMedia ? apiService.getMedia().filter((m: any) => !m.deletedAt) : [], [card.mediaIds, canViewMedia]);
  const attached = canViewMedia ? (card.mediaIds || []).map((id) => ({ id, item: library.find((m) => m.id === id) })) : [];
  const mediaMatches = useMemo(() => {
    const q = mediaQuery.trim();
    return library
      .filter((m) => !(card.mediaIds || []).includes(m.id))
      .filter((m) => !q || matchesQuery(q, m.title, m.originalName, m.fileName, m.tags))
      .slice(0, 40);
  }, [library, mediaQuery, card.mediaIds]);

  /** Saves locally, then tells the user once the server confirmed (an offline write says so instead). */
  const act = async (fn: () => ProductionCard | void, success: string, stepId?: string): Promise<boolean> => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setActionPending(true);
    setMessage(null);
    try {
      const submitted = fn();
      const result = await dataStore.awaitWrite('productionCards', card.id);
      if (result.ok) {
        if (submitted && stepId) {
          const before = card.steps.find(step => step.id === stepId);
          const after = submitted.steps.find(step => step.id === stepId);
          if (before && after) confirmStatus(card.id + '/' + stepId, before.status, after.status, result.ok);
        } else if (submitted && card.status !== submitted.status) {
          confirmStatus(card.id, card.status, submitted.status, result.ok);
        }
        setMessage({ ok: true, text: success, stepId });
      } else if (result.pending) {
        setMessage({ ok: false, pending: true, stepId, text: result.queued ?
          'حُفظ الإجراء على هذا الجهاز. سيُرسل عند عودة الاتصال.' :
          'لم يؤكد الخادم الإجراء بعد. سيُعاد إرساله تلقائيًا.' });
      } else {
        setMessage({ ok: false, stepId, text: result.message || 'رفض الخادم الإجراء. راجع حالة التكليف وصلاحياتك ثم أعد المحاولة.' });
      }
      return result.ok || result.pending === true;
    } catch (err) {
      setMessage({ ok: false, stepId, text: err instanceof Error ? err.message : 'تعذّر تنفيذ الإجراء.' });
      return false;
    } finally {
      inFlight.current = false;
      setActionPending(false);
    }
  };
  const removeReference = async (label: string, change: () => void, success: string) => {
    if (await confirmDialog({ title: 'إزالة من التكليف', message: label, confirmLabel: 'إزالة', danger: true })) act(change, success);
  };

  const setStep = (step: CardStep, changes: Partial<CardStep>, ok: string) => {
    if (changes.status === 'IN_PROGRESS' || changes.status === 'DONE') {
      const blocker = stepStartError(card, { ...step, ...changes });
      if (blocker) { setMessage({ ok: false, text: blocker, stepId: step.id }); return Promise.resolve(false); }
    }
    return act(() => apiService.updateCardStep(card.id, step.id, changes), ok, step.id);
  };

  const returnToWaiting = async (step: CardStep) => {
    const reason = await promptDialog({
      title: 'إعادة الخطوة إلى قائمة الانتظار',
      label: 'سبب تغيير الحالة',
      confirmLabel: 'إعادة إلى الانتظار',
      multiline: true,
      required: true,
    });
    if (!reason?.trim()) return;
    const saved = await act(() => apiService.updateCard(card.id, current => {
      const currentStep = current.steps.find(item => item.id === step.id);
      if (current.status !== 'OPEN' || currentStep?.status !== step.status || currentStep.assigneeId !== step.assigneeId) {
        throw new Error('تغيّرت الخطوة. راجع حالتها ثم أعد المحاولة.');
      }
      return {
        ...current,
        steps: current.steps.map(item => item.id === step.id
          ? { ...item, status: 'TODO', blockedReason: undefined, waitingOnId: undefined, waitingOnName: undefined }
          : item),
        log: [...(current.log || []), {
          id: newId('log'), kind: 'NOTE', stepId: step.id,
          text: `أُعيدت «${step.title || stepTypeName(stepTypes, step.type)}» إلى قائمة الانتظار. السبب: ${reason.trim()}`,
        }],
      };
    }), 'أُعيدت الخطوة إلى قائمة الانتظار', step.id);
    if (saved) focusStep(step.id);
  };

  const openPanel = (step: CardStep, kind: NonNullable<Panel>['kind']) => {
    setReason('');
    if (kind === 'reviewBack') setReviewDueAt('');
    if (kind === 'done') {
      setDoneNote(step.note || '');
      setDoneMinutes('');
    }
    if (kind === 'block') {
      const index = card.steps.findIndex((s) => s.id === step.id);
      const earlier = card.steps.slice(0, index).reverse().find((s) => s.status !== 'SKIPPED');
      setWaitingOn(earlier?.assigneeId && earlier.assigneeId !== actor.id ? earlier.assigneeId : '');
    }
    if (kind === 'back') setBackTo(sendBackTargets(card, step.id).at(-1)?.id || '');
    if (kind === 'reassign') setReassignTo('');
    setPanel({ stepId: step.id, kind });
  };

  const focusStep = (id: string) => {
    requestAnimationFrame(() => {
      const item = document.getElementById(`card-step-${id}`);
      item?.scrollIntoView({ block: 'center' });
      item?.focus();
    });
  };

  const manageStep = (node: WorkflowGraphNode) => focusStep(node.id.slice('step:'.length));

  /** What happens next once this step is done, said only after the server confirmed it. */
  const handoffText = (step: CardStep) => {
    const pending = openStepsBefore(card, step.id);
    if (pending.length) return `سُجّل الإنجاز؛ لا يصل التسليم قبل اكتمال «${stepTypeName(stepTypes, pending[0].type)}»`;
    const index = card.steps.findIndex((s) => s.id === step.id);
    const next = card.steps.slice(index + 1).find(isStepOpen);
    if (!next) return `سُجّل الإنجاز؛ التكليف جاهز ووصل التنبيه إلى ${card.ownerName || 'صاحب القرار'}`;
    if (next.assigneeId) return `سُجّل الإنجاز ووصل التنبيه إلى ${next.assigneeName || 'صاحب المهمة التالية'}`;
    if (next.stationId) return `سُجّل الإنجاز ووصل التنبيه إلى زملاء محطة ${stationName(stations, next.stationId)}`;
    return 'سُجّل الإنجاز؛ المهمة التالية لم تُسند بعد';
  };

  const storePartialEvent = (entry: CardLogEntry, success: string) => act(() => apiService.updateCard(card.id, current => ({
    ...current,
    log: (current.log || []).some(existing => existing.id === entry.id) ? current.log : [...(current.log || []), entry],
  })), success, entry.partialReview ? undefined : entry.stepId);

  const deliverPartial = async (entry: CardLogEntry) => {
    const saved = await storePartialEvent(entry, entry.partial?.reviseOutputId
      ? 'سُجّل الإصدار الجديد مع الاحتفاظ بالتسليم السابق'
      : 'سُجّل التسليم الجزئي في سجل التكليف');
    if (saved) setPartialTarget(null);
    return saved;
  };

  const finish = async (step: CardStep) => {
    const blocker = stepStartError(card, step);
    if (blocker) { setMessage({ ok: false, text: blocker, stepId: step.id }); return; }
    const pending = openStepsBefore(card, step.id);
    if (pending.length && !step.reviewerId) {
      const names = pending.map((s) => `«${stepTypeName(stepTypes, s.type)}» (${stepAssigneeLabel(s, stations, labelDepartment)})`).join('، ');
      const go = await confirmDialog({ title: 'الخطوة السابقة لم تكتمل', message: `${names} لم تكتمل بعد. يُسجَّل إنجازك، ولا يصل التسليم إلى الخطوة التالية حتى تكتمل.`, confirmLabel: 'تسجيل الإنجاز', cancelLabel: 'تراجع' });
      if (!go) return;
    }
    const parsedMinutes = doneMinutes.trim() === '' ? undefined : Number(doneMinutes);
    if (parsedMinutes !== undefined && !Number.isFinite(parsedMinutes)) {
      setMessage({ ok: false, text: 'أدخل عدداً صحيحاً من دقائق العمل.', stepId: step.id });
      return;
    }
    const minutes = parsedMinutes === undefined ? undefined : Math.max(0, Math.round(parsedMinutes));
    const saved = step.reviewerId ? 'أُرسلت المخرجات للمراجعة' : handoffText(step);
    if (await act(() => apiService.finishCardStep(card.id, step.id, doneNote, minutes), saved, step.id)) setPanel(null);
  };

  const copy = async (text: string, success: string) => {
    const copied = await copyTextToClipboard(text);
    notify({ type: copied ? 'success' : 'error', message: copied ? success : 'تعذّر النسخ إلى الحافظة.' });
  };
  const copyAssignmentText = () => {
    const text = [
      card.title,
      card.brief,
      `الحالة: ${cardStateLabel(state)}`,
      state === 'READY' && scriptApprovalLabel(card),
      `الأولوية: ${card.priority === 'URGENT' ? 'عاجل' : 'عادي'}`,
      card.dueAt ? `موعد التسليم: ${when(card.dueAt)}` : '',
      ...card.steps.map((step, index) => `${index + 1}. ${stepTypeName(stepTypes, step.type)} — ${stepAssigneeLabel(step, stations, labelDepartment)} — ${stepStatusName(step.status)}${step.dueAt ? ` — ${stepDeadline(step, zone)}` : ''}`),
    ].filter(Boolean).join('\n');
    void copy(text, 'نُسخ نص التكليف.');
  };

  const block = async (step: CardStep) => {
    if (!reason.trim()) return;
    const who = people.find((p) => p.id === waitingOn)?.name;
    const ok = `سُجّل التعطل ووصل التنبيه إلى ${[card.ownerName || 'صاحب القرار', who].filter(Boolean).join(' و')}`;
    if (await setStep(step, { status: 'BLOCKED', blockedReason: reason.trim(), waitingOnId: waitingOn || undefined }, ok)) setPanel(null);
  };

  const sendBack = async (step: CardStep) => {
    const target = card.steps.find((s) => s.id === backTo);
    if (!target || !reason.trim()) return;
    const ok = `أُعيدت «${stepTypeName(stepTypes, target.type)}» ووصل السبب إلى ${stepAssigneeLabel(target, stations, labelDepartment)}`;
    if (await act(() => apiService.sendBackCardStep(card.id, target.id, reason, step.id), ok, step.id)) setPanel(null);
  };

  const returnReviewedStep = async (step: CardStep) => {
    const due = new Date(fromLocalInputValue(reviewDueAt, zone));
    if (!reason.trim() || !Number.isFinite(due.getTime())) return;
    if (await act(() => apiService.sendBackCardStep(card.id, step.id, reason, undefined, due.toISOString()), 'أُعيدت الخطوة للتعديل بالموعد الجديد', step.id)) setPanel(null);
  };

  const reassign = async (step: CardStep) => {
    if (!reassignTo) return;
    const destination = reassignTo.startsWith('s:') ? stationName(stations, reassignTo.slice(2))
      : people.find(person => person.id === reassignTo)?.name;
    if (!destination || !await confirmDialog({
      title: 'إعادة إسناد الخطوة',
      message: `نقل «${stepTypeName(stepTypes, step.type)}» إلى «${destination}»؟`,
      confirmLabel: 'نقل الإسناد',
    })) return;
    let changes: Partial<CardStep>;
    let ok: string;
    if (reassignTo.startsWith('s:')) {
      changes = { assigneeId: undefined, assigneeName: undefined, departmentId: undefined, stationId: reassignTo.slice(2) };
      ok = `صارت «${stepTypeName(stepTypes, step.type)}» متاحة لمحطة ${stationName(stations, reassignTo.slice(2))}`;
    } else {
      // The server takes the station from the new assignee.
      changes = {
        assigneeId: reassignTo,
        assigneeName: undefined,
        ...(actor.canManage ? { departmentId: undefined, stationId: undefined } : {}),
        status: step.receiptMinutes ? 'TODO' : step.status === 'BLOCKED' ? 'IN_PROGRESS' : step.status,
        blockedReason: undefined,
        waitingOnId: undefined,
      };
      ok = `أُسندت «${stepTypeName(stepTypes, step.type)}» إلى ${people.find((p) => p.id === reassignTo)?.name || 'الزميل'}${step.assigneeName ? ` ووصل التنبيه إلى ${step.assigneeName}` : ''}`;
    }
    if (await setStep(step, changes, ok)) setPanel(null);
  };

  const saveScript = async () => {
    // An approved script loses its approval when someone other than a supervisor changes it.
    if (card.scriptApproved && !actor.canManage) {
      const go = await confirmDialog({ title: 'النص معتمد', message: `تعديل النص يسحب اعتماده، ويصل تنبيه إلى ${card.ownerName || 'صاحب القرار'} ليعتمده من جديد.`, confirmLabel: 'حفظ وسحب الاعتماد', cancelLabel: 'تراجع' });
      if (!go) return;
    }
    act(() => apiService.updateCard(card.id, (c) => ({ ...c, script })), card.scriptApproved && !actor.canManage ? 'حُفظ النص وسُحب اعتماده؛ وصل التنبيه لصاحب القرار' : 'حُفظ النص');
  };

  const addLink = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = linkUrl.trim();
    if (!/^https?:\/\/\S+$/i.test(url)) {
      setMessage({ ok: false, text: 'الرابط يبدأ بـ http أو https' });
      return;
    }
    if (await act(() => apiService.updateCard(card.id, (c) => ({ ...c, links: [...(c.links || []), { label: linkLabel.trim() || url, url }] })), 'أُضيف الرابط')) {
      setLinkLabel('');
      setLinkUrl('');
    }
  };
  const attachMedia = async () => {
    if (!mediaPick) return;
    if (await act(() => apiService.updateCard(card.id, (c) => ({ ...c, mediaIds: [...new Set([...(c.mediaIds || []), mediaPick])] })), 'أُرفق الملف بالتكليف')) {
      setMediaPick('');
      setMediaQuery('');
    }
  };

  const reasonField = (id: string, label: string, placeholder: string) => (
    <div>
      <label htmlFor={id} className={LABEL}>{label}</label>
      <textarea id={id} rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={placeholder} className={INPUT} />
    </div>
  );
  const cancelButton = (
    <button type="button" onClick={() => setPanel(null)} className={`${BTN} border border-slate-200 text-slate-600`}>تراجع</button>
  );

  return (
    <article className="max-w-5xl mx-auto space-y-4">
      {briefReviewOpen && canEditScript && <CardBriefReview key={card.id} title={card.title} script={script}
        onClose={() => setBriefReviewOpen(false)} onUse={result => {
          setScript(result.brief);
          setGaps(result.gaps);
          setBriefReviewOpen(false);
          setMessage({ ok: true, text: 'أُدرج المقترح في مسودة النص. احفظه بعد المراجعة. الاعتماد يبقى للمحرر المسؤول.' });
        }} />}
      <header className="grid grid-cols-[minmax(0,1fr)] items-start gap-3 sm:flex sm:flex-wrap">
        <button type="button" onClick={onClose} className="shrink-0 justify-self-start inline-flex items-center gap-1.5 min-h-11 px-3 rounded-xl border border-slate-200 bg-white text-sm font-bold text-slate-700 hover:bg-slate-50">
          <ArrowRight className="w-4 h-4" />
          التكليفات
        </button>
        <div className="min-w-0 sm:flex-1">
          <h1 className="wrap-anywhere text-xl font-bold text-slate-900 leading-8">{card.title}</h1>
          <MessageOriginLabel origin={card.messageOrigin} />
          <p className="text-xs text-slate-500">تكليف — {cardKindName(card.kind, settings.cardKinds)}{card.ownerStationId ? ` — محطة ${stationName(stations, card.ownerStationId)}` : ''}</p>
        </div>
        <div className="flex min-w-0 flex-wrap gap-2">
          <button type="button" onClick={() => void copy(new URL(`/cards/${encodeURIComponent(card.id)}`, window.location.origin).toString(), 'نُسخ رابط التكليف.')} className={`${BTN} border border-slate-200 text-slate-700`}>
            <Link2 className="w-3.5 h-3.5" />نسخ الرابط
          </button>
          <button type="button" onClick={copyAssignmentText} className={`${BTN} border border-slate-200 text-slate-700`}>
            <Copy className="w-3.5 h-3.5" />نسخ النص
          </button>
        </div>
      </header>
      <WorkFocusRecordLinks kind="productionCards" recordId={card.id} />
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-6 space-y-5 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span ref={statusRef(card.id, card.status)} className={`px-2 py-0.5 rounded-md border font-bold ${CARD_STATE_STYLE[state]}`}>{cardStateLabel(state)}</span>
          {state === 'READY' && <ScriptApprovalBadge card={card} />}
          {state === 'BLOCKED' && late && <span className={`px-2 py-0.5 rounded-md border font-bold ${CARD_STATE_STYLE.LATE}`}>{CARD_STATE_NAMES.LATE}</span>}
          {card.priority === 'URGENT' && <span className="px-2 py-0.5 rounded-md bg-red-600 text-white font-bold">عاجل</span>}
          <span className="text-slate-600">أُنجز {progress.done} من {progress.total}</span>
          <WorkCreatedAt createdAt={card.createdAt} />
          {card.dueAt && <span className="text-slate-600">التسليم: {when(card.dueAt)}</span>}
          {card.airAt && <span className="text-slate-600">البث: {when(card.airAt)}</span>}
          <span className="text-slate-600">صاحب القرار: {card.ownerName || '—'}</span>
          {card.target && (() => {
            const path = cardTargetPath(card);
            const snap = card.contextSnapshot;
            const kindLabel = RELATED_ENTITY_LABELS[snap?.kind || card.target.kind.toUpperCase()] || 'سجل';
            const displayTitle = snap?.title || card.target.title;
            const targetOpenable = !!path && !!onOpenTarget && canOpenWorkTarget(apiService.getCurrentUser(), path);
            if (targetOpenable) {
              return (
                <button type="button" onClick={() => onOpenTarget(card)} className="inline-flex items-center gap-1 text-blue-700 hover:underline">
                  <Link2 className="w-3 h-3" />
                  {displayTitle}
                </button>
              );
            }
            return (
              <span data-testid="work-context-badge" className="inline-flex flex-wrap items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-slate-700 font-semibold">
                <Lock className="w-3 h-3 text-slate-500 shrink-0" aria-hidden="true" />
                <span>{kindLabel}: {displayTitle}</span>
                {snap?.subtitle && <span className="text-slate-500 font-normal">· {snap.subtitle}</span>}
                {snap?.targetAt && <span className="text-slate-500 font-normal">· {when(snap.targetAt)}</span>}
              </span>
            );
          })()}
        </div>
        {card.target && card.contextSnapshot?.excerpt && !canOpenWorkTarget(apiService.getCurrentUser(), cardTargetPath(card)) && (
          <div data-testid="work-context-excerpt" className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
            <p className="font-bold text-slate-800 mb-0.5">ملخص السياق المرتبط</p>
            <p className="text-slate-600">{card.contextSnapshot.excerpt}</p>
          </div>
        )}

        {progress.total > 0 && (
          <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden" role="progressbar" aria-label="تقدم التكليف" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
            <div className="h-full bg-emerald-500" style={{ width: `${(progress.done / progress.total) * 100}%` }} />
          </div>
        )}

        {hold && open && (
          <p role="status" className="flex items-start gap-2 p-3 rounded-xl border border-amber-200 bg-amber-50 text-amber-900 font-bold">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{hold}</span>
          </p>
        )}

        {latestDecision && open && (
          <p className="flex items-start gap-2 p-3 rounded-xl border border-blue-200 bg-blue-50 text-blue-900">
            <Gavel className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              <b>آخر قرار:</b> {latestDecision.text} <span className="text-2xs text-blue-700">— {latestDecision.byName} {when(latestDecision.at)}</span>
            </span>
          </p>
        )}

        {message && !message.stepId && (
          <div ref={messageRef}><CardActionStatus feedback={message} /></div>
        )}

        {open && governs && <CardConsolidationControl cardId={card.id} />}

        {nextStep && (
          <section aria-label="الخطوة التالية للتكليف" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2">
            <div className="min-w-0 text-sm text-slate-800">
              <span className="block text-xs font-semibold text-blue-800">{myNextStep ? 'خطوتك الحالية' : 'خطوة تتطلب المتابعة'}</span>
              <strong className="wrap-anywhere">{nextStep.title || stepTypeName(stepTypes, nextStep.type)}</strong>
              <span className="block wrap-anywhere text-xs">{stepAssigneeLabel(nextStep, stations, labelDepartment)}</span>
            </div>
            <button type="button" className="min-h-11 rounded-lg border border-blue-300 bg-white px-3 font-semibold text-blue-800"
              onClick={() => focusStep(nextStep.id)}>فتح الخطوة</button>
          </section>
        )}

        {card.brief && (
          <section>
            <h2 className="font-bold text-slate-800 text-sm mb-1">المطلوب إنجازه</h2>
            <p className="text-slate-700 whitespace-pre-line leading-6">{card.brief}</p>
          </section>
        )}

        <section aria-label="توقيت تنفيذ التكليف" className="space-y-2 border-y border-slate-200 py-3">
          <h2 className="text-sm font-bold text-slate-900">توقيت تنفيذ التكليف</h2>
          <CardTimingValues card={card} now={now} />
          <p className="text-xs text-slate-700">العمل المسجّل يجمع جلسات الفريق. الزمن منذ أول بدء يشمل التوقفات حتى اكتمال المهام. أي تعطّل قبل البدء يُحسب ضمن التعطّل المسجّل، وتُحسب فترات التعطّل المتداخلة مرة واحدة.</p>
        </section>

        <WorkflowFlowchart
          graph={buildCardWorkflowGraph(card, stepTypes, now, step => stepAssigneeLabel(step, stations, labelDepartment))}
          label="مخطط تنفيذ التكليف"
          onManage={manageStep}
        />

        <section>
          <h2 className="font-bold text-slate-800 text-sm mb-2">المهام والتسليم</h2>
          {card.steps.length === 0 && <p className="text-slate-500">لم تُضف مهام لهذا التكليف بعد.</p>}
          <ol className="space-y-2">
            {card.steps.map((step, index) => {
              const mine = step.assigneeId === actor.id;
              const may = open && (actor.canManage || (mine && actor.canWork));
              const canReview = canReviewCardStep(card, step, actor.id);
              const awaitingReview = step.status === 'IN_REVIEW';
              const stepLate = isStepOwnLate(card, step);
              const stepOpen = isStepOpen(step);
              const workBlocker = stepStartError(card, step);
              const receiptDue = stepReceiptDeadline(step);
              const pendingPrerequisites = pendingStepDependencies(card, step);
              const requirementId = 'card-step-requirements-' + step.id;
              const labor = stepLaborMinutes(step);
              const backTargets = sendBackTargets(card, step.id);
              // On a review step its holder sends work back; the owner or a supervisor may do it from the step the card waits on.
              const reviewing = REVIEW_STEP_TYPES.includes(step.type) && canSendBack(card, actor, mine ? step.id : undefined) && (mine || canDecide);
              const offerBack = open && stepOpen && backTargets.length > 0 && (reviewing || (canDecide && card.steps.find(isStepOpen)?.id === step.id));
              const panelHere = panel?.stepId === step.id ? panel.kind : null;
              // Filled buttons are for my own work; a supervisor acting on a colleague's step gets quieter ones.
              const start = mine ? 'bg-blue-600 text-white' : 'border border-blue-200 text-blue-700';
              const finishStyle = mine ? 'bg-emerald-700 text-white' : 'border border-emerald-300 text-emerald-800';
              return (
                <li key={step.id} id={`card-step-${step.id}`} data-testid={`card-step-${step.id}`} tabIndex={-1} className={`border rounded-2xl p-3 space-y-2 focus-visible:outline-2 focus-visible:outline-blue-600 ${mine && open && step.status !== 'DONE' ? 'border-blue-300 bg-blue-50/40' : 'border-slate-200 bg-slate-50/60'}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="w-6 h-6 shrink-0 rounded-full bg-slate-100 text-slate-700 font-bold flex items-center justify-center tabular-nums">{index + 1}</span>
                    <h3 className="font-bold text-slate-900 text-sm">{stepTypeName(stepTypes, step.type)}</h3>
                    <span ref={statusRef(card.id + '/' + step.id, step.status)} className={`px-2 py-0.5 rounded-md border font-bold ${STEP_STATUS_STYLE[step.status]}`}>{step.skippedReason && step.status === 'SKIPPED' ? 'تم التجاوز' : stepStatusName(step.status)}</span>
                    {step.returnedReason && stepOpen && <span className="px-2 py-0.5 rounded-md bg-violet-50 text-violet-800 border border-violet-200 font-bold">معادة للتعديل</span>}
                    {stepLate && <span className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200 font-bold">متأخرة</span>}
                    {mine && <span className="px-2 py-0.5 rounded-md bg-blue-600 text-white font-bold">مهمتي</span>}
                  </div>
                  {step.title && <p className="text-slate-700">{step.title}</p>}
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-2xs text-slate-600">
                    <span>المكلف: {stepAssigneeLabel(step, stations, labelDepartment)}</span>
                    {step.reviewerId && <span>المراجع: {step.reviewerName || 'المراجع المحدد'}</span>}
                    {step.assigneeId && step.stationId && <span>المحطة: {stationName(stations, step.stationId)}</span>}
                    {step.dueAt && <span>التسليم: <time dateTime={step.dueAt}><bdi>{stepDeadline(step, zone)}</bdi></time></span>}
                    <span>التعقيد: {complexityName(step.complexity)}</span>
                    {step.estimateMinutes ? <span>المقدر: {minutesLabel(step.estimateMinutes)}</span> : null}
                    {labor !== null && <span>العمل المسجل {labor === 0 ? '0 د' : minutesLabel(labor)}</span>}
                    {step.doneAt && <span>{step.reviewerId ? 'قبلها' : 'أنجزها'} {step.doneByName} — {when(step.doneAt)}</span>}
                  </div>
                  {step.status === 'SKIPPED' && step.skippedReason && <p className="text-sm text-slate-700">{step.skippedReason}{step.skippedAt ? ` · ${when(step.skippedAt)}` : ''}</p>}
                  {open && stepOpen && (workBlocker || (!step.assigneeId && !step.stationId && !step.departmentId)) && (
                    <div id={requirementId} className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900">
                      {stepReceiptPending(step) && <p>يلزم تأكيد الاستلام أولًا{mine ? ' من الزر أدناه' : ' من المكلف بالمهمة'}.
                        {Number.isFinite(receiptDue) && <> المهلة {when(new Date(receiptDue).toISOString())}.</>}
                      </p>}
                      {pendingPrerequisites.map(prerequisite => (
                        <p key={prerequisite.id}>
                          بانتظار {step.dependencies?.find(item => item.stepId === prerequisite.id)?.threshold === 'PARTIAL' ? 'إفادة أولية من' : 'إنجاز'}{' '}
                          <button type="button" className="min-h-9 font-bold underline" onClick={() => {
                            const target = document.getElementById('card-step-' + prerequisite.id);
                            target?.focus();
                            target?.scrollIntoView({ block: 'nearest' });
                          }}>{prerequisite.title || stepTypeName(stepTypes, prerequisite.type)}</button>
                        </p>
                      ))}
                      {!step.assigneeId && !step.stationId && !step.departmentId && <p>تنتظر هذه المهمة الإسناد. {canReassign ? 'اختر «إعادة الإسناد» لتحديد المنفّذ.' : 'يحدّد مسؤول التكليف المنفّذ.'}</p>}
                    </div>
                  )}
                  {message?.stepId === step.id && <CardActionStatus feedback={message} />}
                  {open && stepOpen && !awaitingReview && mine && actor.canWork && (
                    <div className="flex flex-wrap gap-2">
                      {stepReceiptPending(step) ? (
                        <button type="button" className={`${BTN} bg-blue-700 text-white`} disabled={actionPending} onClick={() => setStep(step, { receiptConfirmedAt: new Date().toISOString() }, 'تأكد استلام المهمة')}>تأكيد الاستلام</button>
                      ) : !workBlocker && (
                        <button type="button" className={`${BTN} border border-blue-200 text-blue-800`} disabled={actionPending} onClick={() => setPartialTarget({ stepId: step.id })}>تسليم إفادة أولية</button>
                      )}
                    </div>
                  )}
                  {open && stepOpen && step.optional && (actor.canManage || actor.canSkipOptionalStep) && (
                    <button type="button" className={`${BTN} border border-slate-300 text-slate-700`} onClick={async () => {
                      const reason = await promptDialog({ title: 'تجاوز مهمة اختيارية', label: 'سبب التجاوز', required: true, multiline: true });
                      if (reason?.trim()) setStep(step, { status: 'SKIPPED', skippedReason: reason.trim() }, 'تم تجاوز المهمة الاختيارية');
                    }}>تجاوز المهمة الاختيارية</button>
                  )}
                  {!panelHere && (may || canReview || offerBack || canReassign || (open && canClaimStep(step, actor))) && (
                    <div role="group" aria-label={`إجراءات ${step.title || stepTypeName(stepTypes, step.type)}`} className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold text-slate-700">إجراءات الخطوة</span>
                      {open && canClaimStep(step, actor) && stepOpen && (
                        <button type="button" disabled={actionPending} onClick={() => setStep(step, claimCardStep(card, step, actor.id), 'أُسندت إليك المهمة. راجع شروط بدء العمل في هذا الصف.')} className={`${BTN} bg-blue-600 text-white`}>
                          <UserPlus className="w-3.5 h-3.5" />
                          استلام المهمة
                        </button>
                      )}
                      {may && step.status === 'TODO' && (
                        <button type="button" disabled={actionPending || !!workBlocker} aria-describedby={workBlocker ? requirementId : undefined} onClick={() => setStep(step, { status: 'IN_PROGRESS' }, 'بدأ العمل على المهمة')} className={`${BTN} ${start}`}>
                          <Play className="w-3.5 h-3.5" />
                          بدء العمل
                        </button>
                      )}
                      {may && (!step.reviewerId || mine) && (step.status === 'TODO' || step.status === 'IN_PROGRESS' || step.status === 'BLOCKED') && (
                        <button type="button" disabled={actionPending || !!workBlocker} aria-describedby={workBlocker ? requirementId : undefined} onClick={() => openPanel(step, 'done')} className={`${BTN} ${finishStyle}`}>
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {step.reviewerId ? 'إرسال للمراجعة' : 'تم الإنجاز'}
                        </button>
                      )}
                      {canReview && awaitingReview && (
                        <button type="button" onClick={() => setStep(step, { status: 'DONE' }, 'قُبلت مخرجات الخطوة')} className={`${BTN} bg-emerald-700 text-white`}>قبول المخرجات</button>
                      )}
                      {canReview && (
                        <button type="button" onClick={() => openPanel(step, 'reviewBack')} className={`${BTN} border border-violet-300 text-violet-800`}>إعادة الخطوة للتعديل</button>
                      )}
                      {offerBack && (
                        <button type="button" onClick={() => openPanel(step, 'back')} className={`${BTN} border border-violet-300 text-violet-800`}>
                          <Undo2 className="w-3.5 h-3.5" />
                          إعادة إلى خطوة سابقة
                        </button>
                      )}
                      {may && (step.status === 'TODO' || step.status === 'IN_PROGRESS') && (
                        <button type="button" onClick={() => openPanel(step, 'block')} className={`${BTN} border border-rose-200 text-rose-700`}>متعطلة</button>
                      )}
                      {may && step.status === 'BLOCKED' && (
                        <button type="button" disabled={actionPending || !!workBlocker} aria-describedby={workBlocker ? requirementId : undefined} onClick={() => setStep(step, { status: 'IN_PROGRESS', blockedReason: undefined, waitingOnId: undefined }, 'استؤنف العمل')} className={`${BTN} border border-slate-200 text-slate-700`}>استئناف العمل</button>
                      )}
                      {may && (step.status === 'IN_PROGRESS' || step.status === 'BLOCKED') && (
                        <button type="button" disabled={actionPending} onClick={() => void returnToWaiting(step)} className={`${BTN} border border-slate-200 text-slate-700`}>
                          <Undo2 aria-hidden="true" className="size-3.5" />
                          إعادة إلى الانتظار
                        </button>
                      )}
                      {may && step.status === 'DONE' && !step.reviewerId && (
                        <button type="button" onClick={() => setStep(step, { status: 'IN_PROGRESS' }, 'أُعيد فتح المهمة')} className={`${BTN} border border-slate-200 text-slate-700`}>إعادة فتح</button>
                      )}
                      {canReassign && stepOpen && (
                        <button type="button" onClick={() => openPanel(step, 'reassign')} className={`${BTN} border border-slate-200 text-slate-700`}>
                          <Users className="w-3.5 h-3.5" />
                          إعادة الإسناد
                        </button>
                      )}
                      {open && actor.canManage && stepOpen && step.optional === undefined && !step.reviewerId && (
                        <button type="button" onClick={() => setStep(step, { status: 'SKIPPED', blockedReason: undefined }, 'عُدّت المهمة غير مطلوبة')} className={`${BTN} border border-slate-200 text-slate-600`}>غير مطلوبة</button>
                      )}
                      {open && actor.canManage && step.status === 'SKIPPED' && (
                        <button type="button" onClick={() => setStep(step, { status: 'TODO' }, 'أُعيدت المهمة')} className={`${BTN} border border-slate-200 text-slate-600`}>إعادتها للمطلوب</button>
                      )}
                    </div>
                  )}
                  {panelHere === 'done' && (
                    <div className="space-y-2 p-3 rounded-xl border border-emerald-200 bg-emerald-50/60">
                      <div>
                        <label htmlFor={`done-note-${step.id}`} className={LABEL}>ملاحظة التسليم: ما اكتمل وما ينقص؟</label>
                        <textarea id={`done-note-${step.id}`} rows={3} maxLength={3000} value={doneNote} onChange={(e) => setDoneNote(e.target.value)} placeholder="مثال: رُفعت الشهادة (4 دقائق) مع صور الموقع. ينقص تأكيد اسم الشاهد." className={INPUT} />
                      </div>
                      <div className="max-w-64">
                        <label htmlFor={`done-min-${step.id}`} className={LABEL}>وقت هذه الجلسة (دقيقة)</label>
                        <input id={`done-min-${step.id}`} type="number" min={0} max={1440} inputMode="numeric" value={doneMinutes} onChange={(e) => setDoneMinutes(e.target.value)} aria-describedby={`done-min-hint-${step.id}`} className={INPUT} />
                        <p id={`done-min-hint-${step.id}`} className="text-2xs text-slate-600 mt-1">
                          {step.spentMinutes ? `المسجّل حتى الآن ${minutesLabel(step.spentMinutes)}؛ يُضاف إليه ما تكتبه.` : 'يُجمع وقت كل جلسة عمل على هذه المهمة.'}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button type="button" onClick={() => finish(step)} className={`${BTN} bg-emerald-700 text-white`}>
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {step.reviewerId ? 'إرسال المخرجات للمراجعة' : 'تأكيد الإنجاز والتسليم'}
                        </button>
                        {cancelButton}
                      </div>
                    </div>
                  )}

                  {panelHere === 'block' && (
                    <div className="space-y-2 p-3 rounded-xl border border-rose-200 bg-rose-50/60">
                      {reasonField(`block-reason-${step.id}`, 'ما سبب التعطل وما المطلوب لحله؟', 'مثال: اللقطات الأصلية لم تصل من المراسل.')}
                      <div>
                        <label htmlFor={`block-who-${step.id}`} className={LABEL}>من يستطيع حلها؟</label>
                        <select id={`block-who-${step.id}`} value={waitingOn} onChange={(e) => setWaitingOn(e.target.value)} className={INPUT}>
                          <option value="">صاحب القرار وحده</option>
                          {people.filter((p) => p.id !== actor.id).map((p) => (
                            <option key={p.id} value={p.id}>{p.name} — {stationName(stations, p.stationId)}</option>
                          ))}
                        </select>
                        <p className="text-2xs text-slate-600 mt-1">يصل التنبيه إلى {card.ownerName || 'صاحب القرار'} وإلى من تختاره ومديري المحطة.</p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button type="button" disabled={!reason.trim()} onClick={() => block(step)} className={`${BTN} bg-rose-700 text-white disabled:opacity-50`}>تسجيل التعطل</button>
                        {cancelButton}
                      </div>
                    </div>
                  )}

                  {panelHere === 'back' && (
                    <div className="space-y-2 p-3 rounded-xl border border-violet-200 bg-violet-50/60">
                      <div>
                        <label htmlFor={`back-to-${step.id}`} className={LABEL}>إلى أي خطوة؟</label>
                        <select id={`back-to-${step.id}`} value={backTo} onChange={(e) => setBackTo(e.target.value)} className={INPUT}>
                          {backTargets.map((s) => (
                            <option key={s.id} value={s.id}>{stepTypeName(stepTypes, s.type)} — {stepAssigneeLabel(s, stations, labelDepartment)}</option>
                          ))}
                        </select>
                      </div>
                      {reasonField(`back-reason-${step.id}`, 'سبب الإعادة وما المطلوب تعديله', 'مثال: اسم الشاهد الثاني غير مثبت؛ أضفه وأعد التسليم.')}
                      <p className="text-2xs text-slate-600">تعود الخطوة إلى «قيد التنفيذ» ويبقى سجلها، وتنتظر الخطوات المكتملة بعدها من جديد. يصل السبب إلى صاحبها وإلى صاحب القرار.</p>
                      <div className="flex flex-wrap gap-2">
                        <button type="button" disabled={!reason.trim() || !backTo} onClick={() => sendBack(step)} className={`${BTN} bg-violet-700 text-white disabled:opacity-50`}>
                          <Undo2 className="w-3.5 h-3.5" />
                          إعادة مع السبب
                        </button>
                        {cancelButton}
                      </div>
                    </div>
                  )}

                  {panelHere === 'reassign' && (
                    <div className="space-y-2 p-3 rounded-xl border border-blue-200 bg-blue-50/60">
                      <div>
                        <label htmlFor={`reassign-${step.id}`} className={LABEL}>إسناد «{stepTypeName(stepTypes, step.type)}» إلى</label>
                        <select id={`reassign-${step.id}`} value={reassignTo} onChange={(e) => setReassignTo(e.target.value)} className={INPUT}>
                          <option value="">اختر زميلاً…</option>
                          {people.filter(p => p.id !== step.assigneeId && eligiblePeople.has(p.id)).map((p) => (
                            <option key={p.id} value={p.id}>{personLabel(p)}</option>
                          ))}
                          {actor.canManage && (
                            <optgroup label="أو اتركها لمحطة">
                              {stations.filter((s) => stationScope(stations, actor).has(s.id)).map((s) => (
                                <option key={s.id} value={`s:${s.id}`}>متاحة لمحطة {s.name}</option>
                              ))}
                            </optgroup>
                          )}
                        </select>
                        {step.assigneeName && <p className="text-2xs text-slate-600 mt-1">يصل تنبيه إلى {step.assigneeName} بأنها سُحبت منه، وإلى المكلف الجديد.</p>}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button type="button" disabled={!reassignTo} onClick={() => reassign(step)} className={`${BTN} bg-blue-600 text-white disabled:opacity-50`}>
                          <Users className="w-3.5 h-3.5" />
                          تأكيد الإسناد
                        </button>
                        {cancelButton}
                      </div>
                    </div>
                  )}

                  {panelHere === 'reviewBack' && (
                    <div className="space-y-2 rounded-xl border border-violet-200 bg-violet-50/60 p-3">
                      {reasonField(`review-reason-${step.id}`, 'سبب الإعادة', 'ما التعديل المطلوب؟')}
                      <label className={LABEL} htmlFor={`review-due-${step.id}`}>الموعد الجديد</label>
                      <p id={`review-zone-${step.id}`}>{zone ? <>بتوقيت المحطة <bdi>{zone}</bdi></> : 'بتوقيت الجهاز'}</p>
                      <GregorianDateField id={`review-due-${step.id}`} aria-describedby={`review-zone-${step.id}`} type="datetime-local" className={INPUT} value={reviewDueAt} onChange={event => setReviewDueAt(event.target.value)} />
                      <div className="flex flex-wrap gap-2">
                        <button type="button" disabled={!reason.trim() || !reviewDueAt} onClick={() => returnReviewedStep(step)} className={`${BTN} bg-violet-700 text-white disabled:opacity-50`}>تأكيد الإعادة</button>
                        {cancelButton}
                      </div>
                    </div>
                  )}

                  {!!step.timeLog?.length && <details className="border-y border-slate-200 text-xs text-slate-700">
                    <summary className="min-h-11 py-2.5 cursor-pointer font-semibold text-blue-700">جلسات العمل ({step.timeLog.length})</summary>
                    <ul className="divide-y divide-slate-200">
                      {step.timeLog.map(entry => <li key={entry.id} className="flex flex-wrap items-center gap-x-3 py-2">
                        <strong>{minutesLabel(entry.minutes)}</strong>
                        {entry.byName && <span>{entry.byName}</span>}
                        {entry.at && <time dateTime={entry.at}>{when(entry.at)}</time>}
                      </li>)}
                    </ul>
                  </details>}
                  {step.returnedReason && stepOpen && (
                    <p className="p-2 rounded-lg bg-violet-50 border border-violet-200 text-violet-900 font-bold">
                      أعادها {step.returnedByName || 'زميل'}: {step.returnedReason}
                    </p>
                  )}
                  {step.status === 'BLOCKED' && step.blockedReason && (
                    <p className="text-rose-700 font-bold">
                      سبب التعطل: {step.blockedReason}
                      {step.waitingOnName ? ` — بانتظار ${step.waitingOnName}` : ''}
                    </p>
                  )}
                  {step.note && <p className="p-2 rounded-lg bg-slate-50 border border-slate-200 text-slate-700 whitespace-pre-line">ملاحظة التسليم: {step.note}</p>}
                  {step.checklist && step.checklist.length > 0 && (
                    <fieldset className="space-y-0.5">
                      <legend className="font-bold text-slate-700 mb-1">قائمة التحقق ({step.checklist.filter((c) => c.done).length}/{step.checklist.length})</legend>
                      {step.checklist.map((item, i) => (
                        <label key={i} className="flex items-center gap-2 min-h-11 text-slate-700">
                          <input
                            type="checkbox"
                            className="w-4 h-4"
                            checked={!!item.done}
                            disabled={!may || !stepOpen || awaitingReview}
                            onChange={(e) => setStep(step, { checklist: step.checklist!.map((c, j) => (j === i ? { ...c, done: e.target.checked } : c)) }, e.target.checked ? `تم: ${item.text}` : `أُلغي التأشير: ${item.text}`)}
                          />
                          <span className={item.done ? 'line-through text-slate-500' : ''}>{item.text}</span>
                        </label>
                      ))}
                    </fieldset>
                  )}

                </li>
              );
            })}
          </ol>
        </section>

        <section className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-bold text-slate-800 text-sm">النص</h2>
            {card.scriptApproved ? (
              <span className="px-2 py-0.5 rounded-md border bg-emerald-50 text-emerald-700 border-emerald-200 font-bold">معتمد — {card.scriptApprovedByName} {when(card.scriptApprovedAt)}</span>
            ) : (
              <span className="px-2 py-0.5 rounded-md border bg-white text-slate-600 border-slate-300 font-bold">غير معتمد بعد</span>
            )}
          </div>
          {canEditScript ? (
            <>
              <label htmlFor="card-script" className="sr-only">نص المادة</label>
              <textarea id="card-script" rows={8} maxLength={60000} value={script} onChange={(e) => setScript(e.target.value)} placeholder="اكتب النص هنا. الاعتماد النهائي يبقى بيد المحرر المسؤول." className={`${INPUT} leading-7 text-sm`} />
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={script === (card.script || '')} onClick={saveScript} className={`${BTN} bg-blue-600 text-white disabled:opacity-50`}>حفظ النص</button>
                {actor.canManage && !card.scriptApproved && (
                  <button type="button" disabled={!script.trim()} onClick={() => act(() => apiService.updateCard(card.id, (c) => ({ ...c, script, scriptApproved: true })), 'اعتُمد النص')} className={`${BTN} bg-emerald-700 text-white disabled:opacity-50`}>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    اعتماد النص
                  </button>
                )}
                <button type="button" onClick={() => setBriefReviewOpen(true)} className={`${BTN} border border-slate-200 text-slate-700`}>
                  <Sparkles className="w-3.5 h-3.5" />
                  اقتراح مسودة موجز
                </button>
                {actor.canManage && card.scriptApproved && (
                  <button type="button" onClick={() => act(() => apiService.updateCard(card.id, (c) => ({ ...c, scriptApproved: false })), 'سُحب اعتماد النص')} className={`${BTN} border border-slate-200 text-slate-700`}>سحب الاعتماد</button>
                )}
              </div>
              {gaps.length > 0 && (
                <div className="p-3 rounded-xl border border-amber-200 bg-amber-50 text-amber-900">
                  <p className="font-bold mb-1">ينقص للتحقق قبل البث:</p>
                  <ul className="list-disc ps-5 space-y-0.5">
                    {gaps.map((gap, index) => (
                      <li key={index}>{gap}</li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : card.script ? (
            <p className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-slate-800 whitespace-pre-line leading-7 text-sm">{card.script}</p>
          ) : (
            <p className="text-slate-500">لم يُكتب النص بعد.</p>
          )}
        </section>

        <section className="space-y-2" aria-labelledby="card-material">
          <h2 id="card-material" className="font-bold text-slate-800 text-sm">المواد والروابط</h2>
          {canEditMaterial && canViewMedia && <ExternalLinkPanel key={`drop-${card.id}`} kind="work" targetCollection="productionCards" targetId={card.id} />}
          {(card.deliverables || []).length > 0 && <ul className="space-y-2" aria-label="ملفات تسليم التكليف">
            {(card.deliverables || []).map(file => <li key={file.id} className="space-y-2 rounded-lg border border-slate-200 p-3">
              <a className="min-h-11 inline-flex items-center gap-2 font-bold text-blue-700" href={file.url} target="_blank" rel="noopener noreferrer"><Paperclip className="h-4 w-4" />{file.name}</a>
              {file.mimeType?.startsWith('audio/') && <audio controls preload="none" src={file.url} aria-label={file.name} className="max-w-full" />}
              {canEditMaterial && <button type="button" className="min-h-11 px-3 text-rose-700" onClick={() => void removeReference('إزالة مرفق التسليم من التكليف؟', () => apiService.updateCard(card.id, current => ({ ...current, deliverables: (current.deliverables || []).filter(item => item.id !== file.id) })), 'أُزيل المرفق')}>إزالة المرفق</button>}
            </li>)}
          </ul>}
          {canEditMaterial && <VoiceNoteRecorder key={`voice-${card.id}`} disabled={uploadingDeliverable || (card.deliverables || []).length >= 20} onRecorded={uploadVoiceNote} />}
          {attached.length === 0 && !(card.links || []).length && !(card.deliverables || []).length && <p className="text-slate-500">لا مواد مرفقة بعد.{canEditMaterial ? canViewMedia ? ' أرفق ملفاً من المكتبة أو أضف رابطاً للقطات والمقابلات.' : ' أضف رابطاً أو اطلب صلاحية عرض الوسائط لإرفاق مواد المكتبة.' : ''}</p>}
          {attached.length > 0 && (
            <ul className="space-y-1.5">
              {attached.map(({ id, item }) => (
                <li key={id} className="flex flex-wrap items-center gap-2 p-2 rounded-lg border border-slate-200 bg-white">
                  <FileText className="w-4 h-4 text-slate-500 shrink-0" />
                  <bdi className="font-bold text-slate-800 min-w-0 break-all">{item ? item.title || item.originalName || item.fileName : 'ملف لم يعد في المكتبة'}</bdi>
                  {item && <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700">{MEDIA_TYPE_NAMES[item.mediaType] || 'ملف'}</span>}
                  {item && (item.fileUrl || item.url) && (
                    <a href={item.fileUrl || item.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 min-h-11 px-2 text-blue-700 hover:underline">
                      <ExternalLink className="w-3.5 h-3.5" />
                      فتح الملف
                    </a>
                  )}
                  {item && (
                    <button type="button" onClick={() => navigateTo.emit(`/media/${encodeURIComponent(id)}`)} className="inline-flex items-center gap-1 min-h-11 px-2 text-blue-700 hover:underline">
                      في المكتبة
                    </button>
                  )}
                  {canEditMaterial && (
                    <button type="button" aria-label="إزالة الملف من التكليف" onClick={() => void removeReference('إزالة ارتباط الملف بهذا التكليف؟', () => apiService.updateCard(card.id, (c) => ({ ...c, mediaIds: (c.mediaIds || []).filter((m) => m !== id) })), 'أُزيل الملف من التكليف')} className="ms-auto inline-flex items-center justify-center w-11 h-11 rounded-lg text-slate-500 hover:bg-slate-100">
                      <X className="w-4 h-4" />
                    </button>
                  )}
                  {!!item?.editRanges?.length && <div className="basis-full ps-6"><MediaEditRanges ranges={item.editRanges} /></div>}
                </li>
              ))}
            </ul>
          )}
          {(card.links || []).length > 0 && (
            <ul className="space-y-1">
              {(card.links || []).map((link, index) => (
                <li key={`${link.url}-${index}`} className="flex items-center gap-2">
                  <a href={link.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 min-h-11 text-blue-700 hover:underline break-all">
                    <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                    {link.label || link.url}
                  </a>
                  {canEditMaterial && (
                    <button type="button" aria-label={`إزالة الرابط ${link.label || ''}`} onClick={() => void removeReference('إزالة هذا الرابط من التكليف؟', () => apiService.updateCard(card.id, (c) => ({ ...c, links: (c.links || []).filter((item, i) => i !== index || item.url !== link.url || item.label !== link.label) })), 'أُزيل الرابط')} className="inline-flex items-center justify-center w-11 h-11 rounded-lg text-slate-500 hover:bg-slate-100">
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {canEditMaterial && (
            <div className="grid gap-3 md:grid-cols-2">
              <form onSubmit={addLink} className="space-y-2 p-3 rounded-xl border border-slate-200 bg-slate-50/60">
                <p className="font-bold text-slate-700 flex items-center gap-1.5"><Link2 className="w-3.5 h-3.5" />إضافة رابط</p>
                <label htmlFor="card-link-label" className="sr-only">عنوان الرابط</label>
                <input id="card-link-label" maxLength={160} value={linkLabel} onChange={(e) => setLinkLabel(e.target.value)} placeholder="مثال: لقطات الشهادات الخام" className={INPUT} />
                <label htmlFor="card-link-url" className="sr-only">الرابط</label>
                <input id="card-link-url" type="url" dir="ltr" maxLength={2000} value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} placeholder="https://" className={INPUT} />
                <button type="submit" disabled={!linkUrl.trim()} className={`${BTN} bg-blue-600 text-white disabled:opacity-50`}>إضافة الرابط</button>
              </form>
              {canViewMedia && <div className="space-y-2 p-3 rounded-xl border border-slate-200 bg-slate-50/60">
                <p className="font-bold text-slate-700 flex items-center gap-1.5"><Paperclip className="w-3.5 h-3.5" />إرفاق من مكتبة الوسائط</p>
                <label htmlFor="card-media-search" className="sr-only">بحث في المكتبة</label>
                <input id="card-media-search" type="search" value={mediaQuery} onChange={(e) => setMediaQuery(e.target.value)} placeholder="ابحث بالعنوان أو الوسم…" className={INPUT} />
                <label htmlFor="card-media-pick" className="sr-only">الملف</label>
                <select id="card-media-pick" value={mediaPick} onChange={(e) => setMediaPick(e.target.value)} className={INPUT}>
                  <option value="">{mediaMatches.length ? 'اختر ملفاً…' : 'لا ملفات مطابقة'}</option>
                  {mediaMatches.map((m) => (
                    <option key={m.id} value={m.id}>{m.title || m.originalName || m.fileName} — {MEDIA_TYPE_NAMES[m.mediaType] || 'ملف'}</option>
                  ))}
                </select>
                <button type="button" disabled={!mediaPick} onClick={attachMedia} className={`${BTN} bg-blue-600 text-white disabled:opacity-50`}>إرفاق بالتكليف</button>
              </div>}
            </div>
          )}
        </section>

        {contributions.length > 0 && (
          <section>
            <h2 className="font-bold text-slate-800 text-sm mb-1">إسهام المحطات</h2>
            <p className="text-2xs text-slate-500 mb-2">تُحتسب المادة مرة واحدة في إجمالي الإنتاج، ويُسجَّل لكل محطة ما أنجزته فيها.</p>
            <div className="flex flex-wrap gap-2">
              {contributions.map((part) => (
                <span key={part.stationId || 'none'} className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-slate-700">
                  <b>{stationName(stations, part.stationId)}</b>: أُنجز {part.done} من {part.steps}{part.points ? ` — ${countLabel(part.points, AR.point)}` : ''}
                </span>
              ))}
            </div>
          </section>
        )}

        <section className="space-y-2">
          <h2 className="font-bold text-slate-800 text-sm">سجل العمل</h2>
          {actor.canWork && open && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!note.trim()) return;
                const text = note;
                if (await act(() => apiService.addCardNote(card.id, text, undefined, decision && canDecide), decision && canDecide ? 'سُجّل القرار ووصل إلى كل من في التكليف' : 'وُثّقت الملاحظة ووصلت إلى صاحب القرار وصاحب المهمة الحالية')) {
                  setNote('');
                  setDecision(false);
                }
              }}
              className="space-y-2"
            >
              <div className="flex flex-col sm:flex-row gap-2">
                <label htmlFor="card-note" className="sr-only">توثيق ما أنجزته</label>
                <input id="card-note" maxLength={3000} value={note} onChange={(e) => setNote(e.target.value)} placeholder={decision ? 'اكتب القرار: سحب من البث، تمديد الموعد، تخطي مهمة…' : 'وثّق ما أنجزته أو ما يحتاجه الزميل التالي…'} className={INPUT} />
                <button type="submit" disabled={!note.trim()} className={`${BTN} bg-blue-600 text-white disabled:opacity-50 shrink-0 justify-center`}>
                  {decision ? <Gavel className="w-3.5 h-3.5" /> : <Send className="w-3.5 h-3.5" />}
                  {decision ? 'تسجيل القرار' : 'توثيق'}
                </button>
              </div>
              {canDecide && (
                <label className="inline-flex items-center gap-2 min-h-11 text-slate-700 cursor-pointer">
                  <input type="checkbox" checked={decision} onChange={(e) => setDecision(e.target.checked)} className="w-4 h-4" />
                  قرار يصل إلى كل من في التكليف
                </label>
              )}
            </form>
          )}
          {(card.log || []).length === 0 && <p className="text-slate-500">لا شيء موثّق بعد.</p>}
          <ol className="space-y-1.5">
            {[...(card.log || [])].reverse().map((entry) => {
              const review = entry.delivery === 'PARTIAL' ? partialReviewFor(card, entry.id) : undefined;
              const reviewSource = entry.partialReview && card.log?.find(item => item.id === entry.partialReview?.outputId);
              return <li key={entry.id} id={`card-output-${entry.id}`} className={`p-2 rounded-lg border ${entry.decision ? 'bg-blue-50 border-blue-200' : entry.kind === 'NOTE' ? 'bg-white border-slate-200' : 'bg-slate-50 border-slate-100'}`}>
                <p className="text-slate-800 whitespace-pre-line">
                  {entry.decision && <span className="px-1.5 py-0.5 me-1 rounded-md bg-blue-600 text-white font-bold text-2xs">قرار</span>}
                  {entry.delivery && <span className="me-1 rounded-md bg-violet-50 px-1.5 py-0.5 text-2xs font-bold text-violet-800">{entry.delivery === 'FINAL' ? 'تسليم نهائي' : entry.partial?.reviseOutputId && !entry.partial.revision ? 'إصدار جزئي بانتظار تأكيد الحفظ' : `تسليم جزئي · إصدار ${entry.partial?.revision ?? 1}`}</span>}
                  {entry.partialReview?.outcome === 'RETURNED' && <strong>سبب إرجاع التسليم: </strong>}
                  <CardLogText entry={entry} zone={zone} />
                </p>
                {reviewSource && <a href={`#card-output-${reviewSource.id}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-blue-800 underline">عرض الإصدار الذي رُوجع</a>}
                {entry.partial?.reviseOutputId && <a href={`#card-output-${entry.partial.reviseOutputId}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-blue-800 underline">عرض الإصدار السابق</a>}
                {review && <p className="mt-1 text-sm font-semibold text-slate-800">{!review.byId || !review.at ? 'بانتظار تأكيد المراجعة' : review.partialReview?.outcome === 'RETURNED' ? 'أُعيد هذا الإصدار' : 'تمت مراجعة هذا الإصدار'}</p>}
                {entry.partial?.remaining && <p className="mt-1 break-words whitespace-pre-line text-sm text-slate-700">المتبقي: {entry.partial.remaining}</p>}
                {entry.partial?.range && <p className="mt-1 break-words text-sm text-slate-700">
                  النطاق المسجّل: <bdi>{entry.partial.range.startSeconds}–{entry.partial.range.endSeconds}</bdi> ثانية
                  {' · '}{library.find(item => item.id === entry.partial?.range?.mediaId)?.title || 'مادة من المكتبة'}
                </p>}
                {entry.deliveryLinks?.length ? (
                  <ul className="mt-1 flex flex-wrap gap-2">
                    {entry.deliveryLinks.map((link, index) => (
                      <li key={`${link.url}-${index}`}>
                        <a className="inline-flex min-h-11 items-center text-xs font-semibold text-blue-800 underline" href={link.url} target="_blank" rel="noreferrer">{link.label || link.url}</a>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {entry.mediaIds?.length ? <p className="mt-1 text-2xs text-slate-600">{entry.mediaIds.map(id => library.find(item => item.id === id)?.title || 'مادة من المكتبة').join('، ')}</p> : null}
                <p className="text-2xs text-slate-500 mt-0.5">
                  {entry.byName}
                  {entry.stationId ? ` — ${stationName(stations, entry.stationId)}` : ''} • {when(entry.at)}
                </p>
                {entry.delivery === 'PARTIAL' && <PartialReviewActions output={entry} review={review}
                  eligible={canReviewPartial(card, entry, actor, stations)} busy={actionPending} onSave={storePartialEvent} />}
                {entry.stepId && canRevisePartial(card, entry, actor) && <button type="button"
                  disabled={actionPending} className={`${BTN} mt-2 bg-blue-700 text-white`}
                  onClick={() => setPartialTarget({ stepId: entry.stepId!, reviseOutputId: entry.id })}>إرسال إصدار جديد</button>}
              </li>;
            })}
          </ol>
        </section>

        {partialTarget && <PartialOutputDialog key={card.id + ':' + (partialTarget.reviseOutputId ?? partialTarget.stepId)}
          stepId={partialTarget.stepId} reviseOutputId={partialTarget.reviseOutputId} materials={attached.flatMap(({ id, item }) => item && !item.privateMessageMedia ? [{
            id, title: item.title || item.originalName || item.fileName || 'مادة من المكتبة',
            mediaType: item.mediaType, durationSeconds: item.durationSeconds,
          }] : [])} links={[...new Map((card.links || []).map(link => [JSON.stringify([link.url, link.label]), link])).values()]} busy={actionPending}
          onClose={() => setPartialTarget(null)} onSave={deliverPartial} />}

        <div className="pt-3 border-t border-slate-100">
          <CommentThread
            target={{ kind: 'card', id: card.id, title: card.title }}
            currentUser={apiService.getCurrentUser()}
            title="تعليقات الفريق والإشارات"
          />
        </div>

        {actor.canManage && (
          <div className="flex flex-wrap gap-2 pt-3 border-t border-slate-100">
            {open && (
              <button type="button" onClick={() => onEdit(card)} className={`${BTN} border border-slate-200 text-slate-700`}>
                <Pencil className="w-3.5 h-3.5" />
                تعديل التكليف والمهام
              </button>
            )}
            {onSaveAsTemplate && (
              <button type="button" onClick={() => onSaveAsTemplate(card)} className={`${BTN} border border-slate-200 text-slate-700`}>
                <LayoutTemplate className="w-3.5 h-3.5" />
                حفظ كقالب
              </button>
            )}
            {open && governs && (
              <button
                type="button"
                disabled={!!closeBlocker}
                onClick={async () => {
                  if (!hasConfiguredWorkflow(card) && state !== 'READY' && !(await confirmDialog({ title: 'إغلاق تكليف لم يكتمل', message: 'ما زالت في التكليف مهام لم تُنجز. إغلاقه يخرجه من أعباء الفريق ولا يحتسبها إنتاجاً مكتملاً.', confirmLabel: 'إغلاق على أي حال', cancelLabel: 'تراجع' }))) return;
                  act(() => apiService.updateCard(card.id, (c) => ({ ...c, status: 'CLOSED' })), 'أُغلق التكليف وأُرشف');
                }}
                // Closing is the obvious next step only once everything is done.
                className={`${BTN} ${state === 'READY' ? 'bg-emerald-700 text-white' : 'border border-slate-200 text-slate-700'} disabled:opacity-50`}
              >
                إغلاق بعد البث
              </button>
            )}
            {open && governs && closeBlocker && <p className="self-center text-xs text-slate-600">{closeBlocker}</p>}
            {open && governs && (
              <button
                type="button"
                onClick={async () => {
                  const reason = await promptDialog({ title: 'إلغاء التكليف', label: 'سبب الإلغاء', multiline: true, required: true, confirmLabel: 'إلغاء التكليف' });
                  if (reason?.trim()) act(() => apiService.updateCard(card.id, c => ({ ...c, status: 'CANCELLED', cancellationReason: reason.trim() })), 'أُلغي التكليف وحُفظت مخرجاته');
                }}
                className={`${BTN} border border-slate-200 text-slate-700`}
              >
                إلغاء التكليف
              </button>
            )}
            {!open && governs && (
              <button type="button" onClick={() => act(() => apiService.updateCard(card.id, (c) => ({ ...c, status: 'OPEN' })), 'أُعيد فتح التكليف')} className={`${BTN} border border-slate-200 text-slate-700`}>إعادة فتح التكليف</button>
            )}
            {governs ? (
              <button
                type="button"
                onClick={async () => {
                  if (!(await confirmDialog({ title: 'حذف التكليف', message: `حذف «${card.title}» مع مهامها وسجلها؟`, confirmLabel: 'حذف', cancelLabel: 'تراجع', danger: true }))) return;
                  try {
                    apiService.deleteCard(card.id);
                    if (await confirmSaved('productionCards', card.id, 'نُقل التكليف إلى المحذوفات')) onClose();
                  } catch (err: any) {
                    setMessage({ ok: false, text: err?.message || 'تعذر الحذف' });
                  }
                }}
                className={`${BTN} border border-rose-200 text-rose-700 ms-auto`}
              >
                حذف
              </button>
            ) : (
              <p className="text-2xs text-slate-500 self-center">الإغلاق والإلغاء والحذف لمحطة {stationName(stations, card.ownerStationId)} أو المحطة الرئيسية.</p>
            )}
          </div>
        )}
      </div>
    </article>
  );
};
import { MediaEditRanges } from '../media/MediaEditorialPanel';

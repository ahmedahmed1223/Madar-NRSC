import { WORK_QUEUE_LABELS, type WorkQueue } from '../services/router';
import React, { useEffect, useMemo, useState } from 'react';
import { useQueueFilter } from '../hooks/useQueueFilter';
import { useUiStyle } from '../hooks/useUiStyle';
import { stationFilterMatcher, stationGroupsOf } from '../shared/managerToday';
import { AlertTriangle, ClipboardList, LayoutTemplate, ListChecks, Plus, Radio } from 'lucide-react';
import type { User } from '../types';
import { apiService } from '../services/api';
import { createDepartmentLabeler } from '../services/departmentLabels';
import { dataStore } from '../services/dataStore';
import { RbacService } from '../services/rbacService';
import { QueueDateRange } from '../components/common/QueueDateRange';
import { CARD_SORT_OPTIONS, compareCardOrder, firstScheduleInstant, type CardSort } from '../components/cards/cardQueueOrder';
import { type WorkDateRange } from '../shared/workDateRange';
import { FilterTabs } from '../components/common/FilterTabs';
import { ShowMore, useIncremental } from '../components/common/ShowMore';
import { CollectionPager } from '../components/common/CollectionPager';
import { CardDetail } from '../components/cards/CardDetail';
import { ScriptApprovalBadge, cardStateLabel } from '../components/cards/CardReview';
import { stationTimeZone } from '../shared/dates';
import { CardTimingValues } from '../components/cards/CardTimingValues';
import { CardFormPage } from '../components/cards/CardFormPage';
import { TemplatesPanel } from '../components/cards/TemplatesPanel';
import { TemplateFormPage } from '../components/cards/TemplateFormPage';
import { AssignFromTemplatePage } from '../components/cards/AssignFromTemplatePage';
import { CardAssignmentModePicker, type CardCreationMode } from '../components/cards/CardAssignmentWizard';
import { assignmentTemplate } from '../shared/workflowPublication';
import { AssignmentReports } from '../components/cards/AssignmentReports';
import { templateFromCard, type WorkflowTemplate } from '../shared/workflowTemplates';
import { promptDialog } from '../services/dialogs';
import { notify } from '../services/notify';
import { navigateTo } from '../services/uiEvents';
import { attachFocusToCreatedRecord, focusIdForCreation } from '../services/workFocus';
import { takeTaskPromotion, type TaskPromotionDraft } from '../services/taskPromotion';
import { canOpenWorkTarget, cardTargetPath } from '../services/workTargetAccess';
import { CARD_STATE_STYLE, STEP_STATUS_STYLE, stationDay, stepDeadline, timeOnly, when } from '../components/cards/cardUi';
import { matchesQuery } from '../shared/search';
import { SearchableSelect } from '../components/common/SearchableSelect';
import {
  cardKindOptions,
  CARD_STATE_NAMES,
  canClaimStep,
  cardHoldReason,
  cardKindName,
  cardProgress,
  cardState,
  cardStates,
  currentStep,
  isCardLate,
  isStepOpen,
  openStepLoads,
  isStepOwnLate,
  stepAssigneeLabel,
  stepStatusName,
  stepTypeName,
  stepTypesOf,
  type CardState,
  type CardStep,
  type ProductionCard,
} from '../shared/productionCards';
import { stationName, stationsOf } from '../shared/stations';
import { assignedWorkOnly } from '../shared/assignedWork';
import { CARD_WORK_PERIODS, matchesCardWorkPeriod, type CardWorkPeriod } from '../shared/cardWorkPeriod';

interface ProductionCardsViewProps {
  trashLink?: React.ReactNode;
  workQueue?: WorkQueue;
  onClearQueue?: () => void;
  openNewRequest?: boolean;
  onOpenNewHandled?: () => void;
  currentUser: User;
  users: User[];
  /** Card opened from a notification or a shared link. */
  focusId?: string | null;
  onFocus: (id: string | null) => void;
  onOpenNews: (newsId: string) => void;
  onOpenEpisode: (episodeId: string) => void;
}

type Tab = 'MINE' | 'TODAY' | 'ALL' | 'TEMPLATES' | 'REPORTS';
const OPEN_STATES: CardState[] = ['BLOCKED', 'LATE', 'IN_PROGRESS', 'NEW', 'READY'];

const SELECT = 'min-h-11 min-w-0 px-3 border border-slate-300 rounded-lg text-sm bg-white';
const isWithinPeriod = (period: CardWorkPeriod, today: string, dates: (string | undefined)[], range: WorkDateRange) => period === 'ALL'
  || matchesCardWorkPeriod(period, today, dates.flatMap(date => date && Number.isFinite(Date.parse(date)) ? [stationDay(date)] : []), range);

/**
 * Assignments («التكليفات», stored as production cards) shared between stations: my steps, the
 * board for today, every assignment, the workflow templates they are created from, and reports.
 */
export const ProductionCardsView: React.FC<ProductionCardsViewProps> = ({ trashLink, workQueue, onClearQueue, currentUser, users, focusId, onFocus, onOpenNews, onOpenEpisode, openNewRequest, onOpenNewHandled }) => {
  const { isMidone } = useUiStyle();
  const assignedOnly = assignedWorkOnly(permission => RbacService.hasPermission(currentUser, permission));
  const canManage = apiService.cardActor(undefined, false).canManage;
  const canCreate = canManage && RbacService.acceptsNewAssignments(currentUser);
  const actor = apiService.cardActor();
  const [cards, setCards] = useState<ProductionCard[]>(() => apiService.getCards());
  const [templates, setTemplates] = useState<WorkflowTemplate[]>(() => apiService.getWorkflowTemplates());
  const [templateForm, setTemplateForm] = useState<{ open: boolean; template: WorkflowTemplate | null }>({ open: false, template: null });
  const [assignForm, setAssignForm] = useState<{ open: boolean; templateId: string | null }>({ open: false, templateId: null });
  const [settings, setSettings] = useState(() => apiService.getSettings());
  const zone = useMemo(() => stationTimeZone(settings.defaultTimezone), [settings.defaultTimezone]);
  const labelDepartment = useMemo(createDepartmentLabeler, [settings, users]);
  const stations = stationsOf(settings);
  const stepTypes = stepTypesOf(settings);
  const stationGroups = useMemo(() => stationGroupsOf(settings), [settings]);
  const [savedTab, setTab] = useQueueFilter<Tab>(currentUser.id, 'cards', 'tab', assignedOnly ? 'ALL' : canManage ? 'TODAY' : 'MINE', ['MINE', 'ALL', ...(!assignedOnly ? ['TODAY', 'TEMPLATES'] : []), ...(canManage ? ['REPORTS'] : [])]);
  const tab = workQueue ? 'ALL' : savedTab;
  const [period, setPeriod] = useQueueFilter<CardWorkPeriod>(currentUser.id, 'cards', 'period', assignedOnly ? 'TODAY' : 'ALL', CARD_WORK_PERIODS.map(item => item.id));
  const [periodFrom, setPeriodFrom] = useQueueFilter(currentUser.id, 'cards', 'periodFrom', '');
  const [periodTo, setPeriodTo] = useQueueFilter(currentUser.id, 'cards', 'periodTo', '');
  const [sort, setSort] = useQueueFilter<CardSort>(currentUser.id, 'cards', 'sort', 'FOLLOW_UP', CARD_SORT_OPTIONS.map(option => option.id));
  const [query, setQuery] = useQueueFilter(currentUser.id, 'cards', 'query', '');
  const [mineQuery, setMineQuery] = useQueueFilter(currentUser.id, 'cards', 'mineQuery', '');
  const [mineUrgentOnly, setMineUrgentOnly] = useQueueFilter(currentUser.id, 'cards', 'mineUrgentOnly', false);
  const [station, setStation] = useQueueFilter(currentUser.id, 'cards', 'station', 'ALL', [...stations.map(item => item.id), ...stationGroups.map(group => `group:${group.id}`)]);
  const inStation = useMemo(() => stationFilterMatcher(station, stationGroups), [station, stationGroups]);
  const [stateFilter, setStateFilter] = useQueueFilter<'ALL' | 'OPEN' | CardState>(currentUser.id, 'cards', 'state', 'OPEN', ['ALL', ...Object.keys(CARD_STATE_NAMES)]);
  const kindOptions = cardKindOptions(settings.cardKinds, undefined, true);
  const [kind, setKind] = useQueueFilter(currentUser.id, 'cards', 'kind', 'ALL', kindOptions.map(item => item.value));
  const [unassignedOnly, setUnassignedOnly] = useQueueFilter(currentUser.id, 'cards', 'unassignedOnly', false);
  const [formOpen, setFormOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [creationFocus, setCreationFocus] = useState<string | null>(null);
  const requestedFocus = focusIdForCreation(focusId);
  const [guidedMode, setGuidedMode] = useState<CardCreationMode | null>(null);
  const [editing, setEditing] = useState<ProductionCard | null>(null);
  const [promotionDraft, setPromotionDraft] = useState<TaskPromotionDraft | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!requestedFocus) return;
    if (canCreate) {
      setCreationFocus(requestedFocus);
      setWizardOpen(true);
    } else notify({ type: 'error', message: 'صلاحية إنشاء التكليفات مطلوبة لإنشاء تكليف من المحدد.' });
    onFocus(null);
  }, [requestedFocus, canCreate, onFocus]);

  useEffect(() => {
    const promoted = takeTaskPromotion(currentUser.id);
    if (!promoted || !canCreate) return;
    setEditing(null);
    setPromotionDraft(promoted);
    setFormOpen(true);
  }, [currentUser.id, canCreate]);

  useEffect(() => {
    if (!openNewRequest) return;
    if (canCreate && !formOpen && !assignForm.open) setAssignForm({ open: true, templateId: null });
    onOpenNewHandled?.();
  }, [openNewRequest, onOpenNewHandled, canCreate, formOpen, assignForm.open]);

  useEffect(
    () =>
      dataStore.subscribe((evt) => {
        if (evt.type !== 'data-changed') return;
        if (evt.collections.includes('productionCards')) setCards(apiService.getCards());
        if (evt.collections.includes('workflowTemplates')) setTemplates(apiService.getWorkflowTemplates());
        if (evt.collections.includes('settings')) setSettings(apiService.getSettings());
      }),
    []
  );
  // Lateness is measured against the clock, so the board keeps itself current.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const refresh = () => setCards(apiService.getCards());
  // Opening a card is reading the notifications that point at it.
  useEffect(() => {
    if (focusId) apiService.markNotificationsReadFor(`/cards/${focusId}`);
  }, [focusId, cards]);
  useEffect(() => {
    if (focusId) void dataStore.loadReferences('productionCards', [focusId]).catch(() => undefined);
  }, [focusId]);
  const opened = focusId ? cards.find((c) => c.id === focusId) || null : null;
  const openCards = useMemo(() => cards.filter((c) => c.status === 'OPEN'), [cards]);
  const today = stationDay(now);

  const mySteps = useMemo(() => {
    const rows: { card: ProductionCard; step: CardStep; claimable: boolean }[] = [];
    for (const card of openCards) {
      for (const step of card.steps) {
        if (!isStepOpen(step)) continue;
        if (!isWithinPeriod(period, today, [step.dueAt, card.dueAt, card.airAt], { from: periodFrom, to: periodTo })) continue;
        if (step.assigneeId === currentUser.id) rows.push({ card, step, claimable: false });
        // Only steps that are this colleague's kind of work are offered (the server applies the same rule).
        else if (!assignedOnly && (step.stationId || step.departmentId) && canClaimStep(step, actor)) rows.push({ card, step, claimable: true });
      }
    }
    // Work sent back for rework comes first, then blockers and delays, then the rest; offers last.
    const rank = (r: (typeof rows)[number]) => r.claimable ? 2 : r.step.returnedReason || r.step.status === 'BLOCKED' || isStepOwnLate(r.card, r.step, now) ? 0 : 1;
    const deadline = ({ step, card }: (typeof rows)[number]) => Math.min(...[step.dueAt, card.dueAt, card.airAt]
      .map(value => Date.parse(value || '')).filter(Number.isFinite), Infinity);
    return rows.sort((a, b) => rank(a) - rank(b) || deadline(a) - deadline(b) || Number(b.card.priority === 'URGENT') - Number(a.card.priority === 'URGENT'));
    // actor is rebuilt on every render from the same user and permissions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openCards, currentUser.id, currentUser.stationId, now, period, periodFrom, periodTo, today, assignedOnly]);
  const mineFilteredSteps = useMemo(() => mySteps.filter(({ card, step }) =>
    (!mineUrgentOnly || card.priority === 'URGENT')
      && matchesQuery(mineQuery, card.title, card.brief, card.target?.title, step.title, step.assigneeName, stepTypeName(stepTypes, step.type))
  ), [mySteps, mineUrgentOnly, mineQuery, stepTypes]);
  const myStepCounts = {
    open: mySteps.length,
    late: mySteps.filter(({ card, step }) => isStepOwnLate(card, step, now)).length,
    blocked: mySteps.filter(({ step }) => step.status === 'BLOCKED').length,
    urgent: mySteps.filter(({ card }) => card.priority === 'URGENT').length,
  };
  const [previewStep, setPreviewStep] = useState('');
  const colleagueOpenLoads = useMemo(() => {
    const loads = openStepLoads(openCards.flatMap(card => card.steps));
    return users
      .filter(user => user.isActive !== false && !user.deletedAt)
      .map(user => ({ id: user.id, name: user.fullName, ...(loads.get(user.id) || { count: 0, minutes: 0, unknown: 0 }) }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ar'));
  }, [openCards, users]);
  const openSteps = openCards.flatMap(card => card.steps.filter(isStepOpen).map(step => ({ key: JSON.stringify([card.id, step.id]), card, step })));
  const projected = openSteps.find(item => item.key === previewStep)?.step;

  const board = useMemo(() => {
    const airing = openCards.filter((c) => c.airAt && stationDay(c.airAt) === today).sort((a, b) => a.airAt!.localeCompare(b.airAt!));
    const needDecision = openCards.filter((c) => cardState(c, now) === 'BLOCKED' || isCardLate(c, now)).sort((a, b) => Number(b.priority === 'URGENT') - Number(a.priority === 'URGENT') || (a.airAt || a.dueAt || '9').localeCompare(b.airAt || b.dueAt || '9'));
    const count = (s: CardState) => openCards.filter((c) => cardState(c, now) === s).length;
    // A blocked card past its deadline counts in both «متعطلة» and «متأخرة».
    const late = openCards.filter((c) => isCardLate(c, now)).length;
    return { airing, needDecision, ready: count('READY'), late, blocked: count('BLOCKED'), working: count('IN_PROGRESS') + count('NEW') };
  }, [openCards, today, now]);

  const stationLoads = useMemo(() => {
    if (!isMidone || !openCards.length) return [];
    const counts = new Map<string, number>();
    for (const card of openCards) {
      const id = card.ownerStationId || card.steps.find((s) => s.stationId)?.stationId;
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const rows = stations
      .map((s) => ({ id: s.id, name: s.name, count: counts.get(s.id) ?? 0 }))
      .filter((r) => r.count > 0)
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ar'))
      .slice(0, 3);
    return rows;
  }, [isMidone, openCards, stations]);
  const maxStationLoad = Math.max(1, ...stationLoads.map((r) => r.count));

  const filtered = useMemo(() => {
    const dueDates = (card: ProductionCard) => [card.dueAt, ...card.steps
      .filter(step => step.status !== 'SKIPPED' && (!assignedOnly || step.assigneeId === currentUser.id))
      .map(step => step.dueAt)];
    const priority = (card: ProductionCard) => {
      const index = OPEN_STATES.indexOf(cardState(card, now));
      return index < 0 ? OPEN_STATES.length : index;
    };
    if (workQueue) return cards.filter(card => {
      if (card.status !== 'OPEN') return false;
      if (workQueue === 'mine') return card.ownerId === currentUser.id || card.steps.some(step => isStepOpen(step) && step.assigneeId === currentUser.id);
      if (workQueue === 'open') return true;
      return cardStates(card, now).includes(workQueue === 'late' ? 'LATE' : 'BLOCKED');
    }).sort((a, b) => priority(a) - priority(b));
    return cards
      .filter(card => stateFilter === 'ALL' || (stateFilter === 'OPEN' ? card.status === 'OPEN' : cardStates(card, now).includes(stateFilter)))
      .filter(card => kind === 'ALL' || card.kind === kind)
      .filter(card => !canManage || !unassignedOnly || (card.status === 'OPEN' && card.steps.some(step => isStepOpen(step) && !step.assigneeId && !step.stationId && !step.departmentId)))
      .filter(card => isWithinPeriod(period, today, [...dueDates(card), card.airAt], { from: periodFrom, to: periodTo }))
      .filter(card => station === 'ALL' || inStation(card.ownerStationId) || card.steps.some(step => inStation(step.stationId)))
      .filter(card => matchesQuery(query, card.title, cardKindName(card.kind, settings.cardKinds), card.brief, card.ownerName, card.target?.title, card.templateName, card.steps.map(step => step.assigneeName || '')))
      .map(card => ({ card, due: sort === 'DUE' ? firstScheduleInstant(dueDates(card)) : Infinity, priority: priority(card) }))
      .sort((a, b) => compareCardOrder(sort, a.card, b.card, a.due, b.due) || a.priority - b.priority
        || (b.card.updatedAt || '').localeCompare(a.card.updatedAt || ''))
      .map(({ card }) => card);
  }, [cards, workQueue, stateFilter, kind, settings.cardKinds, canManage, unassignedOnly, period, periodFrom, periodTo, today, assignedOnly, currentUser.id, station, inStation, query, sort, now]);
  const page = useIncremental(filtered, 40, `${workQueue}|${stateFilter}|${kind}|${station}|${period}|${query}|${unassignedOnly}|${sort}|${periodFrom}|${periodTo}`);

  const openTarget = (card: ProductionCard) => {
    const path = cardTargetPath(card);
    if (!path || !canOpenWorkTarget(currentUser, path)) return;
    if (card.target?.kind === 'news') onOpenNews(card.target.id);
    else if (card.target?.kind === 'episode') onOpenEpisode(card.target.id);
    else if (card.target?.kind === 'bulletin') navigateTo.emit(path);
  };

  const cardRow = (card: ProductionCard, extra?: React.ReactNode) => {
    const states = cardStates(card, now);
    const progress = cardProgress(card);
    const waiting = currentStep(card);
    return (
      <li key={card.id}>
        <button type="button" onClick={() => onFocus(card.id)} className={`w-full text-right bg-white border rounded-2xl p-3 sm:p-4 space-y-1.5 hover:border-blue-300 ${card.priority === 'URGENT' && card.status === 'OPEN' ? 'border-red-300' : 'border-slate-200'}`}>
          <span className="flex flex-wrap items-center gap-2 text-2xs">
            <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-bold">{cardKindName(card.kind, settings.cardKinds)}</span>
            {states.map((state) => (
              <span key={state} className={`px-2 py-0.5 rounded-md border font-bold ${CARD_STATE_STYLE[state]}`}>{cardStateLabel(state)}</span>
            ))}
            {states.includes('READY') && <ScriptApprovalBadge card={card} />}
            {card.priority === 'URGENT' && <span className="px-2 py-0.5 rounded-md bg-red-600 text-white font-bold">عاجل</span>}
            {card.ownerStationId && <span className="px-2 py-0.5 rounded-md border border-slate-200 text-slate-700">محطة {stationName(stations, card.ownerStationId)}</span>}
            <span className="text-slate-600 tabular-nums" title={`أُنجز ${progress.done} من ${progress.total}`}>المهام {progress.done}/{progress.total}</span>
            {card.airAt && <span className="text-slate-600 mr-auto">البث {when(card.airAt)}</span>}
          </span>
          <span className="block text-sm font-bold text-slate-900">{card.title}</span>
          <span className="flex flex-wrap gap-x-4 gap-y-1 text-2xs text-slate-600">
            {waiting && card.status === 'OPEN' && (
              <span>
                 الخطوة التالية: {stepTypeName(stepTypes, waiting.type)} · {stepAssigneeLabel(waiting, stations, labelDepartment)}
              </span>
            )}
             {card.status === 'OPEN' && (waiting?.dueAt || card.dueAt) && <span>{waiting?.dueAt ? 'تسليم الخطوة' : 'تسليم التكليف'} · {waiting?.dueAt ? stepDeadline(waiting, zone) : when(card.dueAt)}</span>}
             {card.target?.title && <span className="break-words">مادة البث: {card.target.title}</span>}
            <span>القرار: {card.ownerName || '—'}</span>
            {card.templateName && <span>القالب: {card.templateName}</span>}
          </span>
          <CardTimingValues card={card} now={now} />
          {extra}
        </button>
      </li>
    );
  };

  const form = (
    <CardFormPage
      isOpen={formOpen}
      guided={guidedMode === 'free'}
      onClose={() => {
        setFormOpen(false);
        setPromotionDraft(null);
        setGuidedMode(null);
        setCreationFocus(null);
      }}
      card={editing}
      draft={editing ? undefined : promotionDraft ?? undefined}
      users={users}
      currentUser={currentUser}
      onSaved={(saved, text) => {
        if (!editing && creationFocus) void attachFocusToCreatedRecord(creationFocus, 'productionCards', saved.id);
        if (promotionDraft?.sourceTaskId) {
          try {
            const source = apiService.getTasks().find((t) => t.id === promotionDraft.sourceTaskId);
            if (source) {
              apiService.saveTask({
                ...source,
                relatedEntityType: 'CARD',
                relatedEntityId: saved.id,
                relatedEntityTitle: saved.title,
              });
            }
          } catch {
            // Card creation succeeded; task back-link is best-effort if the user lacks task-edit permission.
          } finally {
            setPromotionDraft(null);
          }
        }
        refresh();
        notify({ type: 'success', message: text, action: editing ? undefined : { label: 'فتح التكليف', run: () => onFocus(saved.id) } });
        if (!editing) setTab('ALL');
      }}
    />
  );

  /** «حفظ كقالب»: the chain of this assignment becomes a template to reuse. */
  const saveAsTemplate = async (card: ProductionCard) => {
    const name = await promptDialog({ title: 'حفظ كقالب', label: 'اسم القالب', required: true, defaultValue: card.templateName || card.title });
    if (!name?.trim()) return;
    // Opens the template page on the draft so the manager reviews who does each step before saving.
    setTemplateForm({ open: true, template: templateFromCard(card, name) });
  };

  const templatePages = (
    <>
      <TemplateFormPage
        isOpen={templateForm.open}
        template={templateForm.template}
        onClose={() => setTemplateForm({ open: false, template: null })}
        onSaved={() => {
          setTemplates(apiService.getWorkflowTemplates());
          setTab('TEMPLATES');
        }}
      />
      <AssignFromTemplatePage
        isOpen={assignForm.open}
        guided={guidedMode === 'template'}
        templateId={assignForm.templateId}
        currentUser={currentUser}
        onClose={() => {
          setAssignForm({ open: false, templateId: null });
          setGuidedMode(null);
          setCreationFocus(null);
        }}
        onCreated={(card) => {
          if (creationFocus) void attachFocusToCreatedRecord(creationFocus, 'productionCards', card.id);
          refresh();
          onFocus(card.id);
        }}
      />
    </>
  );

  // A card has its own address (/cards/<id>): Back returns to the list, and links open it directly.
  if (focusId && !requestedFocus) {
    return (
      <>
        {opened ? (
          <CardDetail
            now={now}
            card={opened}
            onClose={() => onFocus(null)}
            onEdit={(card) => {
              setEditing(card);
              setFormOpen(true);
            }}
            onOpenTarget={openTarget}
            onSaveAsTemplate={canManage ? saveAsTemplate : undefined}
          />
        ) : (
          <div className="max-w-xl mx-auto text-center space-y-3 py-16">
            <p className="text-sm font-bold text-slate-800">هذا التكليف غير موجود أو حُذف.</p>
            <button type="button" onClick={() => onFocus(null)} className="min-h-11 px-4 rounded-xl border border-slate-200 bg-white text-sm font-bold text-slate-700">
              العودة إلى التكليفات
            </button>
          </div>
        )}
        {form}
        {templatePages}
      </>
    );
  }

  const empty = (text: string) => <p className="px-4 py-4 text-center text-sm leading-relaxed text-slate-600 bg-white border border-dashed border-slate-300 rounded-2xl">{text}</p>;

  return (
    <div data-midone-daily="cards" className="space-y-5">
      <div className="workspace-heading flex flex-col items-stretch md:flex-row md:items-end justify-between gap-3">
        <div className="flex-none md:flex-[1_1_19rem]">
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <ClipboardList className="w-5 h-5 text-blue-600" />
            التكليفات
          </h1>
          <p className="text-xs text-slate-600 mt-1">{assignedOnly ? 'افتح تكليفاتك لمعرفة المطلوب ومواعيد التسليم وتحديث خطواتك.' : 'التكليف يجمع خطوات متعددة لإنجاز مادة واحدة وتسليمها بين الأقسام والمحطات.'}</p>
        </div>
        {(canManage || trashLink) && (
          <div className="workspace-actions grid w-full min-w-0 grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center sm:self-center">
            {canManage && canCreate && <button type="button" onClick={() => { setCreationFocus(null); setWizardOpen(true); }}
              className="col-span-full inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-blue-200 bg-white px-4 py-2 text-xs font-bold text-blue-800 shadow-2xs transition-colors hover:bg-blue-50">
              <ListChecks className="size-4" aria-hidden="true" /> معالج التكليف
            </button>}
            {canManage && <>
            <button
              type="button"
              data-tour="card-create"
              onClick={() => setAssignForm({ open: true, templateId: null })}
              className="inline-flex items-center justify-center gap-1.5 min-h-11 px-2 sm:px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-2xs transition-colors"
            >
              <LayoutTemplate className="w-4 h-4" />
              تكليف من قالب
            </button>
            <button
              type="button"
              onClick={() => {
                setEditing(null);
                setFormOpen(true);
              }}
              className="inline-flex items-center justify-center gap-1.5 min-h-11 px-2 sm:px-4 py-2 border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-bold shadow-2xs transition-colors"
            >
              <Plus className="w-4 h-4" />
              تكليف حر
            </button>
            </>}
            {trashLink}
          </div>
        )}
      </div>
      <CardAssignmentModePicker open={wizardOpen && canCreate} hasTemplates={templates.some(template => !!assignmentTemplate(template))}
        onClose={() => { setWizardOpen(false); setCreationFocus(null); }} onChoose={mode => {
          setWizardOpen(false);
          setGuidedMode(mode);
          if (mode === 'template') setAssignForm({ open: true, templateId: null });
          else {
            setEditing(null);
            setPromotionDraft(null);
            setFormOpen(true);
          }
        }} />

      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <FilterTabs<Tab> className="max-sm:w-full"
          label="التكليفات"
          active={tab}
          onChange={value => { onClearQueue?.(); setTab(value); }}
          tabs={[
            // The count matches the rows shown: my steps and the ones offered to me.
            { id: 'MINE', label: 'مهامي', count: mySteps.length, tone: 'blue' },
            ...(!assignedOnly ? [{ id: 'TODAY' as const, label: 'متابعة اليوم', count: board.needDecision.length, tone: 'amber' as const }] : []),
            { id: 'ALL', label: assignedOnly ? 'تكليفاتي' : 'كل التكليفات', count: openCards.length, tone: 'slate' },
            ...(!assignedOnly ? [{ id: 'TEMPLATES' as const, label: 'القوالب', count: templates.filter((t) => !t.archived).length, tone: 'violet' as const, secondary: true }] : []),
            ...(canManage ? [{ id: 'REPORTS' as Tab, label: 'التقارير', tone: 'slate' as const, secondary: true }] : []),
          ]}
        />

        {(tab === 'MINE' || tab === 'ALL') && <div className="flex min-w-0 flex-wrap items-end gap-2 text-xs font-semibold text-slate-700 max-sm:w-full">
          <label className="grid gap-1 max-sm:w-full">فترة التكليفات
            <select id="card-work-period" value={period} onChange={event => setPeriod(event.target.value as CardWorkPeriod)} className={SELECT}>
              {CARD_WORK_PERIODS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          {period === 'CUSTOM' && <div className="w-full sm:w-[22rem]"><QueueDateRange from={periodFrom} to={periodTo} onFrom={setPeriodFrom} onTo={setPeriodTo} /></div>}
        </div>}
      </div>

      {isMidone && !assignedOnly && !workQueue && (tab === 'TODAY' || tab === 'ALL') && stationLoads.length > 0 && (
        <section aria-label="أعباء المحطات" className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sm:col-span-3">
            <h2 className="text-sm font-bold text-slate-900">التكليفات المفتوحة حسب المحطة</h2>
            <p className="text-xs text-slate-600">أبرز ثلاث محطات من السجلات المحمّلة حاليًا، قبل تصفية الجدول؛ ليست إجمالي الأعباء.</p>
          </div>
          {stationLoads.map((item, idx) => {
            const barTone = idx === 0 ? 'bg-blue-600' : idx === 1 ? 'bg-slate-600' : 'bg-emerald-600';
            const textTone = idx === 0 ? 'text-blue-700' : idx === 1 ? 'text-slate-800' : 'text-emerald-700';
            return (
              <article key={item.id} className="flex min-w-0 flex-col gap-2.5 rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs">
                <div className="flex min-w-0 items-center justify-between gap-2">
                  <span className="truncate text-xs font-bold text-slate-900">{item.name}</span>
                  <span className={`shrink-0 text-xs font-bold tabular-nums ${textTone}`}>{item.count} مفتوحة</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
                  <div className={`h-full rounded-full ${barTone}`} style={{ width: `${Math.max(8, Math.round((item.count / maxStationLoad) * 100))}%` }} />
                </div>
              </article>
            );
          })}
        </section>
      )}

      {tab === 'MINE' && (
        <section className="space-y-2.5" aria-label="مهامي">
          <div className="space-y-3 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs">
            <div className="grid gap-2 sm:grid-cols-[minmax(12rem,1fr)_auto_auto] sm:items-center">
              <input type="search" aria-label="بحث في مهامي بالتكليفات" value={mineQuery} onChange={event => setMineQuery(event.target.value)} placeholder="بحث في مهامي…" className={`${SELECT} w-full`} />
              <label className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 text-xs font-semibold text-slate-700 cursor-pointer hover:bg-slate-100">
                <input type="checkbox" checked={mineUrgentOnly} onChange={event => setMineUrgentOnly(event.target.checked)} className="size-4 accent-red-600" />
                عاجل فقط
              </label>
              <button type="button" onClick={() => { setMineQuery(''); setMineUrgentOnly(false); setPeriod('ALL'); setPeriodFrom(''); setPeriodTo(''); }} className="min-h-11 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                إعادة ضبط الفلاتر
              </button>
            </div>
            <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
              {[
                { label: 'المعروضة', value: mineFilteredSteps.length },
                { label: 'المفتوحة', value: myStepCounts.open },
                { label: 'متأخرة', value: myStepCounts.late },
                { label: 'متعطلة', value: myStepCounts.blocked },
                { label: 'عاجلة', value: myStepCounts.urgent },
              ].map(item => <div key={item.label} className="rounded-xl border border-slate-200/70 bg-slate-50/80 px-3 py-2.5">
                <dt className="text-2xs font-semibold text-slate-600">{item.label}</dt>
                <dd className="font-mono text-lg font-bold tabular-nums text-slate-900">{item.value}</dd>
              </div>)}
            </dl>
          </div>
          {mineFilteredSteps.length === 0 && empty(mySteps.length === 0
            ? period === 'ALL' ? 'لا مهام مفتوحة باسمك الآن. ما يُسند إليك في أي تكليف يظهر هنا.' : 'لا مهام مفتوحة تطابق هذه الفترة.'
            : 'لا مهام تطابق البحث أو الفلاتر الحالية.')}
          <ul className="space-y-2">
            {mineFilteredSteps.map(({ card, step, claimable }) => (
              <li key={`${card.id}:${step.id}`}>
                <button type="button" onClick={() => onFocus(card.id)} className={`w-full text-right bg-white border rounded-2xl p-3 sm:p-4 space-y-1.5 hover:border-blue-300 ${step.returnedReason && !claimable ? 'border-violet-300' : step.status === 'BLOCKED' ? 'border-rose-300' : card.priority === 'URGENT' ? 'border-red-300' : 'border-slate-200'}`}>
                  <span className="flex flex-wrap items-center gap-2 text-2xs">
                    <span className="px-2 py-0.5 rounded-md bg-violet-50 text-violet-700 font-bold">{stepTypeName(stepTypes, step.type)}</span>
                    {claimable ? (
                      <span className="px-2 py-0.5 rounded-md border border-sky-200 bg-sky-50 text-sky-800 font-bold">{step.departmentId && !step.stationId ? 'متاحة لقسمك — استلمها' : 'متاحة لمحطتك — استلمها'}</span>
                    ) : (
                      <span className={`px-2 py-0.5 rounded-md border font-bold ${STEP_STATUS_STYLE[step.status]}`}>{stepStatusName(step.status)}</span>
                    )}
                    {step.returnedReason && !claimable && <span className="px-2 py-0.5 rounded-md bg-violet-50 text-violet-800 border border-violet-200 font-bold">معادة للتعديل</span>}
                    {isStepOwnLate(card, step, now) && <span className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200 font-bold">متأخرة</span>}
                    {card.priority === 'URGENT' && <span className="px-2 py-0.5 rounded-md bg-red-600 text-white font-bold">عاجل</span>}
                    {step.dueAt && <span className="text-slate-600 mr-auto">التسليم {stepDeadline(step, zone)}</span>}
                  </span>
                  <span className="block text-sm font-bold text-slate-900">{card.title}</span>
                  {step.title && <span className="block text-xs text-slate-600">{step.title}</span>}
                  {step.returnedReason && !claimable && <span className="block text-xs font-bold text-violet-800">أعادها {step.returnedByName || 'زميل'}: {step.returnedReason}</span>}
                   {step.blockedReason && step.status === 'BLOCKED' && <span className="block break-words text-xs text-rose-800">سبب التعطل: {step.blockedReason}</span>}
                   {card.target?.title && <span className="block break-words text-xs text-slate-600">مادة البث: {card.target.title}</span>}
                </button>
              </li>
            ))}
          </ul>
          {canManage && <details className="rounded-xl border border-slate-200 bg-white px-3">
            <summary className="min-h-11 cursor-pointer py-3 text-sm font-bold text-slate-800">حمل الخطوات المفتوحة لكل زميل ({colleagueOpenLoads.length})</summary>
            <label className="grid gap-1 text-xs font-bold">معاينة حمل كل زميل إذا أُسندت إليه الخطوة
              <select className="min-h-11 min-w-0 rounded-lg border px-2" value={previewStep} onChange={e => setPreviewStep(e.target.value)}>
                <option value="">بدون محاكاة</option>
                {openSteps.map(({ key, card, step }) => <option key={key} value={key}>{card.title} · {step.title || step.type}</option>)}
              </select>
            </label>
            <ul className="divide-y divide-slate-100">
              {colleagueOpenLoads.map(user => <li key={user.id} className="flex min-h-10 items-center justify-between gap-3 py-2 text-sm">
                <span>{user.name}</span>
                <strong className="tabular-nums text-slate-900">{user.count} خطوات · {user.minutes} د متبقية · {user.unknown} بلا تقدير
                  {projected && projected.assigneeId !== user.id && <span className="block text-blue-800">بعد الإسناد · {projected.estimateMinutes ? (user.minutes + Math.max(0, projected.estimateMinutes - (projected.spentMinutes || 0))) + ' د' : 'خطوة إضافية بلا تقدير'}</span>}
                </strong>
              </li>)}
              {!colleagueOpenLoads.length && <li className="py-3 text-sm text-slate-500">لا يوجد زملاء نشطون لعرض حملهم.</li>}
            </ul>
          </details>}
        </section>
      )}

      {tab === 'TODAY' && !assignedOnly && (
        <div className="space-y-5">
          <dl className="grid grid-cols-2 min-[360px]:grid-cols-4 gap-px overflow-hidden rounded-2xl border border-slate-200 bg-slate-200">
            {[
              { label: 'متعطلة', value: board.blocked, tone: 'text-rose-700' },
              { label: 'متأخرة', value: board.late, tone: 'text-amber-700' },
              { label: cardStateLabel('READY'), value: board.ready, tone: 'text-emerald-700' },
              { label: 'قيد العمل', value: board.working, tone: 'text-slate-900' },
            ].map((stat) => (
              <div key={stat.label} className="min-w-0 bg-white px-2 py-2.5 sm:px-4 sm:py-3">
                <dt className="text-2xs font-semibold text-slate-700">{stat.label}</dt>
                <dd className={`mt-1 font-mono text-xl sm:text-2xl font-bold tabular-nums ${stat.value ? stat.tone : 'text-slate-900'}`}>{stat.value}</dd>
              </div>
            ))}
          </dl>

          <section className="space-y-2">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <AlertTriangle className={board.needDecision.length ? "size-4 text-amber-600" : "size-4 text-slate-500"} aria-hidden />
              تحتاج قراراً
            </h2>
            {board.needDecision.length === 0 ? empty('لا شيء متعطل أو متأخر.') : (
              <ul className="space-y-2">
                {board.needDecision.map((card) =>
                  cardRow(
                    card,
                    <span className="block text-xs font-bold text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-2">
                      السبب: {cardHoldReason(card, stepTypes, now, stations) || 'تجاوزت موعد التسليم'}
                    </span>
                  )
                )}
              </ul>
            )}
          </section>

          <section className="space-y-2">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Radio className="w-4 h-4 text-blue-600" />
              يُبث اليوم
            </h2>
            {board.airing.length === 0 ? empty('لا تكليفات بموعد بث اليوم.') : (
              <div role="region" aria-label="جدول ما يُبث اليوم" className="midone-work-surface bg-white border border-slate-200 rounded-xl">
                <table role="table" className="max-sm:block w-full text-xs">
                  <thead role="rowgroup" className="max-sm:sr-only">
                    <tr role="row" className="text-right text-slate-600 border-b border-slate-200">
                      <th role="columnheader" scope="col" className="p-3 font-bold">البث</th>
                      <th role="columnheader" scope="col" className="p-3 font-bold">المادة</th>
                      <th role="columnheader" scope="col" className="p-3 font-bold">الحالة</th>
                      <th role="columnheader" scope="col" className="p-3 font-bold">بانتظار</th>
                    </tr>
                  </thead>
                  <tbody role="rowgroup" className="max-sm:block">
                    {board.airing.map((card) => {
                      const states = cardStates(card, now);
                      const waiting = currentStep(card);
                      return (
                        <tr role="row" key={card.id} className="max-sm:grid max-sm:grid-cols-[auto_minmax(0,1fr)] max-sm:items-center max-sm:gap-x-3 max-sm:gap-y-1 max-sm:px-3 max-sm:py-2 border-b border-slate-200 last:border-0">
                          <td role="cell" className="sm:p-3 font-bold tabular-nums whitespace-nowrap">{timeOnly(card.airAt)}</td>
                          <td role="cell" className="sm:p-3 min-w-0 [overflow-wrap:anywhere]">
                            <button type="button" onClick={() => onFocus(card.id)} className="min-h-11 sm:min-h-8 font-bold max-sm:text-sm text-blue-700 hover:underline text-right">{card.title}</button>
                            <CardTimingValues card={card} now={now} />
                          </td>
                          <td role="cell" className="max-sm:col-span-full sm:p-3">
                            <span className="flex flex-wrap gap-1">
                              {states.map((state) => (
                                <span key={state} className={`px-2 py-0.5 rounded-md border font-bold whitespace-nowrap ${CARD_STATE_STYLE[state]}`}>{cardStateLabel(state)}</span>
                              ))}
                              {states.includes('READY') && <ScriptApprovalBadge card={card} />}
                            </span>
                          </td>
                          <td role="cell" className="max-sm:col-span-full sm:p-3 text-slate-700 [overflow-wrap:anywhere]">
                            <span className="sm:hidden font-semibold" aria-hidden="true">بانتظار </span>
                            {waiting ? `${stepTypeName(stepTypes, waiting.type)} — ${stepAssigneeLabel(waiting, stations, labelDepartment)}` : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {tab === 'ALL' && (
        <section className="space-y-3" aria-label="كل التكليفات">
          {workQueue ? <div role="group" aria-label="نطاق قائمة التكليفات" className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm">
            <strong>{WORK_QUEUE_LABELS[workQueue]}</strong><span className="text-xs text-slate-600">{filtered.length} تكليف</span>
            <button type="button" className="min-h-11 px-2 font-semibold text-blue-800" onClick={onClearQueue}>العودة إلى عرضي المحفوظ</button>
          </div> : <div role="group" aria-label="تصفية التكليفات" className="midone-toolbar midone-card-filters grid grid-cols-2 items-center gap-2 sm:flex sm:flex-wrap">
            <input type="search" aria-label="بحث في التكليفات" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="بحث بالعنوان أو الشخص…" className={`${SELECT} col-span-full w-full sm:w-56`} />
            <select aria-label="الحالة" value={stateFilter} onChange={(e) => setStateFilter(e.target.value as 'ALL' | 'OPEN' | CardState)} className={SELECT}>
              <option value="OPEN">كل الجارية</option>
              <option value="ALL">كل الحالات</option>
              {(Object.keys(CARD_STATE_NAMES) as CardState[]).map((s) => (
                <option key={s} value={s}>{cardStateLabel(s)}</option>
              ))}
            </select>
            <select aria-label="المحطة" value={station} onChange={(e) => setStation(e.target.value)} className={SELECT}>
              <option value="ALL">كل المحطات</option>
              {stationGroups.length > 0 && (
                <optgroup label="مجموعات المحطات">
                  {stationGroups.map((g) => <option key={g.id} value={`group:${g.id}`}>{g.name}</option>)}
                </optgroup>
              )}
              {stations.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
            <div className="col-span-full min-w-0 sm:w-56">
              <SearchableSelect aria-label="نوع المادة" label="أنواع الأخبار والمواد" value={kind} onChange={setKind}
                className={`${SELECT} w-full`} options={[{ value: 'ALL', label: 'كل الأنواع', fixed: true }, ...kindOptions]} />
            </div>
            <select aria-label="ترتيب التكليفات" value={sort} onChange={event => setSort(event.target.value as CardSort)} className={SELECT}>
              {CARD_SORT_OPTIONS.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
            </select>
            {canManage && <label className="col-span-full flex min-h-11 items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={unassignedOnly} onChange={e => setUnassignedOnly(e.target.checked)} />
              فيها مهام بلا إسناد
            </label>}
            <button type="button" onClick={() => {
              setQuery(''); setStateFilter('OPEN'); setStation('ALL'); setKind('ALL'); setUnassignedOnly(false);
              setSort('FOLLOW_UP'); setPeriod('ALL'); setPeriodFrom(''); setPeriodTo('');
            }} className="col-span-full min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50">
              إعادة ضبط الفلاتر
            </button>
          </div>}
          {filtered.length === 0 && empty(cards.length === 0 ? 'لا تكليفات بعد. يبدأ التكليف من «تكليف من قالب» ويرافق المادة حتى البث.' : 'لا تكليفات تطابق التصفية.')}
          <ul className="space-y-2">{page.visible.map((card) => cardRow(card))}</ul>
          <ShowMore remaining={page.remaining} onMore={page.showMore} noun="تكليف" />
          <CollectionPager collection="productionCards" query={workQueue ? undefined : query} noun="التكليفات" />
        </section>
      )}

      {tab === 'TEMPLATES' && !assignedOnly && (
        <TemplatesPanel
          templates={templates}
          cards={cards}
          canManage={canManage}
          onUse={(t) => setAssignForm({ open: true, templateId: t.id })}
          onEdit={(t) => setTemplateForm({ open: true, template: t })}
          onNew={() => setTemplateForm({ open: true, template: null })}
        />
      )}

      {tab === 'REPORTS' && canManage && <AssignmentReports cards={cards} now={now} />}

      {form}
      {templatePages}
    </div>
  );
};

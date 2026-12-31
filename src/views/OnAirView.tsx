import { UserNameSelect } from '../components/common/UserNameSelect';
import { createDepartmentLabeler } from '../services/departmentLabels';
import { arabicDate } from '../shared/dates';
import { appLocale, displayZoneName } from '../shared/dateFormat';
import { stationsOf } from '../shared/stations';
import { airDisplayDefault, type AirDisplayMode } from '../shared/airDisplay';
import { AirBroadcastCapture } from '../components/onair/AirBroadcastCapture';
import { matchesQuery } from '../shared/search';
import { AirDisplayControls } from '../components/onair/AirDisplayControls';
import { OfflineAirPreparation } from '../components/onair/OfflineAirPreparation';
import { AirScriptPanel } from '../components/onair/AirScriptPanel';
import { evaluateBulletinReadiness } from '../shared/bulletinReadiness';
import { rundownWarning, segmentSignals, storySignals, type ReadinessSignals } from '../shared/rundownReadiness';
import { RundownSignals } from '../components/rundown/RundownSignals';
import { RundownGap } from '../components/onair/RundownGap';
import { ReadinessPanel } from '../components/bulletins/ReadinessPanel';
import { AirSourceStatus } from '../components/onair/AirSourceStatus';
import { PrompterCorrectionCue } from '../components/onair/PrompterCorrectionCue';
import { BulletinCorrectionNotices } from '../components/onair/BulletinCorrectionNotices';
import { useAirConnection } from '../hooks/useAirConnection';
import { dataStore } from '../services/dataStore';
import { confirmDialog, promptDialog } from '../services/dialogs';
import { notify } from '../services/notify';
import { sendBulletinPlaybackFailure } from '../services/bulletinAirCue';
import { navigateTo } from '../services/uiEvents';
import { AsRunPanel } from '../components/onair/AsRunPanel';
import { segmentGuests } from '../shared/episodePlan';
import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, ArrowUpRight, ChevronLeft, ChevronRight, ExternalLink, ListVideo, Lock, Megaphone, MonitorPlay, Play, Radio, Search, Square, Unlock } from 'lucide-react';
import type { Episode, User } from '../types';
import { apiService } from '../services/api';
import { RbacService } from '../services/rbacService';
import { useLiveData } from '../hooks/useLiveData';
import { useCollection } from '../hooks/useCollection';
import { departmentIdOf, departmentName, departmentsOf } from '../shared/departments';
import { type AirControlAction, recoveryReasonError, canControlOnAir, CUE_PRESETS, Cue, formatClock, liveTiming, PRESENTER_INSTRUCTIONS } from '../shared/onair';
import { useAirDisplayTiming } from '../components/onair/useAirDisplayTiming';
import { estimatedSegmentRead, presenterKey, rundownBackTimes } from '../shared/presenterTiming';
import { clockOf, minutesOfDay, storyTiming, storyTypeOf } from '../shared/bulletins';
import { episodeReadiness, segmentReadiness } from '../shared/production';
import { stationTimeZone } from '../shared/dates';
import { programmeSeconds, secondsUntilStart, stationWall } from '../shared/stationTime';
import { DriftIndicator } from '../components/onair/DriftIndicator';
import { countLabel } from '../shared/arabicPlural';
import { EP_NOUNS } from '../shared/episodeNouns';
import { offlineAirStateMarker, serializeOfflineAirSnapshot, type OfflineAirSourceVersion } from '../shared/offlineAirFreshness';
import { useUiStyle } from '../hooks/useUiStyle';

interface OnAirViewProps {
  currentUser: User;
  onOpenStudioScreen: (episodeId: string) => void;
  selectedShowId: string | null;
  onSelectShow: (id: string) => void;
}

/** Live control of the show, shared in real time with every department. */
/** On-air control and the As-Run log (what actually aired). */
export const OnAirView: React.FC<OnAirViewProps> = (props) => {
  const { isClassic, isMidone } = useUiStyle();
  useLiveData(['roles', 'users', 'settings']);
  const [tab, setTab] = useState<'CONTROL' | 'ASRUN'>('CONTROL');
  const canControl = canControlOnAir(props.currentUser, (p) => RbacService.hasPermission(props.currentUser, p));
  const liveNow = apiService.getOnAirStates().find((s) => s.status === 'LIVE');
  const tabDefs = [
    ['CONTROL', 'التحكم بالبث'],
    ['ASRUN', 'سجل البث الفعلي'],
  ] as const;

  const handleTabKeyDown = (event: React.KeyboardEvent, index: number) => {
    const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? tabDefs.length - 1
      : event.key === 'ArrowLeft' ? (index + 1) % tabDefs.length
      : event.key === 'ArrowRight' ? (index + tabDefs.length - 1) % tabDefs.length : undefined;
    if (nextIndex === undefined) return;
    event.preventDefault();
    const next = tabDefs[nextIndex][0];
    setTab(next);
    document.getElementById(`onair-tab-${next}`)?.focus();
  };

  if (isClassic) {
    return (
      <div className="space-y-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">وضع الهواء</h1>
          <p className="text-xs text-slate-500 mt-1">
            {canControl ? 'يظهر الانتقال بين الفقرات لدى الاستديو والملقن وكل الأقسام.' : 'متابعة مباشرة لما على الهواء (التحكم للمخرج والكنترول).'}
          </p>
        </div>
        <div role="tablist" aria-label="وضع الهواء" className="flex flex-wrap gap-2 border-b border-slate-200 pb-2 text-xs font-bold">
          {tabDefs.map(([id, label], index) => (
            <button
              key={id}
              id={`onair-tab-${id}`}
              type="button"
              role="tab"
              aria-selected={tab === id}
              tabIndex={tab === id ? 0 : -1}
              onClick={() => setTab(id)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
              className={`min-h-11 px-3 py-2 rounded-xl ${tab === id ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
            >
              {label}
            </button>
          ))}
        </div>
        {tab === 'ASRUN' && liveNow && (
          <div role="status" className="theme-fixed flex flex-wrap items-center justify-between gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-xs font-bold text-white">
            <span>بث مباشر جارٍ الآن: {liveNow.programName ? `${liveNow.programName} — ` : ''}{liveNow.episodeTitle}</span>
            <button type="button" onClick={() => setTab('CONTROL')} className="min-h-9 rounded-lg bg-white/15 px-3 py-1.5 text-xs font-bold text-white hover:bg-white/25">
              العودة للتحكم بالبث
            </button>
          </div>
        )}
        {tab === 'CONTROL' ? <OnAirControl {...props} /> : <AsRunPanel currentUser={props.currentUser} />}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className={isMidone
        ? 'midone-studio-controls theme-fixed flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-air-panel px-4 py-3 text-slate-100 shadow-md'
        : 'flex flex-wrap items-center justify-between gap-3'}>
        <div className={isMidone ? "flex flex-wrap items-center gap-3" : undefined}>
          {isMidone && (
            <button
              type="button"
              onClick={() => navigateTo.emit('/')}
              className="min-h-11 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-700 bg-air-card hover:bg-slate-800 text-slate-100 text-xs font-bold transition-colors whitespace-nowrap"
            >
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
              العودة إلى النظام
            </button>
          )}
          <div>
            <h1 className={isMidone ? 'no-strap text-xl sm:text-2xl font-bold text-white tracking-tight' : 'text-xl sm:text-2xl font-bold text-slate-900 tracking-tight'}>وضع الهواء</h1>
            <p className={isMidone ? 'text-xs sm:text-sm text-slate-300 mt-0.5' : 'text-xs sm:text-sm text-slate-500 mt-1'}>
              {canControl ? 'يظهر الانتقال بين الفقرات لدى الاستديو والملقن وكل الأقسام.' : 'متابعة مباشرة لما على الهواء (التحكم للمخرج والكنترول).'}
            </p>
          </div>
        </div>
        <div role="tablist" aria-label="وضع الهواء" className={isMidone
          ? 'inline-flex flex-wrap gap-1 rounded-2xl border border-slate-700 bg-slate-950/70 p-1 text-xs font-bold'
          : 'inline-flex flex-wrap gap-1 rounded-2xl border border-slate-200/90 bg-white p-1.5 shadow-2xs text-xs font-bold'}>
          {tabDefs.map(([id, label], index) => (
            <button
              key={id}
              id={`onair-tab-${id}`}
              type="button"
              role="tab"
              aria-selected={tab === id}
              tabIndex={tab === id ? 0 : -1}
              onClick={() => setTab(id)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
              className={`min-h-11 px-4 py-2 rounded-xl transition-colors ${tab === id ? 'bg-blue-600 text-white shadow-2xs' : isMidone ? 'text-slate-200 hover:bg-slate-800 hover:text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {tab === 'ASRUN' && liveNow && (
        <div role="status" className="theme-fixed flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-red-600 px-4 py-3 text-xs font-bold text-white shadow-2xs">
          <span className="flex items-center gap-2">
            <span className="inline-block h-2 w-2 rounded-full bg-white animate-pulse" aria-hidden="true" />
            بث مباشر جارٍ الآن: {liveNow.programName ? `${liveNow.programName} — ` : ''}{liveNow.episodeTitle}
          </span>
          <button type="button" onClick={() => setTab('CONTROL')} className="min-h-11 sm:min-h-9 rounded-xl bg-white/15 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-white/25 transition-colors">
            العودة للتحكم بالبث
          </button>
        </div>
      )}
      {tab === 'CONTROL' ? <OnAirControl {...props} /> : <AsRunPanel currentUser={props.currentUser} />}
    </div>
  );
};

const OnAirControl: React.FC<OnAirViewProps> = ({ currentUser, onOpenStudioScreen, selectedShowId, onSelectShow }) => {
  const { isClassic } = useUiStyle();
  useLiveData(['onAir', 'episodes', 'bulletins', 'bulletinStories', 'cues', 'requests', 'media', 'guests', 'settings', 'users', 'notifications'], 1000);
  const settings = apiService.getSettings();
  const departments = departmentsOf(settings);
  const labelDepartment = createDepartmentLabeler();
  const [displayOverride, setDisplayOverride] = useState<AirDisplayMode | null>(null);
  const displayMode = displayOverride || airDisplayDefault(settings, 'onAir');
  const authorized = canControlOnAir(currentUser, (p) => RbacService.hasPermission(currentUser, p));
  const connected = useAirConnection();
  // The station's clock and date, whatever zone this computer runs in.
  const stationZone = stationTimeZone(settings?.defaultTimezone);
  const nowMs = Date.now();
  const wall = stationWall(nowMs, stationZone);
  const today = wall.date;
  // Programme episodes and news bulletins both run here.
  const episodes = useCollection(['episodes', 'programs', 'bulletins', 'bulletinStories', 'onAir', 'settings'], () => apiService.getAirShows().filter(e => !e.deletedAt));
  const states = apiService.getOnAirStates();
  const liveIds = useMemo(() => states.filter(s => s.status === 'LIVE').map(s => s.episodeId), [states]);
  const candidates = useMemo(() => episodes
        .filter(
          (e) =>
            liveIds.includes(e.id) ||
            (e.status !== 'BROADCASTED' && (e.broadcastDate >= today || e.status === 'READY_FOR_BROADCAST' || e.status === 'ON_AIR'))
        )
        .sort((a, b) => Number(liveIds.includes(b.id)) - Number(liveIds.includes(a.id)) ||
          Number(a.broadcastDate < today) - Number(b.broadcastDate < today) ||
          `${a.broadcastDate} ${a.startTime}`.localeCompare(`${b.broadcastDate} ${b.startTime}`)), [episodes, liveIds, today]);
  const [defaultShowId] = useState(() => liveIds[0] || candidates.find(e => e.broadcastDate >= today)?.id || '');
  const episodeId = selectedShowId ?? defaultShowId;
  const [error, setError] = useState<string | null>(null);
  const [commandPending, setCommandPending] = useState(false);
  const [shortcutsLocked, setShortcutsLocked] = useState(false);
  const [rundownQuery, setRundownQuery] = useState('');
  const [cueText, setCueText] = useState('');
  const [cueLevel, setCueLevel] = useState<Cue['level']>('urgent');
  const [cueTargets, setCueTargets] = useState<string[]>([]);
  const [instructionText, setInstructionText] = useState('');
  const [instructionRecipient, setInstructionRecipient] = useState<{ showId: string; userId: string }>();

  const { episode, paces, isBulletin, bulletin, bulletinStories, bulletinPlan } =
    useAirDisplayTiming(episodes.find(e => e.id === episodeId) as Episode | undefined);
  const state = episode ? apiService.getOnAir(episode.id) : null;
  const rundown = useMemo(() => (episode?.rundown || []).filter(s => s && s.id), [episode?.rundown]);
  const live = state?.status === 'LIVE';
  const canControl = authorized && (!live || !state.operatorId || state.operatorId === currentUser.id);
  const pastShow = !!episode && episode.broadcastDate < today && !live;
  const timing = liveTiming(state, episode);
  const rundownRows = rundown.map((segment, position) => ({ segment, position })).filter(({ segment, position }) =>
    (live && position === timing?.index) || matchesQuery(rundownQuery, segment.title, segment.presenterName));
  const untilStart = episode && !live && state?.status !== 'ENDED' ? secondsUntilStart(episode.broadcastDate, episode.startTime, nowMs, stationZone) : null;
  const showLength = bulletin?.plannedSeconds || programmeSeconds(episode);
  const bulletinForecast = bulletinPlan?.rows;
  const gap = <RundownGap episode={episode} planned={showLength} state={state} timing={timing} />;
  const programmeForecast = useMemo(() => !isBulletin && episode?.startTime && showLength > 0 && rundown.some(segment => estimatedSegmentRead(segment, paces, episode.presenterName) !== null)
    ? rundownBackTimes(rundown, minutesOfDay(episode.startTime) * 60 + showLength, paces, episode.presenterName) : undefined, [isBulletin, episode?.startTime, episode?.presenterName, showLength, rundown, paces]);
  const currentOrFirst = timing?.current || rundown[0];
  const presenter = currentOrFirst?.presenterName || episode?.presenterName;
  const readingPace = bulletin?.readingWpm ? { wpm: bulletin.readingWpm, samples: 0, sessions: 0 } : paces.get(presenterKey(presenter));
  const currentStory = bulletinStories.find(story => story.id === currentOrFirst?.id && story.status === 'APPROVED');
  const estimatedRead = currentStory && readingPace ? storyTiming(currentStory, readingPace.wpm).read || null
    : currentOrFirst ? estimatedSegmentRead(currentOrFirst, paces, presenter) : null;
  const presenters = apiService.getUsers().filter(user => !user.deletedAt && user.isActive !== false && user.id !== currentUser.id && (user.role === 'PRESENTER' || departmentIdOf(user) === 'presenters'));
  const matchedPresenters = presenter ? presenters.filter(user => presenterKey(user.fullName) === presenterKey(presenter)) : [];
  const episodePresenterAccount = presenters.find(user => user.id === episode?.presenterId);
  const assigned = matchedPresenters.length === 1 ? matchedPresenters[0].id : !currentOrFirst?.presenterName ? episodePresenterAccount?.id : undefined;
  const manuallySelected = instructionRecipient?.showId === episodeId ? instructionRecipient?.userId : undefined;
  const selectedRecipient = manuallySelected !== undefined && (manuallySelected === '' || presenters.some(user => user.id === manuallySelected)) ? manuallySelected : assigned || '';
  const activeSession = live && state ? { showId: state.episodeId, startedAt: state.startedAt } : undefined;
  const context = { requests: apiService.getRequests(), media: apiService.getMedia(), guests: apiService.getGuests(), timeZone: stationZone };
  const issues = bulletin ? evaluateBulletinReadiness(bulletin, bulletinStories, apiService.getNews(), context.media, new Date(nowMs), stationZone, activeSession) : [];
  const signals = new Map<string, ReadinessSignals>();
  if (bulletin) {
    for (const story of bulletinStories) signals.set(story.id, storySignals(story, issues, context));
  } else {
    for (const segment of rundown) signals.set(segment.id, segmentSignals(segment, segmentReadiness(segment, episode, context), context));
  }
  const warnOnTake = (index: number) => {
    const warning = rundownWarning(signals.get(rundown[index].id));
    if (warning) notify({ type: 'warning', message: `تنبيه جاهزية «${rundown[index].title}» · ${warning}` });
  };
  const bulletinBlocked = isBulletin && (!bulletin || rundown.length === 0 || issues.some(issue => issue.severity === 'blocker'));
  const canOpenBulletin = RbacService.canOpenScreen(currentUser, 'bulletins');
  const bulletinPreflight = !live && bulletin && bulletinPlan && (
    <ReadinessPanel issues={issues} stories={bulletinStories} users={apiService.getUsers()} stations={stationsOf(settings)}
      timing={bulletinPlan} airStoryCount={rundown.length} onOpen={canOpenBulletin ? story => {
        try { sessionStorage.setItem('madar-open-bulletin-story', story.id); } catch { /* The bulletin remains reachable. */ }
        navigateTo.emit(`/bulletins/${encodeURIComponent(bulletin.id)}`);
      } : undefined} />
  );
  const canOpenEpisode = RbacService.canOpenScreen(currentUser, 'episode-workspace');
  const offlineSources: { collection: OfflineAirSourceVersion[0]; id: string }[] = episode ? [
    { collection: isBulletin ? 'bulletins' : 'episodes', id: episode.id },
    ...(isBulletin ? rundown.map(segment => ({ collection: 'bulletinStories' as const, id: segment.id })) : []),
  ] : [];
  const synchronized = episode && dataStore.synchronizedVersions(currentUser.id, offlineSources, { collection: 'onAir', id: episode.id });
  const offlineSnapshot = synchronized ? serializeOfflineAirSnapshot(
    offlineSources.map(({ collection, id }, index) => [collection, id, synchronized.versions[index]]),
    offlineAirStateMarker(state ? { ...state } : null),
  ) : undefined;
  // A bulletin is ready when every story on air is approved; an episode when every department delivered.
  const readiness = episode && !isBulletin
    ? episodeReadiness(episode, context)
    : null;
  const myCues = apiService
    .getCues()
    .filter((c) => c.fromId === currentUser.id && (!episode || !c.episodeId || c.episodeId === episode.id))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 5);

  const run = async (fn: () => any, collection: 'onAir' | 'cues' = 'onAir') => {
    if (commandPending || !connected) return false;
    setCommandPending(true);
    try {
      setError(null);
      const saved = await fn();
      if (saved?.id) {
        const outcome = await dataStore.awaitWrite(collection, saved.id);
        if (!outcome.ok) throw new Error(outcome.message || 'لم يؤكد الخادم الأمر');
      }
      return true;
    } catch (err: any) {
      setError(err?.message || 'تعذر تنفيذ الأمر');
      return false;
    } finally { setCommandPending(false); }
  };

  const goTo = (index: number) => {
    if (!episode || !live || !canControl || !connected || commandPending || index < 0 || index >= rundown.length) return;
    const row = dataStore.confirmedRow('onAir', state.id);
    const scope = dataStore.foregroundScope(currentUser.id);
    if (!scope || !row || row.d.currentSegmentId !== state.currentSegmentId || row.d.operatorId !== state.operatorId ||
        row.d.startedAt !== state.startedAt) return setError('تغيّرت حالة الهواء. حدّث الشاشة أولًا.');
    warnOnTake(index);
    void run(() => dataStore.sendAirDecision(currentUser.id, scope, row, {
      action: 'move', showId: episode.id, segmentId: rundown[index].id,
    })).then(ok => { if (!ok) void dataStore.pull(); });
  };

  const mayTakeOver = live && authorized && currentUser.role === 'SUPER_ADMIN' && !canControl;
  const handover = async (controlAction: Exclude<AirControlAction, 'recover'>) => {
    if (!live || !authorized || !connected || commandPending) return;
    const row = dataStore.confirmedRow('onAir', state.id);
    const scope = dataStore.foregroundScope(currentUser.id);
    if (!scope || !row || row.d.operatorId !== state.operatorId || row.d.controlRequest?.at !== state.controlRequest?.at ||
        row.d.currentSegmentId !== state.currentSegmentId || row.d.startedAt !== state.startedAt)
      return setError('انتظر تأكيد حالة الهواء ثم أعد المحاولة.');
    let reason: string | undefined;
    if (controlAction === 'takeover') {
      if (!mayTakeOver) return;
      const answer = await promptDialog({
        title: 'استلام التحكم مباشرة',
        message: `سينتقل التحكم في «${state.episodeTitle}» من ${state.operatorName || 'المشغّل الحالي'} إليك فور التأكيد، وتبقى الفقرة وتوقيتها كما هما.` +
          (state.controlRequest ? ` سيُغلق طلب ${state.controlRequest.name}.` : '') + ' سيُحفظ السبب في سجل التدقيق.',
        label: 'سبب الاستلام (10 إلى 300 حرف)', required: true, multiline: true, confirmLabel: 'تأكيد الاستلام الفوري',
      });
      if (answer === null) return;
      const invalid = recoveryReasonError(answer);
      if (invalid) return setError(invalid);
      reason = answer.trim();
    }
    if (controlAction === 'accept' && !await confirmDialog({
      title: 'تسليم التحكم في البث',
      message: 'سينتقل التحكم إلى ' + state.controlRequest?.name + ' مع بقاء الفقرة الحالية ووقتها.',
      confirmLabel: 'تأكيد التسليم', focusCancel: true,
    })) return;
    const done = await run(() => dataStore.sendAirDecision(currentUser.id, scope, row, { action: controlAction, recoveryReason: reason }));
    if (!done) void dataStore.pull();
    if (done && controlAction === 'takeover') {
      setShortcutsLocked(true);
      notify({ type: 'success', message: 'أنت المتحكم الآن. بقيت الفقرة كما هي وقُفلت اختصارات التنقل احترازيًا.' });
    }
  };
  const finish = async () => {
    if (!live || !canControl || !connected || commandPending) return;
    const row = dataStore.confirmedRow('onAir', state.id);
    const scope = dataStore.foregroundScope(currentUser.id);
    if (!scope || !row || row.d.currentSegmentId !== state.currentSegmentId || row.d.startedAt !== state.startedAt ||
        row.d.operatorId !== state.operatorId) return setError('انتظر تأكيد حالة الهواء ثم أعد المحاولة.');
    if (!await confirmDialog({
      title: 'إنهاء البث؟', focusCancel: true, danger: true, confirmLabel: 'تأكيد',
      message: `سيُغلق سجل «${state.episodeTitle}» في مدار ويظهر الانتهاء في الاستديو والملقّن. ستُسجّل ${isBulletin ? 'النشرة' : 'الحلقة'} كمذاعة.${state.controlRequest ? ' سيُغلق طلب تسلّم التحكم المعلّق.' : ''}`,
    })) return;
    if (!await run(() => dataStore.sendAirDecision(currentUser.id, scope, row, { action: 'finish' }))) void dataStore.pull();
  };
  const controlStatus = live && <section aria-label="تسليم التحكم في البث" className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-slate-200 bg-white p-2 text-sm text-slate-800">
    <p>المتحكم الحالي · <strong>{state.operatorName || 'غير محدد'}</strong></p>
    <p>آخر انتقال · <time dateTime={state.segmentStartedAt} dir="ltr">{stationWall(Date.parse(state.segmentStartedAt), stationZone).clock}</time></p>
    {state.transferredAt && <p>آخر تسليم · <time dateTime={state.transferredAt} dir="ltr">{stationWall(Date.parse(state.transferredAt), stationZone).clock}</time></p>}
    {episode && episode.broadcastDate < today && <p className="rounded-md bg-amber-50 px-2 py-1 text-xs font-bold text-amber-900">
      موعد سابق · {arabicDate(episode.broadcastDate)} · ما زال سجل الهواء مفتوحًا في مدار
    </p>}
    {authorized && state.operatorId && <fieldset disabled={!connected || commandPending} className="flex flex-wrap items-center gap-2 disabled:opacity-60">
      {state.controlRequest ? <>
        <p role="status">طلب تسلّم التحكم · {state.controlRequest.name} · <time dateTime={state.controlRequest.at} dir="ltr">{stationWall(Date.parse(state.controlRequest.at), stationZone).clock}</time></p>
        {canControl ? <>
          <button type="button" className="min-h-11 px-2 font-bold text-blue-700" onClick={() => void handover('accept')}>تسليم التحكم</button>
          <button type="button" className="min-h-11 px-2 font-bold text-slate-700" onClick={() => void handover('decline')}>رفض الطلب</button>
        </> : state.controlRequest.userId === currentUser.id &&
          <button type="button" className="min-h-11 px-2 font-bold text-slate-700" onClick={() => void handover('cancel')}>سحب الطلب</button>}
        {!canControl && <p className="text-xs leading-5 text-slate-700">
          {!connected ? 'الاتصال منقطع. لن يُرسل الطلب تلقائيًا عند العودة.' :
            mayTakeOver ? 'بانتظار قرار المتحكم الحالي. يمكنك الاستلام مباشرة دون انتظار الرد.'
            : 'بانتظار قرار المتحكم الحالي. عند تعذّر التواصل معه راجع مدير النظام.'}
        </p>}
      </> : !canControl && <button type="button" className="min-h-11 px-2 font-bold text-blue-700" onClick={() => void handover('request')}>طلب تسلّم التحكم</button>}
      {mayTakeOver && <button type="button" className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-amber-400 bg-amber-50 px-3 font-bold text-amber-900"
        onClick={() => void handover('takeover')}><Unlock className="size-4" aria-hidden="true" />استلام التحكم مباشرة</button>}
    </fieldset>}
    {!authorized && <p>للمتابعة فقط. يلزم إذن التحكم في الهواء لهذه المحطة.</p>}
  </section>;

  // Keyboard: Space/Left = next, Right = previous (RTL), while live.
  useEffect(() => {
    if (!canControl || !live || !connected || shortcutsLocked) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (e.defaultPrevented || e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || commandPending || document.querySelector('[role=dialog], [role=alertdialog]') || ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A', 'SUMMARY'].includes(tag) || (e.target as HTMLElement)?.isContentEditable) return;
      if (e.key === ' ' || e.key === 'ArrowLeft') {
        e.preventDefault();
        goTo((timing?.index ?? -1) + 1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goTo((timing?.index ?? 1) - 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const handleSelectShow = async (nextId: string) => {
    if (live && nextId !== episodeId) {
      const ok = await confirmDialog({
        title: 'تبديل العرض أثناء البث المباشر',
        message: 'يوجد بث مباشر جارٍ حالياً. هل تريد الانتقال لعرض شاشة أخرى؟ (لن يتوقف البث الحالي).',
        confirmLabel: 'تبديل العرض',
        cancelLabel: 'البقاء هنا',
      });
      if (!ok) return;
    }
    onSelectShow(nextId);
  };

  const start = async () => {
    if (!episode || !rundown.length || !connected || bulletinBlocked || !canControl || live || commandPending) return;
    const row = dataStore.confirmedRow('onAir', episode.id);
    const scope = dataStore.foregroundScope(currentUser.id);
    if (!scope || state?.status !== row?.d.status) return setError('انتظر تأكيد حالة الهواء ثم أعد المحاولة.');
    const warning = readiness && !readiness.ready ? ` الحلقة غير مكتملة الجاهزية (النواقص: ${countLabel(readiness.blockers.length, EP_NOUNS.item)}).` : '';
    if (!await confirmDialog({
      title: pastShow ? 'حلقة أو نشرة من موعد سابق' : 'بدء البث في مدار؟',
      message: `«${episode.title}» · ${arabicDate(episode.broadcastDate)} ${episode.startTime || ''}. ستبدأ الفقرة «${rundown[0].title}» وتظهر في الاستديو والملقّن ويُسجّل اسمك كمشغّل.${warning}`,
      confirmLabel: pastShow ? 'بث المحتوى السابق' : 'تأكيد بدء البث', cancelLabel: 'إلغاء', danger: true, focusCancel: true,
    })) return;
    warnOnTake(0);
    if (!await run(() => dataStore.sendAirDecision(currentUser.id, scope, row, {
      action: 'start', showId: episode.id, segmentId: rundown[0].id,
    }))) {
      void dataStore.pull();
    }
  };

  const sendCue = async (message: string, level: Cue['level']) => {
    if (await run(() => apiService.sendCue(message, level, cueTargets, episode?.id), 'cues')) setCueText('');
  };

  const sendInstruction = (message: string, level: Cue['level']) => run(() => apiService.sendPresenterInstruction(
    episodeId, message, level, selectedRecipient || undefined,
  ), 'cues');

  const remainingCls = !timing ? '' : timing.remaining < 0 ? 'text-red-400' : timing.remaining <= 30 ? 'text-amber-300' : 'text-emerald-300';
  const selectedTitle = episode ? `${episode.programName} — ${episode.title}` : '';
  const nextSegment = timing?.next ?? (!live && state?.status !== 'ENDED' ? rundown[0] : undefined);
  const canOpenSelectedRundown = Boolean(episode && (isBulletin ? canOpenBulletin : canOpenEpisode));
  const liveStory = live ? bulletinStories.find(story => story.id === state?.currentSegmentId) : undefined;
  const mediaIssue = live ? issues.find(issue => ['VIDEO', 'MEDIA_REVIEW', 'MEDIA_RIGHTS'].includes(issue.code) &&
    (issue.storyId === liveStory?.id || issue.storyId === nextSegment?.id)) : undefined;
  const reportPlaybackFailure = async () => {
    if (!episode || !liveStory) return;
    if (await run(() => sendBulletinPlaybackFailure(episode.id, liveStory.slug), 'cues')) {
      notify({ type: 'success', message: 'أُرسل تنبيه تعذّر التشغيل إلى فريق البث' });
    }
  };

  if (isClassic) {
    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-end gap-2 min-w-0">
          <div className="min-w-0 w-full sm:w-80 max-w-full space-y-1">
            <label htmlFor="onair-show" className="block text-xs font-semibold text-slate-700">الحلقة أو النشرة</label>
            <select id="onair-show" value={episodeId} onChange={(e) => void handleSelectShow(e.target.value)} title={selectedTitle || undefined} className="min-h-11 px-3 border border-slate-300 rounded-xl text-xs font-semibold bg-white w-full min-w-0 truncate">
              <option value="">{candidates.length ? 'اختر الحلقة أو النشرة' : 'لا توجد حلقات قادمة'}</option>
              {episode && !candidates.some(candidate => candidate.id === episode.id) && <option value={episode.id}>{selectedTitle}</option>}
              {candidates.map((e) => (
                <option key={e.id} value={e.id}>
                  {liveIds.includes(e.id) ? '● على الهواء — ' : ''}
                  {e.programName} — {e.title} ({arabicDate(e.broadcastDate)} {e.startTime})
                </option>
              ))}
            </select>
          </div>
            {episode && (
              <button type="button" onClick={() => onOpenStudioScreen(episode.id)} className="min-h-11 inline-flex items-center gap-1.5 px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700">
                <MonitorPlay className="w-4 h-4" aria-hidden />
                شاشة الاستديو
              </button>
            )}
            {episode && canOpenSelectedRundown && (
              <button
                type="button"
                onClick={() => navigateTo.emit(isBulletin ? `/bulletins/${encodeURIComponent(episode.id)}` : `/episodes/${encodeURIComponent(episode.id)}`)}
                className="min-h-11 inline-flex items-center gap-1.5 px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700"
              >
                <ExternalLink className="w-4 h-4" aria-hidden />
                فتح الرانداون
              </button>
            )}
          <AirBroadcastCapture key={currentUser.id} stationId={currentUser.stationId} />
        </div>

        <AirSourceStatus connected={connected} control={canControl} />
        {controlStatus}
        {episode && canControl && <PrompterCorrectionCue showId={episode.id} user={currentUser} />}
        {episode && canControl && <BulletinCorrectionNotices showId={episode.id} operatorId={currentUser.id} />}
        {bulletinPreflight}
        {!live && readiness && !readiness.ready && episode && <section aria-label="جاهزية الحلقة" className="border-y border-slate-200 py-2 space-y-1">
          <h2 className="text-sm font-bold text-slate-900">جاهزية الحلقة</h2>
          {readiness.blockers[0] ? <p className="text-sm text-amber-800 break-words">{readiness.blockers[0].segmentTitle} · {readiness.blockers[0].detail} · {departmentName(readiness.blockers[0].departmentId)}</p> : <p className="text-sm text-amber-800">أضف فقرة إلى الرانداون.</p>}
          {canOpenEpisode && <button type="button" className="min-h-11 text-sm font-semibold text-blue-700 hover:underline" onClick={() => navigateTo.emit(`/episodes/${encodeURIComponent(episode.id)}`)}>مراجعة قائمة تحضير الحلقة</button>}
        </section>}

        {commandPending && <p role="status" className="text-sm font-bold">جارٍ تأكيد الأمر من الخادم...</p>}
        {error && <p role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold">{error}</p>}
        {pastShow && <p role="alert" className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-sm">تم اختيار محتوى من موعد سابق: {arabicDate(episode!.broadcastDate)}. راجع الحلقة أو النشرة قبل بدء البث.</p>}

        {!episode ? (
          <p className="text-center text-xs text-slate-500 py-10 bg-white border border-dashed border-slate-300 rounded-2xl">اختر حلقة لمتابعتها على الهواء.</p>
        ) : (
          <>
            {/* Live panel */}
            <section className="theme-fixed bg-slate-950 text-white rounded-2xl p-5 space-y-4 border border-slate-800" aria-live="polite">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <span className={`shrink-0 whitespace-nowrap px-2.5 py-1 rounded-lg text-xs font-bold ${live ? 'bg-red-600' : state?.status === 'ENDED' ? 'bg-slate-700' : 'bg-slate-800'}`}>
                    {live ? 'على الهواء' : state?.status === 'ENDED' ? 'انتهى البث' : 'لم يبدأ'}
                  </span>
                  <span className="text-sm font-bold min-w-0 break-words">
                    {episode.programName} — {episode.title}
                  </span>
                </div>
                <div aria-live="off" className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm font-bold text-slate-200 tabular-nums">
                  <span title={stationZone ? `بتوقيت المحطة (${displayZoneName(stationZone)})` : 'بتوقيت هذا الجهاز'}>
                    الساعة <span dir="ltr" className="inline-block min-w-[8ch] font-mono text-white text-base">{wall.clock}</span>
                  </span>
                  {gap}
                  {timing ? (
                    <>
                      <span>على الهواء <span dir="ltr" className="inline-block min-w-[8ch] font-mono text-white text-base">{formatClock(timing.onAirSeconds)}</span></span>
                      {showLength > 0 && (
                        <span>المتبقي للبرنامج <span dir="ltr" className="inline-block min-w-[8ch] font-mono text-white text-base">{formatClock(Math.max(0, showLength - timing.onAirSeconds))}</span></span>
                      )}
                    </>
                  ) : (
                    untilStart !== null && untilStart > 0 && untilStart < 24 * 3600 && (
                      <span>حتى الهواء <span dir="ltr" className="inline-block min-w-[8ch] font-mono text-white text-base">{formatClock(untilStart)}</span></span>
                    )
                  )}
                </div>
              </div>
              {timing && live && (
                <div className="flex flex-wrap items-center gap-3">
                  <DriftIndicator drift={timing.drift} />
                  <span className="text-xs text-slate-300">مقارنةً بخطة الرانداون</span>
                </div>
              )}

              {timing?.current ? (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                  <div className="lg:col-span-2 space-y-1">
                    <span className="text-xs font-bold text-slate-300">الفقرة الحالية ({timing.index + 1} من {rundown.length})</span>
                    <h2 dir="auto" className="text-2xl sm:text-3xl font-bold leading-tight wrap-anywhere">{timing.current.title}</h2>
                    {live && state?.segmentStartedAt && <p className="text-xs text-slate-300">بداية الفقرة بتوقيت المحطة <time dateTime={state.segmentStartedAt} dir="auto">
                      {new Date(state.segmentStartedAt).toLocaleTimeString(appLocale(), { timeZone: stationZone, timeStyle: 'medium' })}
                    </time></p>}
                    <p className="text-sm text-slate-300">
                      {timing.current.presenterName || ''}
                      {segmentGuests(timing.current).length ? ` · ${segmentGuests(timing.current).map((g) => g.guestName).join('، ')}` : ''}
                    </p>
                    {estimatedRead !== null && readingPace && <p className="text-xs text-slate-300" title={bulletin?.readingWpm ? 'سرعة القراءة المحددة لهذه النشرة' : `${readingPace.samples} قراءات في ${readingPace.sessions} عمليات بث`}>
                      زمن الإلقاء المقدّر {formatClock(estimatedRead)} · {readingPace.wpm} كلمة/دقيقة
                    </p>}
                  </div>
                  <div className="text-center">
                    <span className="text-xs font-bold text-slate-300 block">المتبقي للفقرة</span>
                    <span className={`inline-block min-w-[9ch] font-mono text-3xl sm:text-5xl font-bold tabular-nums ${remainingCls}`} dir="ltr">
                      {formatClock(timing.remaining)}
                    </span>
                  </div>
                </div>
              ) : (
                <p className="text-sm text-slate-300">{state?.status === 'ENDED' ? 'انتهى البث.' : bulletinBlocked ? 'بانتظار معالجة موانع النشرة.' : rundown.length ? 'بانتظار بدء البث من الفقرة الأولى.' : 'أضف فقرة إلى الرانداون قبل بدء البث.'}</p>
              )}

              <div className="flex flex-wrap items-end justify-between gap-2">
                <AirDisplayControls mode={displayMode} onChange={setDisplayOverride} />
              </div>
              {displayMode === 'TEXT' && state?.status !== 'ENDED' && <AirScriptPanel segmentId={timing?.current?.id || rundown[0]?.id} script={timing?.current ? timing.current.scriptText : rundown[0]?.scriptText} live={live} />}
              {liveStory && (liveStory.killed || liveStory.floated) && <p role="status" className="text-sm font-semibold text-amber-200">تغيّر ترتيب البث. يبقى النص الحالي حتى الانتقال.</p>}
              {mediaIssue && <p role="status" className="text-sm font-semibold text-amber-200">{mediaIssue.storyId === liveStory?.id ? 'المادة الحالية' : 'المادة التالية'} · {mediaIssue.message}</p>}
              {nextSegment && (
                <p className="text-xs text-slate-300 border-t border-slate-800 pt-3">
                  {live ? 'التالي' : 'الفقرة الأولى'} · <strong className="text-white">{nextSegment.title}</strong> ({formatClock(nextSegment.durationSeconds || 0)})
                </p>
              )}

              {canControl && (
                <fieldset disabled={!connected || commandPending} className="flex flex-wrap gap-2 pt-1 min-w-0 disabled:opacity-60">
                  {!live ? (
                    <button type="button" onClick={start} disabled={!rundown.length || bulletinBlocked} className="min-h-11 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white font-bold text-sm disabled:opacity-40">
                      <Play className="w-4 h-4" />
                      {state?.status === 'ENDED' ? 'إعادة بدء البث' : 'بدء البث'}
                    </button>
                  ) : (
                    <>
                      <button type="button" onClick={() => goTo((timing?.index ?? -1) + 1)} disabled={!timing?.next} className="min-h-11 inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-bold text-sm disabled:opacity-40">
                        الفقرة التالية
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                      <button type="button" onClick={() => goTo((timing?.index ?? 1) - 1)} disabled={(timing?.index ?? 0) <= 0} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-sm disabled:opacity-40">
                        <ChevronRight className="w-4 h-4" />
                        السابقة
                      </button>
                      {liveStory && storyTypeOf(liveStory.type).clip && <button type="button" onClick={() => void reportPlaybackFailure()}
                        className="min-h-11 rounded-xl border border-amber-300 px-3 text-sm font-semibold text-amber-100 hover:bg-slate-800">تعذّر تشغيل المادة</button>}
                      <button
                        type="button"
                        onClick={finish}
                        className="ms-auto min-h-11 inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-red-200/70 hover:bg-slate-800 text-red-200 font-bold text-sm"
                      >
                        <Square className="w-4 h-4" />
                        إنهاء البث
                      </button>
                    </>
                  )}
                  {live && (
                    <button
                      type="button"
                      onClick={() => setShortcutsLocked((v) => !v)}
                      aria-pressed={shortcutsLocked}
                      className={`min-h-11 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-bold ${shortcutsLocked ? 'border-amber-400 bg-amber-500/20 text-amber-200' : 'border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800'}`}
                    >
                      {shortcutsLocked ? <Lock className="w-3.5 h-3.5" aria-hidden="true" /> : <Unlock className="w-3.5 h-3.5" aria-hidden="true" />}
                      {shortcutsLocked ? 'الاختصارات مقفلة' : 'قفل الاختصارات'}
                    </button>
                  )}
                  {live && !shortcutsLocked && <span className="text-xs text-slate-300 self-center">المسافة أو ← للتالي، → للسابق</span>}
                </fieldset>
              )}
            </section>

            <OfflineAirPreparation key={JSON.stringify([currentUser.id, episodeId])} showId={episodeId} userId={currentUser.id} snapshot={offlineSnapshot} dbId={synchronized?.dbId}/>
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {/* Rundown with live states */}
              <section className="lg:col-span-2 bg-white border border-slate-200 rounded-2xl overflow-hidden" aria-label="الرانداون">
                {rundown.length > 0 && <div className="flex flex-wrap items-end justify-between gap-2 border-b border-slate-200 p-3">
                  <label className="grid min-w-[11rem] flex-1 gap-1 text-xs font-semibold text-slate-700">بحث فقرات الرانداون
                    <span className="flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-3">
                      <Search size={16} aria-hidden="true" />
                      <input type="search" className="w-full min-w-0 focus-visible:outline-blue-700" value={rundownQuery}
                        onChange={event => setRundownQuery(event.target.value)} />
                    </span>
                  </label>
                  {rundownQuery.trim() && <p className="text-xs text-slate-700">يُعرض {rundownRows.length} من {rundown.length} فقرات</p>}
                </div>}
                <ol>
                  {rundownRows.map(({ segment: seg, position: i }) => {
                    const logged = state?.log?.filter((l) => l.segmentId === seg.id).pop();
                    const bulletinRow = bulletinForecast?.get(seg.id);
                    const programmeRow = programmeForecast?.get(seg.id);
                    const forecast = bulletinRow || programmeRow;
                    const estimate = bulletinRow?.duration ?? programmeRow?.estimatedRead;
                    const actual = logged ? Math.round(((logged.endedAt ? new Date(logged.endedAt).getTime() : Date.now()) - new Date(logged.startedAt).getTime()) / 1000) : null;
                    const isCurrent = live && timing?.index === i;
                    const done = !!logged?.endedAt && !isCurrent;
                    return (
                      <li
                        key={seg.id}
                        className={`flex items-center gap-3 px-4 py-2.5 border-b border-slate-100 text-xs ${isCurrent ? 'bg-red-50' : done ? 'opacity-60' : ''}`}
                      >
                        <span className={`w-6 h-6 rounded-full flex items-center justify-center font-bold ${isCurrent ? 'bg-red-600 text-white' : 'bg-slate-100 text-slate-600'}`}>{i + 1}</span>
                        <span className="flex-1 min-w-0">
                          <strong className="block truncate text-slate-800">{seg.title}</strong>
                          <RundownSignals signals={signals.get(seg.id)} />
                          <span className="text-slate-500">{seg.presenterName || ''}</span>
                          {forecast && <span className="block text-slate-600">أقصى بدء للحاق بنهاية البث <bdi>{clockOf(forecast.back)}</bdi></span>}
                          {estimate != null && estimate !== seg.durationSeconds && <span className="block text-slate-600">المدة المقدّرة <bdi>{formatClock(estimate)}</bdi></span>}
                        </span>
                        <span className="font-mono text-slate-500" dir="ltr">
                          {formatClock(seg.durationSeconds || 0)}
                          {actual !== null && <span className={actual > (seg.durationSeconds || 0) ? ' text-red-600' : ' text-emerald-700'}> / {formatClock(actual)}</span>}
                        </span>
                        {canControl && live && !isCurrent && (
                          <button type="button" onClick={async () => (await confirmDialog(`الانتقال إلى «${seg.title}»؟`)) && goTo(i)} className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg border border-slate-200 px-2 text-2xs font-bold hover:bg-slate-50"
                            title={'انتقال إلى ' + seg.title}>
                            <ArrowUpRight size={16} aria-hidden="true" /> انتقال
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ol>
                {rundown.length > 0 && rundownRows.length === 0 &&
                  <p className="p-4 text-sm text-slate-600" role="status">لا توجد فقرات مطابقة للبحث.</p>}
                {rundown.length === 0 && (
                  <div className="p-8 text-center space-y-1">
                    <p className="text-sm font-bold text-slate-700">لا فقرات في هذا الرانداون بعد</p>
                    <p className="text-xs text-slate-500">أضف الفقرات من مساحة عمل الحلقة أو من رانداون النشرة، ثم عد هنا لبدء البث.</p>
                  </div>
                )}
              </section>

              {/* Alerts to departments */}
              <section className="min-w-0 bg-white border border-slate-200 rounded-2xl p-4 space-y-3" aria-label="تنبيهات الهواء">
                <h2 className="text-sm font-bold text-slate-800 flex items-center gap-2">
                  <Megaphone className="w-4 h-4 text-amber-700" />
                  تنبيهات الهواء
                </h2>
                {canControl || RbacService.hasPermission(currentUser, 'tasks.intercom_broadcast') ? (
                  <>
                    <fieldset disabled={!connected || commandPending} className="min-w-0 space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 disabled:opacity-60">
                      <legend className="px-1 text-xs font-bold text-amber-900">توجيه المذيع</legend>
                      <UserNameSelect aria-label="المذيع المستهدف" value={selectedRecipient} onChange={e => setInstructionRecipient({ showId: episodeId, userId: e.target.value })} className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs">
                        <option value="">المذيعون والاستوديو</option>
                        {presenters.map(user => <option key={user.id} value={user.id}>{user.fullName} والاستوديو</option>)}
                      </UserNameSelect>
                      <div className="flex flex-wrap gap-1.5">
                        {PRESENTER_INSTRUCTIONS.map(preset => <button key={preset.message} type="button" onClick={() => void sendInstruction(preset.message, preset.level)} className="min-h-11 rounded-lg border border-amber-300 bg-white px-2 text-xs font-bold text-slate-800">{preset.message}</button>)}
                      </div>
                      <form onSubmit={async e => {
                        e.preventDefault();
                        if (instructionText.trim() && await sendInstruction(instructionText, 'info')) setInstructionText('');
                      }} className="flex gap-2">
                        <input value={instructionText} onChange={e => setInstructionText(e.target.value)} maxLength={120} aria-label="نص توجيه المذيع" placeholder="توجيه قصير…" className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 text-xs" />
                        <button type="submit" disabled={!instructionText.trim()} className="min-h-11 shrink-0 rounded-lg bg-blue-600 hover:bg-blue-700 px-3 text-xs font-bold text-white disabled:opacity-50">إرسال</button>
                      </form>
                    </fieldset>
                    {!connected && <p role="status" className="text-xs text-slate-600">يتطلب إرسال التوجيهات اتصالاً بالخادم.</p>}
                    <div className="flex flex-wrap gap-1" role="group" aria-label="الأقسام المستهدفة">
                      <button type="button" onClick={() => setCueTargets([])} aria-pressed={cueTargets.length === 0} className={`min-h-11 px-2 py-1 rounded-lg text-2xs font-bold border ${cueTargets.length === 0 ? 'bg-blue-600 text-white border-blue-600' : 'bg-white border-slate-200 text-slate-600'}`}>
                        الجميع
                      </button>
                      {departments.map((d) => (
                        <button
                          key={d.id}
                          type="button"
                          aria-pressed={cueTargets.includes(d.id)}
                          onClick={() => setCueTargets((t) => (t.includes(d.id) ? t.filter((x) => x !== d.id) : [...t, d.id]))}
                          className={`min-h-11 px-2 py-1 rounded-lg text-2xs font-bold border ${cueTargets.includes(d.id) ? 'bg-blue-600 text-white border-blue-600' : 'bg-white border-slate-200 text-slate-600'}`}
                        >
                          {labelDepartment(d)}
                        </button>
                      ))}
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {CUE_PRESETS.map((p) => (
                        <button key={p.message} type="button" onClick={() => sendCue(p.message, p.level)} disabled={!connected || commandPending} className={`min-h-11 px-2 py-2 rounded-lg text-2xs font-bold border text-start disabled:opacity-60 ${p.level === 'urgent' ? 'border-red-200 bg-red-50 text-red-700' : p.level === 'standby' ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-slate-200 bg-slate-50 text-slate-700'}`}>
                          {p.message}
                        </button>
                      ))}
                    </div>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (cueText.trim()) sendCue(cueText, cueLevel);
                      }}
                      className="space-y-2"
                    >
                      <div className="flex flex-wrap gap-1" role="group" aria-label="مستوى التنبيه">
                        {([
                          ['info', 'عادي'],
                          ['standby', 'استعداد'],
                          ['urgent', 'عاجل'],
                        ] as const).map(([lvl, lbl]) => (
                          <button
                            key={lvl}
                            type="button"
                            aria-pressed={cueLevel === lvl}
                            onClick={() => setCueLevel(lvl)}
                            className={`min-h-9 px-2.5 py-1 rounded-lg text-2xs font-bold border ${cueLevel === lvl ? (lvl === 'urgent' ? 'bg-red-600 text-white border-red-600' : lvl === 'standby' ? 'bg-amber-500 text-black border-amber-500' : 'bg-blue-600 text-white border-blue-600') : 'bg-white border-slate-200 text-slate-600'}`}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                      <div className="flex gap-2">
                        <input value={cueText} onChange={(e) => setCueText(e.target.value)} maxLength={300} placeholder="تنبيه مخصص..." aria-label="نص التنبيه" className="min-h-11 min-w-0 flex-1 px-3 py-2 border border-slate-300 rounded-lg text-xs" />
                        <button type="submit" disabled={!cueText.trim() || !connected || commandPending} className={`min-h-11 shrink-0 px-3 py-2 rounded-lg text-xs font-bold disabled:opacity-50 ${cueLevel === 'urgent' ? 'bg-red-600 text-white hover:bg-red-700' : cueLevel === 'standby' ? 'bg-amber-500 text-black hover:bg-amber-400' : 'bg-blue-600 text-white hover:bg-blue-700'}`}>إرسال</button>
                      </div>
                    </form>
                    <div className="space-y-1.5">
                      {myCues.map((c) => (
                        <div key={c.id} className="text-2xs p-2 rounded-lg bg-slate-50 border border-slate-100">
                          <strong className="text-slate-800">{c.message}</strong>
                          <span className="text-slate-500"> → {[apiService.getUserById(c.targetUserId || '')?.fullName, ...c.targetDepartmentIds.map((id) => departmentName(id, departments))].filter(Boolean).join('، ') || 'الجميع'}</span>
                          <span className="block text-emerald-700">{c.acks.length ? `استلم: ${c.acks.map((a) => a.userName).join('، ')}` : 'لم يستلمه أحد بعد'}</span>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <p className="text-xs text-slate-500">تصلك تنبيهات المخرج والكنترول هنا وعلى أي شاشة تفتحها.</p>
                )}
              </section>
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs space-y-3">
        <div className="flex flex-wrap items-end gap-2.5 min-w-0">
          <div className="min-w-0 flex-[1_1_20rem] max-w-xl space-y-1">
            <label htmlFor="onair-show" className="block text-xs font-semibold text-slate-700">الحلقة أو النشرة</label>
            <select id="onair-show" value={episodeId} onChange={(e) => void handleSelectShow(e.target.value)} title={selectedTitle || undefined} className="min-h-11 px-3 border border-slate-300 rounded-xl text-xs font-semibold bg-white w-full min-w-0 truncate">
              <option value="">{candidates.length ? 'اختر الحلقة أو النشرة' : 'لا توجد حلقات قادمة'}</option>
              {episode && !candidates.some(candidate => candidate.id === episode.id) && <option value={episode.id}>{selectedTitle}</option>}
              {candidates.map((e) => (
                <option key={e.id} value={e.id}>
                  {liveIds.includes(e.id) ? '● على الهواء — ' : ''}
                  {e.programName} — {e.title} ({arabicDate(e.broadcastDate)} {e.startTime})
                </option>
              ))}
            </select>
          </div>
          {episode && (
            <button type="button" onClick={() => onOpenStudioScreen(episode.id)} className="min-h-11 inline-flex items-center gap-1.5 px-3.5 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-xs font-bold text-slate-700 transition-colors">
              <MonitorPlay className="w-4 h-4" aria-hidden />
              شاشة الاستديو
            </button>
          )}
          {episode && canOpenSelectedRundown && (
            <button
              type="button"
              onClick={() => navigateTo.emit(isBulletin ? `/bulletins/${encodeURIComponent(episode.id)}` : `/episodes/${encodeURIComponent(episode.id)}`)}
              className="min-h-11 inline-flex items-center gap-1.5 px-3.5 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-xs font-bold text-slate-700 transition-colors"
            >
              <ExternalLink className="w-4 h-4" aria-hidden />
              فتح الرانداون
            </button>
          )}
          <AirBroadcastCapture key={currentUser.id} stationId={currentUser.stationId} />
        </div>
        <div className="border-t border-slate-100 pt-3">
          <AirSourceStatus connected={connected} control={canControl} tone="light" />
          {controlStatus}
        </div>
      </div>

      {episode && canControl && <PrompterCorrectionCue showId={episode.id} user={currentUser} />}
      {episode && canControl && <BulletinCorrectionNotices showId={episode.id} operatorId={currentUser.id} />}
      {bulletinPreflight}
      {!live && readiness && !readiness.ready && episode && (
        <section aria-label="جاهزية الحلقة" className="rounded-2xl border border-amber-200 bg-amber-50/80 px-4 py-3 shadow-2xs flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0 basis-full sm:flex-1">
            <span className="h-9 w-9 shrink-0 rounded-xl border border-amber-200 bg-white grid place-items-center text-amber-700">
              <AlertTriangle className="w-4 h-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 space-y-0.5">
              <h2 className="text-sm font-bold text-slate-900">جاهزية الحلقة</h2>
              {readiness.blockers[0] ? (
                <p className="text-xs sm:text-sm text-amber-800 break-words">{readiness.blockers[0].segmentTitle} · {readiness.blockers[0].detail} · {departmentName(readiness.blockers[0].departmentId)}</p>
              ) : (
                <p className="text-xs sm:text-sm text-amber-800">أضف فقرة إلى الرانداون.</p>
              )}
            </div>
          </div>
          {canOpenEpisode && (
            <button
              type="button"
              className="min-h-11 rounded-xl border border-amber-300 bg-white px-4 py-2 text-xs font-bold text-amber-900 hover:bg-amber-100/60 transition-colors shrink-0"
              onClick={() => navigateTo.emit(`/episodes/${encodeURIComponent(episode.id)}`)}
            >
              مراجعة قائمة تحضير الحلقة
            </button>
          )}
        </section>
      )}

      {commandPending && <p role="status" className="text-sm font-bold text-slate-700">جارٍ تأكيد الأمر من الخادم...</p>}
      {error && <p role="alert" className="p-3 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold">{error}</p>}
      {pastShow && <p role="alert" className="p-3 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-sm">تم اختيار محتوى من موعد سابق: {arabicDate(episode!.broadcastDate)}. راجع الحلقة أو النشرة قبل بدء البث.</p>}

      {!episode ? (
        <div className="bg-white border border-dashed border-slate-300/90 rounded-2xl p-10 text-center shadow-2xs text-xs text-slate-500">
          اختر حلقة لمتابعتها على الهواء.
        </div>
      ) : (
        <>
          {/* Live panel */}
          <section className="theme-fixed bg-air-deep text-white rounded-2xl p-5 sm:p-6 space-y-5 border border-slate-800/90 shadow-md" aria-live="polite">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className={`shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-bold ${live ? 'bg-red-600 text-white' : state?.status === 'ENDED' ? 'bg-slate-700 text-slate-100' : 'bg-air-card border border-slate-700 text-slate-200'}`}>
                  {live ? <Radio className="w-3.5 h-3.5 animate-pulse" aria-hidden="true" /> : <span className="h-1.5 w-1.5 rounded-full bg-slate-400" aria-hidden="true" />}
                  {live ? 'على الهواء' : state?.status === 'ENDED' ? 'انتهى البث' : 'لم يبدأ'}
                </span>
                <span className="text-sm sm:text-base font-bold min-w-0 break-words text-white">
                  {episode.programName} — {episode.title}
                </span>
              </div>
              <div aria-live="off" className="flex flex-wrap items-center gap-2 text-xs sm:text-sm font-bold text-slate-200 tabular-nums">
                <span title={stationZone ? `بتوقيت المحطة (${displayZoneName(stationZone)})` : 'بتوقيت هذا الجهاز'} className="rounded-xl border border-slate-700/80 bg-air-raised px-3 py-1.5 inline-flex items-center gap-2">
                  <span className="text-slate-300 font-medium">الساعة</span>
                  <span dir="ltr" className="font-mono text-white text-sm sm:text-base">{wall.clock}</span>
                </span>
                {gap}
                {timing ? (
                  <>
                    <span className="rounded-xl border border-slate-700/80 bg-air-raised px-3 py-1.5 inline-flex items-center gap-2">
                      <span className="text-slate-300 font-medium">على الهواء</span>
                      <span dir="ltr" className="min-w-[8ch] text-center font-mono text-white text-sm sm:text-base">{formatClock(timing.onAirSeconds)}</span>
                    </span>
                    {showLength > 0 && (
                      <span className="rounded-xl border border-slate-700/80 bg-air-raised px-3 py-1.5 inline-flex items-center gap-2">
                        <span className="text-slate-300 font-medium">المتبقي للبرنامج</span>
                        <span dir="ltr" className="min-w-[8ch] text-center font-mono text-white text-sm sm:text-base">{formatClock(Math.max(0, showLength - timing.onAirSeconds))}</span>
                      </span>
                    )}
                  </>
                ) : (
                  untilStart !== null && untilStart > 0 && untilStart < 24 * 3600 && (
                    <span className="rounded-xl border border-cyan-500/35 bg-air-accent px-3 py-1.5 inline-flex items-center gap-2 text-cyan-200">
                      <span className="font-medium">حتى الهواء</span>
                      <span dir="ltr" className="font-mono text-cyan-300 text-sm sm:text-base">{formatClock(untilStart)}</span>
                    </span>
                  )
                )}
              </div>
            </div>
            {timing && live && (
              <div className="flex flex-wrap items-center gap-3">
                <DriftIndicator drift={timing.drift} />
                <span className="text-xs text-slate-300">مقارنةً بخطة الرانداون</span>
              </div>
            )}

            {timing?.current ? (
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-center">
                <div className="lg:col-span-2 space-y-1.5 min-w-0">
                  <span className="text-xs font-bold text-slate-300">الفقرة الحالية ({timing.index + 1} من {rundown.length})</span>
                  <h2 dir="auto" className="text-2xl sm:text-3xl font-bold leading-tight wrap-anywhere text-white">{timing.current.title}</h2>
                  {live && state?.segmentStartedAt && <p className="text-xs text-slate-300">بداية الفقرة بتوقيت المحطة <time dateTime={state.segmentStartedAt} dir="auto">
                    {new Date(state.segmentStartedAt).toLocaleTimeString(appLocale(), { timeZone: stationZone, timeStyle: 'medium' })}
                  </time></p>}
                  <p className="text-sm text-slate-300">
                    {timing.current.presenterName || ''}
                    {segmentGuests(timing.current).length ? ` · ${segmentGuests(timing.current).map((g) => g.guestName).join('، ')}` : ''}
                  </p>
                  {estimatedRead !== null && readingPace && <p className="text-xs text-slate-300" title={bulletin?.readingWpm ? 'سرعة القراءة المحددة لهذه النشرة' : `${readingPace.samples} قراءات في ${readingPace.sessions} عمليات بث`}>
                    زمن الإلقاء المقدّر <span dir="ltr" className="font-mono">{formatClock(estimatedRead)}</span> · {readingPace.wpm} كلمة/دقيقة
                  </p>}
                </div>
                <div className="rounded-2xl border border-slate-700/80 bg-air-panel-2 px-5 py-4 text-center">
                  <span className="text-xs font-bold text-slate-300 block mb-1">المتبقي للفقرة</span>
                    <span className={`inline-block min-w-[9ch] font-mono text-3xl sm:text-5xl font-bold tabular-nums ${remainingCls}`} dir="ltr">
                    {formatClock(timing.remaining)}
                  </span>
                </div>
              </div>
            ) : (
              <p className="py-4 text-center text-sm text-slate-300">{state?.status === 'ENDED' ? 'انتهى البث.' : bulletinBlocked ? 'بانتظار معالجة موانع النشرة.' : rundown.length ? 'بانتظار بدء البث من الفقرة الأولى.' : 'أضف فقرة إلى الرانداون قبل بدء البث.'}</p>
            )}

            {displayMode === 'TEXT' && state?.status !== 'ENDED' && <AirScriptPanel segmentId={timing?.current?.id || rundown[0]?.id} script={timing?.current ? timing.current.scriptText : rundown[0]?.scriptText} live={live} />}
            {liveStory && (liveStory.killed || liveStory.floated) && <p role="status" className="text-sm font-semibold text-amber-200">تغيّر ترتيب البث. يبقى النص الحالي حتى الانتقال.</p>}
            {mediaIssue && <p role="status" className="text-sm font-semibold text-amber-200">{mediaIssue.storyId === liveStory?.id ? 'المادة الحالية' : 'المادة التالية'} · {mediaIssue.message}</p>}
            {nextSegment && (
              <p className="text-xs text-slate-300 border-t border-slate-800/80 pt-3">
                {live ? 'التالي' : 'الفقرة الأولى'} · <strong className="text-white">{nextSegment.title}</strong> (<span dir="ltr" className="font-mono">{formatClock(nextSegment.durationSeconds || 0)}</span>)
              </p>
            )}

            <div className="border-t border-slate-800/80 pt-4 flex flex-wrap items-center justify-between gap-3">
              <AirDisplayControls mode={displayMode} onChange={setDisplayOverride} />
              {canControl && (
                <fieldset disabled={!connected || commandPending} className="flex flex-wrap items-center gap-2 min-w-0 disabled:opacity-60">
                  {!live ? (
                    <button type="button" onClick={start} disabled={!rundown.length || bulletinBlocked} className="min-h-11 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white font-bold text-sm shadow-2xs disabled:opacity-40 transition-colors">
                      <Play className="w-4 h-4" />
                      {state?.status === 'ENDED' ? 'إعادة بدء البث' : 'بدء البث'}
                    </button>
                  ) : (
                    <>
                      <button type="button" onClick={() => goTo((timing?.index ?? -1) + 1)} disabled={!timing?.next} className="min-h-11 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-bold text-sm disabled:opacity-40">
                        الفقرة التالية
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                      <button type="button" onClick={() => goTo((timing?.index ?? 1) - 1)} disabled={(timing?.index ?? 0) <= 0} className="min-h-11 inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-sm disabled:opacity-40">
                        <ChevronRight className="w-4 h-4" />
                        السابقة
                      </button>
                      {liveStory && storyTypeOf(liveStory.type).clip && <button type="button" onClick={() => void reportPlaybackFailure()}
                        className="min-h-11 rounded-xl border border-amber-300 px-3 text-sm font-semibold text-amber-100 hover:bg-slate-800">تعذّر تشغيل المادة</button>}
                      <button
                        type="button"
                        onClick={finish}
                        className="ms-auto min-h-11 inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-red-400/60 bg-red-950/30 hover:bg-red-950/60 text-red-200 font-bold text-sm"
                      >
                        <Square className="w-4 h-4" />
                        إنهاء البث
                      </button>
                    </>
                  )}
                  {live && (
                    <button
                      type="button"
                      onClick={() => setShortcutsLocked((v) => !v)}
                      aria-pressed={shortcutsLocked}
                      className={`min-h-11 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-bold ${shortcutsLocked ? 'border-amber-400 bg-amber-500/20 text-amber-200' : 'border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800'}`}
                    >
                      {shortcutsLocked ? <Lock className="w-3.5 h-3.5" aria-hidden="true" /> : <Unlock className="w-3.5 h-3.5" aria-hidden="true" />}
                      {shortcutsLocked ? 'الاختصارات مقفلة' : 'قفل الاختصارات'}
                    </button>
                  )}
                  {live && !shortcutsLocked && <span className="text-xs text-slate-300 self-center">المسافة أو ← للتالي، → للسابق</span>}
                </fieldset>
              )}
            </div>
          </section>

          <OfflineAirPreparation key={JSON.stringify([currentUser.id, episodeId])} showId={episodeId} userId={currentUser.id} snapshot={offlineSnapshot} dbId={synchronized?.dbId}/>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
            {/* Rundown with live states */}
            <section className="lg:col-span-2 bg-white border border-slate-200/90 rounded-2xl shadow-2xs overflow-hidden" aria-label="الرانداون">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 bg-slate-50/60">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-bold text-slate-900">الرانداون</h2>
                  {rundown.length > 0 && (
                    <span className="rounded-lg border border-slate-200 bg-white px-2 py-0.5 text-2xs font-bold text-slate-600 tabular-nums">
                      {rundown.length}
                    </span>
                  )}
                </div>
                {rundown.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 flex-1 justify-end min-w-[12rem]">
                    <label className="grid min-w-[11rem] flex-1 sm:max-w-xs gap-1 text-xs font-semibold text-slate-700">
                      <span className="sr-only">بحث فقرات الرانداون</span>
                      <span className="flex min-h-11 items-center gap-2 rounded-xl border border-slate-300 bg-white px-3">
                        <Search size={16} aria-hidden="true" className="text-slate-400" />
                        <input
                          type="search"
                          placeholder="بحث فقرات الرانداون..."
                          className="w-full min-w-0 bg-transparent text-xs focus-visible:outline-blue-700"
                          value={rundownQuery}
                          onChange={event => setRundownQuery(event.target.value)}
                        />
                      </span>
                    </label>
                    {rundownQuery.trim() && <p className="text-xs text-slate-700">يُعرض {rundownRows.length} من {rundown.length} فقرات</p>}
                  </div>
                )}
              </div>
              <ol>
                {rundownRows.map(({ segment: seg, position: i }) => {
                  const logged = state?.log?.filter((l) => l.segmentId === seg.id).pop();
                  const bulletinRow = bulletinForecast?.get(seg.id);
                  const programmeRow = programmeForecast?.get(seg.id);
                  const forecast = bulletinRow || programmeRow;
                  const estimate = bulletinRow?.duration ?? programmeRow?.estimatedRead;
                  const actual = logged ? Math.round(((logged.endedAt ? new Date(logged.endedAt).getTime() : Date.now()) - new Date(logged.startedAt).getTime()) / 1000) : null;
                  const isCurrent = live && timing?.index === i;
                  const done = !!logged?.endedAt && !isCurrent;
                  return (
                    <li
                      key={seg.id}
                      className={`flex items-center gap-3 px-4 py-3 border-b border-slate-100 last:border-b-0 text-xs ${isCurrent ? 'bg-red-50/90 ring-1 ring-inset ring-red-300' : done ? 'opacity-60' : ''}`}
                    >
                      <span className={`w-6 h-6 shrink-0 rounded-full flex items-center justify-center font-bold tabular-nums ${isCurrent ? 'bg-red-600 text-white' : 'bg-slate-100 text-slate-700'}`}>{i + 1}</span>
                      <span className="flex-1 min-w-0">
                        <strong className="block truncate text-slate-900">{seg.title}</strong>
                        <RundownSignals signals={signals.get(seg.id)} />
                        <span className="text-slate-500">{seg.presenterName || ''}</span>
                        {forecast && <span className="block text-slate-600">أقصى بدء للحاق بنهاية البث <bdi>{clockOf(forecast.back)}</bdi></span>}
                        {estimate != null && estimate !== seg.durationSeconds && <span className="block text-slate-600">المدة المقدّرة <bdi>{formatClock(estimate)}</bdi></span>}
                      </span>
                      <span className="font-mono text-slate-600 tabular-nums" dir="ltr">
                        {formatClock(seg.durationSeconds || 0)}
                        {actual !== null && <span className={actual > (seg.durationSeconds || 0) ? ' text-red-600' : ' text-emerald-700'}> / {formatClock(actual)}</span>}
                      </span>
                      {canControl && live && !isCurrent && (
                        <button type="button" onClick={async () => (await confirmDialog(`الانتقال إلى «${seg.title}»؟`)) && goTo(i)} className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 text-2xs font-bold hover:bg-slate-50"
                          title={'انتقال إلى ' + seg.title}>
                          <ArrowUpRight size={16} aria-hidden="true" /> انتقال
                        </button>
                      )}
                    </li>
                  );
                })}
              </ol>
              {rundown.length > 0 && rundownRows.length === 0 &&
                <p className="p-4 text-sm text-slate-600" role="status">لا توجد فقرات مطابقة للبحث.</p>}
              {rundown.length === 0 && (
                <div className="p-10 text-center space-y-2.5">
                  <span className="h-11 w-11 rounded-2xl bg-slate-100 grid place-items-center text-slate-400 mx-auto">
                    <ListVideo className="w-5 h-5" aria-hidden="true" />
                  </span>
                  <p className="text-sm font-bold text-slate-800">لا فقرات في هذا الرانداون بعد</p>
                  <p className="text-xs text-slate-500">أضف الفقرات من مساحة عمل الحلقة أو من رانداون النشرة، ثم عد هنا لبدء البث.</p>
                </div>
              )}
            </section>

            {/* Alerts to departments */}
            <section className="min-w-0 bg-white border border-slate-200/90 rounded-2xl p-4 shadow-2xs space-y-3" aria-label="تنبيهات الهواء">
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <span className="h-8 w-8 rounded-xl border border-amber-200 bg-amber-50 grid place-items-center text-amber-700">
                  <Megaphone className="w-4 h-4" aria-hidden="true" />
                </span>
                <span>تنبيهات الهواء</span>
              </h2>
              {canControl || RbacService.hasPermission(currentUser, 'tasks.intercom_broadcast') ? (
                <>
                  <fieldset disabled={!connected || commandPending} className="min-w-0 space-y-2.5 rounded-xl border border-amber-200/80 bg-amber-50/60 p-3 disabled:opacity-60">
                    <legend className="px-1 text-xs font-bold text-amber-900">توجيه المذيع</legend>
                    <UserNameSelect aria-label="المذيع المستهدف" value={selectedRecipient} onChange={e => setInstructionRecipient({ showId: episodeId, userId: e.target.value })} className="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-xs">
                      <option value="">المذيعون والاستوديو</option>
                      {presenters.map(user => <option key={user.id} value={user.id}>{user.fullName} والاستوديو</option>)}
                    </UserNameSelect>
                    <div className="flex flex-wrap gap-1.5">
                      {PRESENTER_INSTRUCTIONS.map(preset => <button key={preset.message} type="button" onClick={() => void sendInstruction(preset.message, preset.level)} className="min-h-11 rounded-xl border border-amber-300 bg-white hover:bg-amber-50 px-2.5 text-xs font-bold text-slate-800 transition-colors">{preset.message}</button>)}
                    </div>
                    <form onSubmit={async e => {
                      e.preventDefault();
                      if (instructionText.trim() && await sendInstruction(instructionText, 'info')) setInstructionText('');
                    }} className="flex gap-2">
                      <input value={instructionText} onChange={e => setInstructionText(e.target.value)} maxLength={120} aria-label="نص توجيه المذيع" placeholder="توجيه قصير…" className="min-h-11 min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-2.5 text-xs" />
                      <button type="submit" disabled={!instructionText.trim()} className="min-h-11 shrink-0 rounded-xl bg-blue-600 hover:bg-blue-700 px-3.5 text-xs font-bold text-white disabled:opacity-50">إرسال</button>
                    </form>
                  </fieldset>
                  {!connected && <p role="status" className="text-xs text-slate-600">يتطلب إرسال التوجيهات اتصالاً بالخادم.</p>}
                  <div className="flex flex-wrap gap-1.5" role="group" aria-label="الأقسام المستهدفة">
                    <button type="button" onClick={() => setCueTargets([])} aria-pressed={cueTargets.length === 0} className={`min-h-11 px-2.5 py-1 rounded-xl text-2xs font-bold border transition-colors ${cueTargets.length === 0 ? 'bg-blue-600 text-white border-blue-600' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
                      الجميع
                    </button>
                    {departments.map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        aria-pressed={cueTargets.includes(d.id)}
                        onClick={() => setCueTargets((t) => (t.includes(d.id) ? t.filter((x) => x !== d.id) : [...t, d.id]))}
                        className={`min-h-11 px-2.5 py-1 rounded-xl text-2xs font-bold border transition-colors ${cueTargets.includes(d.id) ? 'bg-blue-600 text-white border-blue-600' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}
                      >
                        {labelDepartment(d)}
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {CUE_PRESETS.map((p) => (
                      <button key={p.message} type="button" onClick={() => sendCue(p.message, p.level)} disabled={!connected || commandPending} className={`min-h-11 px-2.5 py-2 rounded-xl text-2xs font-bold border text-start disabled:opacity-60 transition-colors ${p.level === 'urgent' ? 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100/60' : p.level === 'standby' ? 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100/60' : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'}`}>
                        {p.message}
                      </button>
                    ))}
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (cueText.trim()) sendCue(cueText, cueLevel);
                    }}
                    className="space-y-2"
                  >
                    <div className="flex flex-wrap gap-1.5" role="group" aria-label="مستوى التنبيه">
                      {([
                        ['info', 'عادي'],
                        ['standby', 'استعداد'],
                        ['urgent', 'عاجل'],
                      ] as const).map(([lvl, lbl]) => (
                        <button
                          key={lvl}
                          type="button"
                          aria-pressed={cueLevel === lvl}
                          onClick={() => setCueLevel(lvl)}
                          className={`min-h-9 px-3 py-1 rounded-xl text-2xs font-bold border transition-colors ${cueLevel === lvl ? (lvl === 'urgent' ? 'bg-red-600 text-white border-red-600' : lvl === 'standby' ? 'bg-amber-500 text-black border-amber-500' : 'bg-blue-600 text-white border-blue-600') : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                    <div className="flex gap-2">
                      <input value={cueText} onChange={(e) => setCueText(e.target.value)} maxLength={300} placeholder="تنبيه مخصص..." aria-label="نص التنبيه" className="min-h-11 min-w-0 flex-1 px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white" />
                      <button type="submit" disabled={!cueText.trim() || !connected || commandPending} className={`min-h-11 shrink-0 px-3.5 py-2 rounded-xl text-xs font-bold disabled:opacity-50 transition-colors ${cueLevel === 'urgent' ? 'bg-red-600 text-white hover:bg-red-700' : cueLevel === 'standby' ? 'bg-amber-500 text-black hover:bg-amber-400' : 'bg-blue-600 text-white hover:bg-blue-700'}`}>إرسال</button>
                    </div>
                  </form>
                  <div className="space-y-1.5">
                    {myCues.map((c) => (
                      <div key={c.id} className="text-2xs p-2.5 rounded-xl bg-slate-50 border border-slate-200/70">
                        <strong className="text-slate-900">{c.message}</strong>
                        <span className="text-slate-500"> → {[apiService.getUserById(c.targetUserId || '')?.fullName, ...c.targetDepartmentIds.map((id) => departmentName(id, departments))].filter(Boolean).join('، ') || 'الجميع'}</span>
                        <span className="block text-emerald-700 mt-0.5">{c.acks.length ? `استلم: ${c.acks.map((a) => a.userName).join('، ')}` : 'لم يستلمه أحد بعد'}</span>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <p className="text-xs text-slate-500">تصلك تنبيهات المخرج والكنترول هنا وعلى أي شاشة تفتحها.</p>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
};

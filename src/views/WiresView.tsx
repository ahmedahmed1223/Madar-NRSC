import { UserNameSelect } from '../components/common/UserNameSelect';
import { GregorianDateField } from '../components/common/GregorianDateReadback';
import { feedActivity } from '../shared/settingsImpact';
import { AR, countLabel } from '../shared/arabicPlural';
import { isHandledBy, MONITOR_MEDIA } from '../shared/wires';
import { addManualObservation, addWireToCard, deleteManualObservation, sendWireToColleague, toggleWireHandled } from '../services/newsReview';
import { toLocalInputValue, fromLocalInputValue, localDateString, addDaysIso } from '../shared/dates';
import { appLocale, zoneOptions } from '../shared/dateFormat';
import { matchesRecordQuery } from '../shared/search';
import { channelOf, monitoringLabel } from '../shared/socialSources';
import { SearchableSelect } from '../components/common/SearchableSelect';
import React, { useEffect, useMemo, useState } from 'react';
import { Rss, RefreshCw, Search, ExternalLink, FilePlus2, CheckCircle2, AlertTriangle, Settings as SettingsIcon, Zap, Eye, BellRing, Edit2, Check, Send, ClipboardList, Tv, Plus, Trash2, Layers } from 'lucide-react';
import { isFlashWire, watchWordHits } from '../shared/notifications';
import { clusterWires } from '../shared/wireClustering';
import { assistanceFor, wireSuggestion } from '../shared/editorialAssistance';
import type { NewsItem, NewsSource, User, WireItem } from '../types';
import { apiService, WireStatusInfo } from '../services/api';
import { RbacService } from '../services/rbacService';
import { dataStore } from '../services/dataStore';
import { confirmDialog, promptDialog } from '../services/dialogs';
import { notify } from '../services/notify';
import { WireEditorialIdeaModal } from '../components/news/WireEditorialIdeaModal';
import { RisingWireStories, type WireDraftHandler } from '../components/news/RisingWireStories';
import { WireStoryDraftModal } from '../components/news/WireStoryDraftModal';
import { navigateTo } from '../services/uiEvents';
import { useUiStyle } from '../hooks/useUiStyle';

interface WiresViewProps {
  wires: WireItem[];
  sources: NewsSource[];
  newsList: NewsItem[];
  currentUser: User;
  onConvert: WireDraftHandler;
  onOpenNews: (newsId: string) => void;
  /**
   * Opens Settings. `section` is a settings section id ('sources' from this screen);
   * `focusSourceId` asks Settings to highlight that source and open its feed editor.
   */
  onOpenSettings: (section?: string, focusSourceId?: string) => void;
  /** Opens «تنبيهاتي» (flash alerts and watch words). */
  onOpenAlerts?: () => void;
  /** Wire opened from a notification: shown, expanded and highlighted. */
  focusWireId?: string | null;
}

const PAGE = 50;

function timeAgo(iso: string, now: number): string {
  const diff = Math.max(0, now - new Date(iso).getTime());
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'الآن';
  if (min < 60) return `منذ ${countLabel(min, AR.minute)}`;
  const h = Math.floor(min / 60);
  if (h < 24) return `منذ ${countLabel(h, AR.hour)}`;
  return new Date(iso).toLocaleString(appLocale(), { ...zoneOptions(), dateStyle: 'medium', timeStyle: 'short' });
}

/** Wire desk: agency items pulled by the server from RSS/Atom feeds, turned into drafts by journalists. */
export const WiresView: React.FC<WiresViewProps> = ({ wires, sources, newsList, currentUser, onConvert, onOpenNews, onOpenSettings, onOpenAlerts, focusWireId }) => {
  const { isClassic } = useUiStyle();
  const can = (p: string) => RbacService.hasPermission(currentUser, p);
  const suggest = RbacService.canUseModule(currentUser, 'editorialAi') &&
    assistanceFor(apiService.getSettings().editorialAssistance, currentUser.stationId).wireSuggestions;
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState('ALL');
  const [period, setPeriod] = useState<'ALL' | 'TODAY' | 'WEEK'>('ALL');
  const [limit, setLimit] = useState(PAGE);
  const [status, setStatus] = useState<WireStatusInfo | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(focusWireId || null);
  const [ideaWireId, setIdeaWireId] = useState<string | null>(null);
  const [storyWire, setStoryWire] = useState<WireItem | null>(null);
  const canDraftStory = can('bulletins.edit') || can('bulletins.approve');
  const [now, setNow] = useState(Date.now());
  const [only, setOnly] = useState<'ALL' | 'FLASH' | 'WATCH' | 'TODO' | 'DONE'>('ALL');
  const [groupSimilar, setGroupSimilar] = useState(false);
  const [expandedCluster, setExpandedCluster] = useState<string | null>(null);
  // One open panel at a time under an item: send to a colleague, or add to a card.
  const [panel, setPanel] = useState<{ wireId: string; kind: 'send' | 'card' } | null>(null);
  const [panelTarget, setPanelTarget] = useState('');
  const [panelNote, setPanelNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [channelId, setChannelId] = useState('');
  const channels = useMemo(() => sources.flatMap(source => {
    const channel = channelOf(source);
    return channel ? [{ ...channel, source, summary: monitoringLabel(source) }] : [];
  }), [sources]);
  const selectedChannel = channels.find(row => row.source.id === channelId);
  const emptyManual = () => ({ sourceName: '', observedSourceId: null as string | null, medium: 'TV' as NonNullable<WireItem['medium']>, at: toLocalInputValue(), title: '', summary: '', link: '' });
  const [manual, setManual] = useState(emptyManual);
  const manualChannel = channels.find(row => row.source.id === manual.observedSourceId);
  const changingObservation = !!(manual.title || manual.link || manual.summary) && (manual.observedSourceId
    ? manual.observedSourceId !== selectedChannel?.source.id : manual.sourceName.trim() !== selectedChannel?.source.name.trim());
  const canWrite = can('news.create');
  const watchWords = useMemo(() => apiService.getMyNotificationPrefs().watchWords, []);
  const [renaming, setRenaming] = useState<string | null>(null);
  const canManageSources = can('system.settings');
  const sourceById = useMemo(() => new Map(sources.map((s) => [s.id, s])), [sources]);

  useEffect(() => {
    if (!focusWireId) return;
    setExpanded(focusWireId);
    setQuery('');
    setSourceFilter('ALL');
    setOnly('ALL');
    const t = setTimeout(() => document.getElementById(`wire-${focusWireId}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 80);
    return () => clearTimeout(t);
  }, [focusWireId]);

  useEffect(() => {
    let active = true;
    const refresh = () => {
      if (document.hidden) return;
      setNow(Date.now());
      apiService.getWireStatus().then(status => { if (active) setStatus(status); }).catch(() => undefined);
    };
    refresh();
    const t = setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => { active = false; clearInterval(t); document.removeEventListener('visibilitychange', refresh); };
  }, []);

  const feedSources = sources.filter((s) => s.feedUrl && s.feedEnabled);

  const usedBy = useMemo(() => {
    const map = new Map<string, NewsItem[]>();
    newsList.forEach((n) => n.wireId && !n.deletedAt && map.set(n.wireId, [...(map.get(n.wireId) || []), n]));
    return map;
  }, [newsList]);

  const today = localDateString(new Date(now));
  const startDate = period === 'TODAY' ? today : period === 'WEEK' ? addDaysIso(today, -6) : '';
  const filtered = useMemo(() => {
    const q = query.trim();
    return [...wires]
      .filter((w) => sourceFilter === 'ALL' || w.sourceId === sourceFilter)
      .filter((w) => !q || matchesRecordQuery(q, w.id, w.title, w.summary, w.sourceName))
      .filter((w) => !w.deletedAt)
      .filter(w => {
        if (!startDate) return true;
        const published = Date.parse(w.publishedAt);
        if (!Number.isFinite(published)) return false;
        const date = localDateString(new Date(published));
        return date >= startDate && date <= today;
      })
      .filter((w) =>
        only === 'ALL'
          ? true
          : only === 'FLASH'
          ? w.flash || isFlashWire(w)
          : only === 'WATCH'
          ? watchWordHits(`${w.title}\n${w.summary}`, watchWords).length > 0
          : only === 'DONE'
          ? isHandledBy(w, currentUser.id)
          : !isHandledBy(w, currentUser.id)
      )
      .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  }, [wires, query, sourceFilter, only, watchWords, currentUser.id, startDate, today]);
  const clusters = useMemo(() => (groupSimilar ? clusterWires(filtered) : []), [groupSimilar, filtered]);
  const todoCount = useMemo(() => wires.filter((w) => !w.deletedAt && !isHandledBy(w, currentUser.id)).length, [wires, currentUser.id]);
  const colleagues = useMemo(() => apiService.getUsers().filter((u) => u.id !== currentUser.id && u.isActive !== false).sort((a, b) => a.fullName.localeCompare(b.fullName, 'ar')), [currentUser.id]);
  const canWorkWithCards = RbacService.canUseModule(currentUser, 'assignments') && (can('cards.work') || can('cards.manage'));
  const openCards = useMemo(() => canWorkWithCards ? apiService.getCards().filter((c) => c.status === 'OPEN') : [], [panel?.kind, canWorkWithCards]);
  const manualSourceNames = useMemo(() => [...new Set(wires.filter((w) => w.manual).map((w) => w.sourceName))].slice(0, 30), [wires]);

  /** Writes, then reports what the server said (offline: kept on this device). */
  const confirm = async (collection: 'wires' | 'messages' | 'productionCards', id: string, ok: string) => {
    const outcome = await dataStore.awaitWrite(collection, id);
    if (outcome.ok) notify({ type: 'success', message: ok });
    else if (outcome.pending) notify({ type: 'warning', title: outcome.queued ? 'غير متصل: سيُرسل عند عودة الاتصال' : 'لم يؤكد الخادم بعد', message: outcome.message || '' });
    return outcome.ok || !!outcome.pending;
  };
  const act = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      notify({ type: 'error', title: 'لم يتم الإجراء', message: err instanceof Error ? err.message : 'تعذر الحفظ' });
    } finally {
      setBusy(false);
    }
  };
  const openPanel = (wireId: string, kind: 'send' | 'card') => {
    setPanel(panel?.wireId === wireId && panel.kind === kind ? null : { wireId, kind });
    setPanelTarget('');
    setPanelNote('');
  };
  const submitPanel = (w: WireItem) =>
    act(async () => {
      if (!panel || !panelTarget) return;
      if (panel.kind === 'send') {
        sendWireToColleague(w, panelTarget, panelNote);
        const name = colleagues.find((c) => c.id === panelTarget)?.fullName || 'الزميل';
        notify({ type: 'success', message: `أُرسلت المادة إلى ${name}` });
      } else {
        const card = addWireToCard(w, panelTarget, panelNote);
        await confirm('productionCards', card.id, `أُضيفت المادة إلى التكليف «${card.title}»`);
      }
      setPanel(null);
    });
  const submitManual = (e: React.FormEvent) => {
    e.preventDefault();
    void act(async () => {
      const wire = addManualObservation({
        sourceName: manual.sourceName,
        observedSourceId: manual.observedSourceId,
        medium: manual.medium,
        publishedAt: fromLocalInputValue(manual.at) || new Date().toISOString(),
        title: manual.title,
        summary: manual.summary,
        link: manual.link,
      });
      if (await confirm('wires', wire.id, 'أُضيف الرصد إلى المصادر')) {
        setManual(emptyManual());
        setManualOpen(false);
      }
    });
  };
  const flashCount = useMemo(() => wires.filter((w) => w.flash || isFlashWire(w)).length, [wires]);

  const handleRefresh = async () => {
    setRefreshing(true);
    setError(null);
    try {
      const feeds = await apiService.refreshWires();
      setStatus((prev) => (prev ? { ...prev, feeds } : prev));
    } catch (err: any) {
      setError(err?.message || 'تعذر تحديث المصادر');
    } finally {
      setRefreshing(false);
    }
  };

  // Current source names win over the name stored on older wires.
  const sourceNames = Array.from(new Map(wires.map((w) => [w.sourceId, sourceById.get(w.sourceId)?.name || w.sourceName])).entries());

  /** Renames a source from this screen; the server carries the new name to its wires and news. */
  const renameSource = async (sourceId: string) => {
    if (renaming) return;
    const src = sourceById.get(sourceId);
    if (!src) {
      notify({ type: 'warning', message: 'هذا المصدر لم يعد موجوداً في الإعدادات.' });
      return;
    }
    const answer = await promptDialog({
      title: 'تعديل اسم المصدر',
      message: 'يتحدث الاسم في مواد الوكالة والأخبار المرتبطة بهذا المصدر.',
      label: 'اسم المصدر',
      defaultValue: src.name,
      required: true,
      confirmLabel: 'حفظ الاسم',
    });
    const name = answer?.trim().replace(/\s+/g, ' ');
    if (!name || name === src.name) return;
    if (name.length > 120) {
      notify({ type: 'warning', message: 'اسم المصدر حتى 120 حرفاً.' });
      return;
    }
    if (sources.some((s) => s.id !== src.id && s.name.trim().toLowerCase() === name.toLowerCase())) {
      notify({ type: 'warning', message: `يوجد مصدر آخر باسم (${name}).` });
      return;
    }
    setRenaming(src.id);
    try {
      apiService.saveNewsSource({ id: src.id, name });
      const outcome = await dataStore.awaitWrite('sources', src.id);
      if (outcome.ok) notify({ type: 'success', message: `أصبح اسم المصدر (${name})` });
      // A refusal is already announced with the server's reason (App's sync-error toast).
      else if (outcome.pending) notify({ type: 'warning', title: 'لم يؤكد الخادم اسم المصدر بعد', message: outcome.message || '' });
    } catch (err) {
      notify({ type: 'error', title: 'لم يُحفظ اسم المصدر', message: err instanceof Error ? err.message : 'تعذر حفظ اسم المصدر' });
    } finally {
      setRenaming(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 flex items-center gap-2">
              <Rss className={isClassic ? 'w-5 h-5' : 'w-5 h-5 text-blue-700'} />
              المصادر
            </h1>
            {!isClassic && status && status.pollMinutes > 0 && (
              <span className="inline-flex items-center rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-2xs font-semibold text-slate-600 shadow-2xs">
                تحديث تلقائي كل {countLabel(status.pollMinutes, AR.minute)} · حفظ {countLabel(status.retentionDays, AR.day)}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-1">
            مواد تُجلب آلياً من خلاصات الوكالات والمصادر المعتمدة
            {status && status.pollMinutes > 0 ? ` كل ${status.pollMinutes} دقائق` : ''}
            {status ? `، وتُحفظ ${countLabel(status.retentionDays, { zero: '', one: 'يوماً واحداً', two: 'يومين', few: 'أيام', many: 'يوماً' })}` : ''}، ومعها ما يرصده الديسك يدوياً من القنوات والمنصات. حوّل أي مادة إلى مسودة خبر، أو أرسلها لزميل، أو أضفها إلى تكليف.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {canWrite && (
            <button
              type="button"
              aria-expanded={manualOpen}
              onClick={() => setManualOpen((v) => !v)}
              className="inline-flex items-center gap-2 min-h-11 sm:min-h-10 px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-2xs transition-colors whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              رصد يدوي
            </button>
          )}
          {canManageSources && (
            <button
              type="button"
              onClick={() => onOpenSettings('sources')}
              className={isClassic
                ? 'inline-flex items-center gap-2 min-h-11 px-4 border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-bold'
                : 'inline-flex items-center gap-2 min-h-11 sm:min-h-10 px-3.5 border border-slate-200/90 bg-white hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-bold shadow-2xs transition-colors whitespace-nowrap'}
            >
              <SettingsIcon className="w-4 h-4" />
              إدارة المصادر والخلاصات
            </button>
          )}
          {can('news.create') && feedSources.length > 0 && (
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              className={isClassic
                ? 'inline-flex items-center gap-2 min-h-11 px-4 border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-bold disabled:opacity-60'
                : 'inline-flex items-center gap-2 min-h-11 sm:min-h-10 px-3.5 border border-slate-200/90 bg-white hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-bold shadow-2xs transition-colors disabled:opacity-60 whitespace-nowrap'}
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
              {refreshing ? 'جارِ الجلب...' : 'جلب الآن'}
            </button>
          )}
        </div>
      </div>

      {error && <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 font-bold">{error}</div>}

      {channels.length > 0 && <details className="rounded-xl border border-slate-200 bg-white px-4">
        <summary className="cursor-pointer py-3 text-sm font-bold text-slate-800">قنوات ومنصات الرصد · {channels.length}</summary>
        <div className="grid gap-3 pb-4 md:grid-cols-2 md:items-end">
          <SearchableSelect label="قناة الرصد" aria-label="قناة الرصد" value={selectedChannel?.source.id || ''}
            onChange={setChannelId} className="w-full rounded-lg border border-slate-300 bg-white px-2 text-sm"
            options={[{ value: '', label: 'اختر قناة لفتحها أو إضافة رصد', fixed: true }, ...channels.map(({ source, summary }) =>
              ({ value: source.id, label: source.name + ' · ' + summary, keywords: source.feedUrl }))]} />
          {selectedChannel && <div className="flex flex-wrap items-center gap-3 text-sm">
            <p className="basis-full text-xs text-slate-600">{selectedChannel.summary}</p>
            <a href={selectedChannel.href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-2 font-bold text-blue-700">
              <ExternalLink size={16} /> فتح القناة
            </a>
            {canWrite && <button type="button" onClick={() => {
              setManual(current => ({ ...current, medium: 'SOCIAL', sourceName: selectedChannel.source.name,
                observedSourceId: selectedChannel.source.id }));
              setManualOpen(true);
              window.requestAnimationFrame(() => document.getElementById('observed-post')?.focus());
            }} disabled={changingObservation}
              className="inline-flex min-h-11 items-center gap-1 rounded-lg bg-blue-600 px-3 font-semibold text-white disabled:opacity-50">
              <Plus size={16} /> رصد منشور
            </button>}
            {canWrite && changingObservation &&
              <p className="basis-full text-xs text-amber-800">أكمل الرصد اليدوي الحالي قبل تغيير القناة.</p>}
          </div>}
        </div>
      </details>}
      {manualOpen && canWrite && (
        <form onSubmit={submitManual} aria-label="رصد يدوي" className={isClassic ? 'bg-white border border-slate-200 rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-2 gap-3' : 'midone-work-section bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-5 shadow-2xs grid grid-cols-1 sm:grid-cols-2 gap-3'}>
          <p className="sm:col-span-2 text-xs text-slate-700 font-semibold flex items-center gap-1.5">
            <Tv className="w-4 h-4 text-blue-600" />
            ما رأيته على قناة أو منصة: يظهر للديسك مع مواد الوكالات.
          </p>
          {manual.medium === 'SOCIAL' && <p role="status" className="sm:col-span-2 text-xs text-slate-700">
            {manualChannel ? `مرتبط بقناة ${manualChannel.source.name} على ${manualChannel.label}` :
              'هذا الرصد غير مرتبط بقناة. لربطه اختر القناة من الدليل واضغط «رصد منشور».'}
          </p>}
          <label className="text-xs font-bold text-slate-700">
            القناة أو المنصة
            <input required maxLength={120} list="manual-source-names" value={manual.sourceName} onChange={(e) => setManual({ ...manual, sourceName: e.target.value, observedSourceId: null })} placeholder="مثال: قناة الجزيرة، حساب وزارة الصحة" className={isClassic ? 'mt-1 w-full min-h-11 px-3 border border-slate-300 rounded-lg text-sm bg-white' : 'mt-1 w-full min-h-11 px-3 border border-slate-200 rounded-xl text-sm bg-slate-50/70 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500'} />
            <datalist id="manual-source-names">
              {manualSourceNames.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs font-bold text-slate-700">
              الوسيلة
              <select value={manual.medium} onChange={(e) => setManual({ ...manual, medium: e.target.value as NonNullable<WireItem['medium']>, observedSourceId: null })} className={isClassic ? 'mt-1 w-full min-h-11 px-2 border border-slate-300 rounded-lg text-sm bg-white' : 'mt-1 w-full min-h-11 ps-3 pe-8 border border-slate-200 rounded-xl text-sm bg-slate-50/70 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500'}>
                {MONITOR_MEDIA.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs font-bold text-slate-700">
              الوقت
              <GregorianDateField type="datetime-local" required value={manual.at} max={toLocalInputValue()} onChange={(e) => setManual({ ...manual, at: e.target.value })} className={isClassic ? 'mt-1 w-full min-h-11 px-2 border border-slate-300 rounded-lg text-sm bg-white' : 'mt-1 w-full min-h-11 px-2.5 border border-slate-200 rounded-xl text-sm bg-slate-50/70 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500'} dir="ltr" />
            </label>
          </div>
          <label className="sm:col-span-2 text-xs font-bold text-slate-700">
            ما رُصد (سطر واحد)
            <input id="observed-post" required minLength={3} maxLength={300} value={manual.title} onChange={(e) => setManual({ ...manual, title: e.target.value })} className={isClassic ? 'mt-1 w-full min-h-11 px-3 border border-slate-300 rounded-lg text-sm bg-white' : 'mt-1 w-full min-h-11 px-3 border border-slate-200 rounded-xl text-sm bg-slate-50/70 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500'} />
          </label>
          <label className="sm:col-span-2 text-xs font-bold text-slate-700">
            التفاصيل والنص (اختياري)
            <textarea rows={3} maxLength={4000} value={manual.summary} onChange={(e) => setManual({ ...manual, summary: e.target.value })} className={isClassic ? 'mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white' : 'mt-1 w-full px-3 py-2 border border-slate-200 rounded-xl text-sm bg-slate-50/70 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500'} />
          </label>
          <label className="text-xs font-bold text-slate-700">
            الرابط (اختياري)
            <input type="url" inputMode="url" maxLength={1000} value={manual.link} onChange={(e) => setManual({ ...manual, link: e.target.value })} placeholder="https://" dir="ltr" className={isClassic ? 'mt-1 w-full min-h-11 px-3 border border-slate-300 rounded-lg text-sm bg-white text-left' : 'mt-1 w-full min-h-11 px-3 border border-slate-200 rounded-xl text-sm bg-slate-50/70 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500 text-left'} />
          </label>
          <div className="flex items-end gap-2">
            <button type="submit" disabled={busy} className="min-h-11 px-4 inline-flex items-center gap-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold disabled:opacity-50">
              <Plus className="w-4 h-4" /> إضافة الرصد
            </button>
            <button type="button" data-dismiss-inline onClick={() => setManualOpen(false)} className="min-h-11 px-3 rounded-xl text-xs text-slate-600 hover:bg-slate-100">
              إلغاء
            </button>
          </div>
        </form>
      )}

      {feedSources.length === 0 && channels.length === 0 ? (
        <div className={isClassic
          ? 'bg-white border border-dashed border-slate-300 rounded-2xl p-8 text-center space-y-3'
          : 'bg-white border border-slate-200/90 rounded-2xl p-8 shadow-2xs text-center space-y-3'}>
          {isClassic ? (
            <Rss className="w-8 h-8 text-slate-300 mx-auto" />
          ) : (
            <div className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-blue-50 text-blue-700">
              <Rss className="w-6 h-6" aria-hidden="true" />
            </div>
          )}
          <p className="text-sm font-bold text-slate-800">{canManageSources ? 'لم تُربط أي خلاصة وكالة بعد' : 'لم تُضف مصادر بعد؛ اطلب من مدير النظام إضافتها'}</p>
          <p className="text-xs text-slate-500 max-w-xl mx-auto leading-relaxed">
            {canManageSources
              ? 'أضف رابط خلاصة RSS أو Atom لأحد المصادر من «الإعدادات ← الوكالات والمصادر» ليبدأ الخادم بجلب المصادر.'
              : 'تصل مواد الوكالات هنا تلقائياً حين يربط مدير النظام خلاصاتها.'}
            {canWrite ? ' وإلى ذلك الحين أضف ما ترصده من القنوات والمنصات بزر «رصد يدوي».' : ''}
          </p>
          {canManageSources && (
            <button
              type="button"
              onClick={() => onOpenSettings('sources')}
              className="inline-flex items-center gap-1.5 min-h-11 px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-2xs transition-colors"
            >
              <SettingsIcon className="w-3.5 h-3.5" />
              ربط خلاصة لمصدر
            </button>
          )}
        </div>
      ) : (
        status &&
        status.feeds.length > 0 && (
          <ul className="flex flex-wrap gap-2" aria-label="حالة خلاصات المصادر">
            {status.feeds.map((f) => {
              const name = sourceById.get(f.sourceId)?.name || f.sourceName;
              const silent = feedActivity(f) === 'silent';
              const text = [name, 'آخر فحص ' + timeAgo(f.checkedAt, now), f.lastContentAt ? 'آخر مادة ' + timeAgo(f.lastContentAt, now) : 'لم تصل مادة بعد', !f.ok ? f.message : silent ? 'متصل بلا جديد منذ يوم أو أكثر' : 'متصل',
                (f.failures ?? 0) > 1 ? 'تعطّل متكرر (' + f.failures + ')' : '',
                !f.ok && f.lastSuccessAt ? 'آخر نجاح ' + timeAgo(f.lastSuccessAt, now) : ''].filter(Boolean).join(' · ');
              const chipClass = `inline-flex items-center gap-1.5 ${isClassic ? 'px-2.5 py-1 rounded-lg' : 'px-3 py-1 rounded-full shadow-2xs'} text-2xs font-bold border ${
                silent ? 'bg-amber-50 border-amber-200 text-amber-800' : f.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-rose-50 border-rose-200 text-rose-700'
              }`;
              const icon = f.ok && !silent ? <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> : <AlertTriangle className="w-3.5 h-3.5 shrink-0" />;
              return (
                <li key={f.sourceId} className="inline-flex items-stretch gap-1">
                  {canManageSources ? (
                    <button
                      type="button"
                      onClick={() => onOpenSettings('sources', f.sourceId)}
                      title={text}
                      aria-label={`${text}. ${f.ok ? 'فتح إعدادات الخلاصة' : 'إصلاح الخلاصة في الإعدادات'}`}
                      className={`${chipClass} min-h-11 sm:min-h-0 text-start hover:underline`}
                    >
                      {icon}
                      {text}
                    </button>
                  ) : (
                    <span title={text} className={chipClass}>
                      {icon}
                      {text}
                    </span>
                  )}
                  {canManageSources && sourceById.has(f.sourceId) && (
                    <button
                      type="button"
                      disabled={!!renaming}
                      onClick={() => void renameSource(f.sourceId)}
                      aria-label={`تعديل اسم المصدر ${name}`}
                      title="تعديل اسم المصدر"
                      className={`inline-flex items-center gap-1 min-h-11 sm:min-h-0 px-2.5 ${isClassic ? 'rounded-lg border-slate-200' : 'rounded-full border-slate-200/90 shadow-2xs'} border bg-white text-2xs font-bold text-slate-600 hover:text-blue-700 hover:bg-slate-50 disabled:opacity-50`}
                    >
                      <Edit2 className="w-3 h-3" />
                      {renaming === f.sourceId ? 'جارٍ الحفظ...' : 'تعديل'}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )
      )}

      {wires.length > 0 && (
        <div className={isClassic
          ? 'bg-white p-3 rounded-2xl border border-slate-200 flex flex-col sm:flex-row gap-2'
          : 'midone-toolbar bg-white p-3.5 rounded-2xl border border-slate-200/90 shadow-2xs flex flex-wrap items-center gap-2'}>
          <div className="relative min-w-0 flex-[1_1_16rem]">
            <Search className="w-4 h-4 text-slate-500 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setLimit(PAGE);
              }}
              placeholder="ابحث في عناوين ونصوص المواد..."
              aria-label="بحث في المصادر"
              className={isClassic
                ? 'w-full min-h-11 sm:min-h-0 ps-9 pe-3 py-2 border border-slate-300 rounded-xl text-xs focus:outline-hidden focus:ring-2 focus:ring-blue-500'
                : 'w-full min-h-11 sm:min-h-9 ps-9 pe-3 py-1.5 border border-slate-200 bg-slate-50/70 rounded-xl text-xs text-slate-800 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500'}
            />
          </div>
          <select
            value={sourceFilter}
            onChange={(e) => {
              setSourceFilter(e.target.value);
              setLimit(PAGE);
            }}
            aria-label="تصفية حسب الوكالة"
            className={isClassic
              ? 'min-h-11 sm:min-h-0 px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white'
              : 'min-h-11 sm:min-h-9 ps-3 pe-8 py-1.5 border border-slate-200 bg-slate-50/70 rounded-xl text-xs font-semibold text-slate-700 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500'}
          >
            <option value="ALL">كل المصادر</option>
            {sourceNames.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          <select aria-label="فترة رصد المصادر" value={period}
            onChange={event => { setPeriod(event.target.value as typeof period); setLimit(PAGE); }}
            className={isClassic
              ? 'min-h-11 max-w-full rounded-xl border border-slate-300 bg-white px-3 text-xs'
              : 'min-h-11 sm:min-h-9 max-w-full rounded-xl border border-slate-200 bg-slate-50/70 ps-3 pe-8 text-xs font-semibold text-slate-700 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500'}>
            <option value="ALL">كل الفترات</option>
            <option value="TODAY">اليوم</option>
            <option value="WEEK">آخر 7 أيام</option>
          </select>
          {canManageSources && sourceFilter !== 'ALL' && sourceById.has(sourceFilter) && (
            <button
              type="button"
              disabled={!!renaming}
              onClick={() => void renameSource(sourceFilter)}
              aria-label={`تعديل اسم المصدر ${sourceById.get(sourceFilter)?.name || ''}`}
              title="تعديل اسم المصدر المختار"
              className="inline-flex items-center justify-center gap-1 min-h-11 sm:min-h-9 px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <Edit2 className="w-3.5 h-3.5" />
              {renaming === sourceFilter ? 'جارٍ الحفظ...' : 'تعديل'}
            </button>
          )}
          <div className={isClassic ? 'flex flex-wrap gap-1.5' : 'flex flex-wrap items-center gap-1 rounded-xl border border-slate-200/80 bg-slate-100/80 p-1'} role="group" aria-label="نوع المواد">
            {([
              ['ALL', 'الكل', null],
              ['FLASH', `العاجل (${flashCount})`, Zap],
              ['WATCH', 'كلماتي', Eye],
              ['TODO', `لم أتابعها (${todoCount})`, null],
              ['DONE', 'تابعتها', Check],
            ] as const).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                aria-pressed={only === id}
                disabled={id === 'WATCH' && !watchWords.length}
                title={id === 'WATCH' && !watchWords.length ? 'أضف كلمات متابعة من «تنبيهاتي»' : undefined}
                onClick={() => {
                  setOnly(id);
                  setLimit(PAGE);
                }}
                className={isClassic
                  ? `inline-flex items-center gap-1 min-h-11 sm:min-h-0 px-3 py-2 rounded-xl text-xs font-bold border disabled:opacity-40 ${
                      only === id ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`
                  : `inline-flex items-center gap-1 min-h-11 sm:min-h-8 px-2.5 py-1 rounded-lg text-xs font-bold transition-colors disabled:opacity-40 ${
                      only === id ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-700 hover:bg-white'
                    }`}
              >
                {Icon && <Icon className="w-3.5 h-3.5" />}
                {label}
              </button>
            ))}
            {onOpenAlerts && (
              <button type="button" onClick={onOpenAlerts} title="تنبيهات العاجل وكلمات المتابعة" aria-label="إعداد تنبيهات المصادر"
                className={isClassic
                  ? 'min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center px-2.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-600'
                  : 'min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 inline-flex items-center justify-center px-2 rounded-lg text-slate-600 hover:bg-white'}>
                <BellRing className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              aria-pressed={groupSimilar}
              onClick={() => {
                setGroupSimilar((v) => !v);
                setExpandedCluster(null);
                setLimit(PAGE);
              }}
              className={isClassic
                ? `inline-flex items-center gap-1 min-h-11 sm:min-h-0 px-3 py-2 rounded-xl text-xs font-bold border ${
                    groupSimilar ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`
                : `inline-flex items-center gap-1 min-h-11 sm:min-h-9 px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors ${
                    groupSimilar ? 'bg-blue-600 text-white border-blue-600 shadow-2xs' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
            >
              <Layers className="w-3.5 h-3.5" />
              تجميع المتشابهة
            </button>
          </div>
        </div>
      )}

      <RisingWireStories wires={filtered} stationId={currentUser.stationId} onDraft={canWrite ? onConvert : undefined}
        canBreak={can('news.breaking_request') || can('news.breaking_push')} onReview={canWrite && can('news.view') ? setIdeaWireId : undefined} />
      <div className="space-y-3">
        {(feedSources.length > 0 || wires.length > 0) && filtered.length === 0 && (
          <p className="text-xs text-slate-500 text-center py-8">
            {wires.length === 0 ? 'لم تصل مواد بعد. ستظهر هنا فور جلبها من الخلاصات.' : only === 'TODO' ? 'تابعت كل المواد المعروضة.' : 'لا توجد مواد تطابق عوامل التصفية.'}
          </p>
        )}
        {(() => {
          const renderWireArticle = (w: WireItem) => {
            const used = usedBy.get(w.id);
            const isOpen = expanded === w.id;
            const flash = w.flash || isFlashWire(w);
            const hits = watchWords.length ? watchWordHits(`${w.title}\n${w.summary}`, watchWords) : [];
            return (
              <article
                key={w.id}
                id={`wire-${w.id}`}
                className={isClassic
                  ? `bg-white border rounded-2xl p-4 space-y-2 ${flash ? 'border-red-300 bg-red-50/40' : 'border-slate-200'} ${focusWireId === w.id ? 'ring-2 ring-blue-500' : ''}`
                  : `midone-work-surface midone-wire-card bg-white border rounded-2xl p-4 sm:p-5 shadow-2xs transition-colors space-y-3 ${flash ? 'border-red-300/90 bg-red-50/30' : 'border-slate-200/90 hover:border-slate-300'} ${focusWireId === w.id ? 'ring-2 ring-blue-500' : ''}`}
              >
                <div className="flex flex-wrap items-center gap-2 text-2xs text-slate-500">
                  {flash && (
                    <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-red-600 text-white font-bold">
                      <Zap className="w-3 h-3" /> عاجل
                    </span>
                  )}
                  {w.manual && (
                    <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-slate-800 text-white font-bold">
                      <Tv className="w-3 h-3" /> رصد يدوي{w.medium ? ` · ${MONITOR_MEDIA.find((m) => m.id === w.medium)?.label || ''}` : ''}
                    </span>
                  )}
                  <span className={isClassic ? 'px-2 py-0.5 rounded-md bg-slate-100 text-slate-800 font-bold' : 'px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-800 font-bold'}>{sourceById.get(w.sourceId)?.name || w.sourceName}</span>
                  {w.manual && w.createdByName && <span>رصدها {w.createdByName}</span>}
                  {hits.map((h) => (
                    <span key={h} className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 font-bold">
                      <Eye className="w-3 h-3" /> {h}
                    </span>
                  ))}
                  {suggest && !isHandledBy(w, currentUser.id) && <span dir="auto"
                    className="inline-flex max-w-full wrap-anywhere rounded-md bg-sky-50 px-2 py-1 text-xs font-medium text-sky-900 dark:bg-sky-950 dark:text-sky-100">
                    مقترح تلقائيًا · {wireSuggestion(!!flash, w.categories, hits)}
                  </span>}
                  {w.categories.slice(0, 3).map((c) => (
                    <span key={c} className="px-2 py-0.5 rounded-full bg-slate-100">
                      {c}
                    </span>
                  ))}
                  {!!w.handled?.length && (
                    <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 font-bold" title={w.handled.map((h) => h.userName).join('، ')}>
                      <Check className="w-3 h-3" />
                      {isHandledBy(w, currentUser.id) ? (w.handled.length > 1 ? `تابعتها أنت و${countLabel(w.handled.length - 1, { one: 'زميل', two: 'زميلان', few: 'زملاء', many: 'زميلاً' })}` : 'تابعتها') : `تابعها ${w.handled.map((h) => h.userName).slice(0, 2).join('، ')}`}
                    </span>
                  )}
                  {used?.map(story => (
                    <button
                      key={story.id}
                      type="button"
                      onClick={() => onOpenNews(story.id)}
                      className="px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-bold hover:underline"
                    >
                      حُوّلت إلى خبر · {story.title}
                    </button>
                  ))}
                  <time dateTime={w.publishedAt} className={isClassic ? '' : 'ms-auto font-mono tabular-nums text-2xs text-slate-500'}>{timeAgo(w.publishedAt, now)}</time>
                </div>
                <h2 className={isClassic ? 'text-sm font-bold text-slate-900 leading-relaxed' : 'text-base font-bold text-slate-900 leading-snug'}>{w.title}</h2>
                {w.summary ? <div className="space-y-1">
                  <p id={'wire-text-' + w.id} dir="auto" className={`whitespace-pre-line wrap-anywhere text-sm leading-7 text-slate-700 ${isOpen ? '' : 'line-clamp-3'}`}>{w.summary}</p>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                    <button type="button" aria-expanded={isOpen} aria-controls={'wire-text-' + w.id}
                      className="min-h-11 rounded-lg px-2 font-semibold text-blue-800 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-600"
                      onClick={() => setExpanded(isOpen ? null : w.id)}>
                      {isOpen ? 'طي نص المادة' : 'معاينة نص المادة'}
                    </button>
                    {w.feedTextKind && <span>{w.feedTextKind === 'content' ? 'متن من الخلاصة' : 'ملخص من الخلاصة'}{w.feedTextTruncated && ' · مقتطف حتى ٤٠٠٠ حرف'}</span>}
                  </div>
                </div> : !w.manual && <p className="text-xs text-slate-600">وصل العنوان دون نص من المصدر.</p>}
                <div className={isClassic ? 'flex flex-wrap items-center gap-2 pt-1' : 'flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3'}>
                  {can('news.create') && (
                    <button
                      type="button"
                      onClick={() => onConvert(w)}
                      className="inline-flex items-center gap-1.5 min-h-11 sm:min-h-9 px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-2xs transition-colors"
                    >
                      <FilePlus2 className="w-3.5 h-3.5" />
                      تحرير خبر من المادة
                    </button>
                  )}
                  {canDraftStory && <button type="button" onClick={() => setStoryWire(w)}
                    className="min-h-11 rounded-xl border border-blue-200 px-3 text-xs font-bold text-blue-800">
                    أضف للقصة · نحو ٧٠ كلمة
                  </button>}
                  {canWrite && can('news.view') && (
                    <button type="button" onClick={() => setIdeaWireId(w.id)}
                      className="inline-flex min-h-11 sm:min-h-9 items-center rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50">
                      مراجعة فكرة متابعة
                    </button>
                  )}
                  <button
                    type="button"
                    aria-pressed={isHandledBy(w, currentUser.id)}
                    disabled={busy}
                    onClick={() =>
                      void act(async () => {
                        const done = !isHandledBy(w, currentUser.id);
                        toggleWireHandled(w.id);
                        await confirm('wires', w.id, done ? 'سُجّلت متابعتك للمادة' : 'أُلغيت علامة المتابعة');
                      })
                    }
                    className={`inline-flex items-center gap-1 min-h-11 sm:min-h-9 px-3 rounded-xl text-xs font-bold border disabled:opacity-50 ${
                      isHandledBy(w, currentUser.id) ? 'bg-emerald-700 border-emerald-700 text-white' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <Check className="w-3.5 h-3.5" />
                    تمت المتابعة
                  </button>
                  <button type="button" aria-expanded={panel?.wireId === w.id && panel.kind === 'send'} onClick={() => openPanel(w.id, 'send')} className="inline-flex items-center gap-1 min-h-11 sm:min-h-9 px-3 rounded-xl text-xs font-semibold text-slate-700 hover:bg-slate-50">
                    <Send className="w-3.5 h-3.5" />
                    إرسال لزميل
                  </button>
                  {canWorkWithCards && (
                    <button type="button" aria-expanded={panel?.wireId === w.id && panel.kind === 'card'} onClick={() => openPanel(w.id, 'card')} className="inline-flex items-center gap-1 min-h-11 sm:min-h-9 px-3 rounded-xl text-xs font-semibold text-slate-700 hover:bg-slate-50">
                      <ClipboardList className="w-3.5 h-3.5" />
                      إضافة إلى تكليف
                    </button>
                  )}
                  {w.link && (
                    <a
                      href={w.link}
                      target="_blank"
                      rel="noopener noreferrer nofollow"
                      className="inline-flex items-center gap-1 min-h-11 sm:min-h-9 px-3 py-1.5 text-xs text-slate-600 hover:text-blue-700 hover:bg-slate-50 rounded-xl"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      المصدر الأصلي
                    </a>
                  )}
                  {w.manual && (w.createdById === currentUser.id || canManageSources) && (
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={`حذف الرصد ${w.title.slice(0, 40)}`}
                      onClick={() =>
                        void act(async () => {
                          if (!(await confirmDialog('حذف مادة الرصد اليدوي؟'))) return;
                          deleteManualObservation(w.id);
                          await confirm('wires', w.id, 'حُذفت مادة الرصد');
                        })
                      }
                      className="inline-flex items-center gap-1 min-h-11 sm:min-h-9 px-2.5 rounded-xl text-xs text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                {panel?.wireId === w.id && (panel.kind !== 'card' || canWorkWithCards) && (
                  <div className="flex flex-col sm:flex-row gap-2 pt-2 border-t border-slate-100">
                    <UserNameSelect
                      aria-label={panel.kind === 'send' ? 'الزميل' : 'التكليف'}
                      value={panelTarget}
                      onChange={(e) => setPanelTarget(e.target.value)}
                      className={isClassic ? 'min-h-11 px-2 border border-slate-300 rounded-lg text-xs bg-white sm:w-56' : 'min-h-11 ps-3 pe-8 border border-slate-200 rounded-xl text-xs bg-slate-50/70 sm:w-56 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500'}
                    >
                      <option value="">{panel.kind === 'send' ? 'اختر الزميل…' : openCards.length ? 'اختر التكليف…' : 'لا تكليفات جارية'}</option>
                      {panel.kind === 'send'
                        ? colleagues.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.fullName}
                            </option>
                          ))
                        : openCards.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.title}
                            </option>
                          ))}
                    </UserNameSelect>
                    <input
                      aria-label="ملاحظة"
                      value={panelNote}
                      maxLength={500}
                      onChange={(e) => setPanelNote(e.target.value)}
                      placeholder={panel.kind === 'send' ? 'سطر للزميل (اختياري)' : 'لماذا تهم هذا التكليف (اختياري)'}
                      className="min-h-11 flex-1 px-3 border border-slate-200 rounded-xl text-xs"
                    />
                    <button type="button" disabled={!panelTarget || busy} onClick={() => void submitPanel(w)} className="min-h-11 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold disabled:opacity-50">
                      {panel.kind === 'send' ? 'إرسال' : 'إضافة'}
                    </button>
                  </div>
                )}
              </article>
            );
          };

          if (!groupSimilar) {
            return filtered.slice(0, limit).map(renderWireArticle);
          }

          return clusters.slice(0, limit).map((c) => {
            if (c.members.length === 1) return renderWireArticle(c.primary);
            const openSiblings = expandedCluster === c.key;
            const combinedSummary = [
              c.primary.summary,
              ...c.members.filter(m => m.id !== c.primary.id).map((m) => `[${sourceById.get(m.sourceId)?.name || m.sourceName}] ${m.title}${m.summary ? ': ' + m.summary : ''}`),
            ].filter(Boolean).join('\n\n').slice(0, 4000);
            return (
              <div
                key={c.key}
                className={isClassic
                  ? 'space-y-2 rounded-2xl border border-blue-200 bg-blue-50/40 p-3'
                  : 'space-y-3 rounded-2xl border border-blue-200/90 bg-blue-50/40 p-3.5 shadow-2xs'}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-bold text-blue-950">
                      تغطية مشتركة من {c.sourcesCount} مصادر · {c.members.length} برقيات
                    </span>
                    {c.agencies.map((agency) => (
                      <span
                        key={agency}
                        className={isClassic
                          ? 'rounded-md bg-white px-2 py-0.5 text-2xs font-semibold text-slate-700 border border-slate-200'
                          : 'rounded-full bg-white px-2.5 py-0.5 text-2xs font-semibold text-slate-700 border border-slate-200/90'}
                      >
                        {agency}
                      </span>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {can('news.create') && (
                      <button
                        type="button"
                        onClick={() => onConvert({ ...c.primary, summary: combinedSummary })}
                        className={isClassic
                          ? 'min-h-9 rounded-lg border border-blue-300 bg-white px-2.5 text-xs font-bold text-blue-800 hover:bg-blue-50'
                          : 'min-h-11 sm:min-h-9 rounded-xl border border-blue-200 bg-white px-3 text-xs font-bold text-blue-800 hover:bg-blue-50 shadow-2xs transition-colors'}
                      >
                        تحرير خبر مجمّع
                      </button>
                    )}
                    <button
                      type="button"
                      aria-expanded={openSiblings}
                      onClick={() => setExpandedCluster(openSiblings ? null : c.key)}
                      className={isClassic
                        ? 'min-h-9 rounded-lg px-2 text-xs font-semibold text-blue-800 hover:underline'
                        : 'min-h-11 sm:min-h-9 rounded-xl px-2.5 text-xs font-semibold text-blue-800 hover:underline'}
                    >
                      {openSiblings ? 'إخفاء البرقيات المرتبطة' : `عرض جميع البرقيات (${c.members.length - 1})`}
                    </button>
                  </div>
                </div>
                {renderWireArticle(c.primary)}
                {openSiblings && <div className={isClassic ? 'space-y-2 ps-4' : 'space-y-2 ps-2 sm:ps-4'}>{c.members.slice(1).map(renderWireArticle)}</div>}
              </div>
            );
          });
        })()}
        {(groupSimilar ? clusters.length : filtered.length) > limit && (
          <button
            type="button"
            onClick={() => setLimit((l) => l + PAGE)}
            className="w-full py-2.5 text-xs font-bold text-blue-700 hover:bg-blue-50 rounded-xl"
          >
            عرض المزيد ({(groupSimilar ? clusters.length : filtered.length) - limit})
          </button>
        )}
      </div>
      {storyWire && <WireStoryDraftModal key={storyWire.id} wire={storyWire} user={currentUser} onClose={() => setStoryWire(null)}
        onSaved={(target, storyId) => {
          setStoryWire(null);
          navigateTo.emit('/bulletins/' + encodeURIComponent(target) + '?story=' + encodeURIComponent(storyId));
        }} />}
      {ideaWireId && <WireEditorialIdeaModal key={ideaWireId} wireId={ideaWireId} userId={currentUser.id} onClose={() => setIdeaWireId(null)} />}
    </div>
  );
};

import { GregorianDateField } from '../common/GregorianDateReadback';
import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Search, FileText, Tv, Video, Users, CheckSquare, X, History, FilePlus2, ArrowUpLeft, ListVideo, ClipboardList, Pin, PinOff } from 'lucide-react';
import { ApiService, newsMatchUsesContent } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { withRequestDeadline } from '../../services/http';
import { NewsItem, Program, Episode, Guest, User } from '../../types';
import { statusLabel } from '../../shared/labels';
import { useLiveData } from '../../hooks/useLiveData';
import { useLauncherSourceSearch } from '../../hooks/useLauncherSourceSearch';
import { EXTENDED_LAUNCHER_SOURCES, type ExtendedLauncherSource } from '../../shared/taskLauncherSearch';
import { useTypedTaskSearch } from '../../hooks/useTypedTaskSearch';
import { useRecentTaskAccess } from '../../hooks/useRecentTaskAccess';
import { RbacService } from '../../services/rbacService';
import { canOpenDestination } from '../../services/navigationAccess';
import { clearRecent, loadRecent, recentScopeKey } from '../../services/recentItems';
import { currentRecentTitle } from '../../services/recentRecordAccess';
import { QUICK_SCREENS, SHORTCUT_LIMIT, type RecentEntry, type RecentKind, visibleRecent } from '../../shared/commandPalette';
import { NAV_SECTIONS, sectionOfScreen } from '../../shared/navigation';
import { useSectionOrder } from '../../hooks/useSectionOrder';
import { defaultLauncherFilters, launcherScope, matchesLauncherScope, type LauncherScope } from '../../shared/launcherScope';
import { stationsOf } from '../../shared/stations';
import { commandShortcutScopeKey, loadCommandShortcuts, saveCommandShortcuts } from '../../services/commandShortcuts';
import { matchesQuery, matchesRecordQuery } from '../../shared/search';
import { buildVocabulary, completeQuery, didYouMean, matchingRecentSearches, FEW_RESULTS } from '../../shared/arabicSearch';
import { bulletinKindName, BULLETIN_STATUSES } from '../../shared/bulletins';
import { cardKindName, CARD_STATUSES } from '../../shared/productionCards';
import { clearRecentSearches, loadRecentSearches, rememberSearch } from '../../services/recentSearches';
import { Highlight } from '../common/Highlight';
import { DidYouMean, SearchHints, type SearchHint } from '../common/SearchHints';
import { assignedWorkOnly } from '../../shared/assignedWork';
import { COLLECTIONS } from '../../shared/collections';
import type { MediaFolder } from '../../shared/mediaFolders';
import { countLabel } from '../../shared/arabicPlural';
import { trapTab } from '../../shared/focus';
import { PersonalKeyboardSettings } from './PersonalKeyboardSettings';

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectNews?: (id: string) => void;
  onSelectProgram?: (id: string) => void;
  onSelectEpisode?: (id: string) => void;
  onSelectGuest?: (id: string) => void;
  onSelectTask?: (id: string) => void;
  onNavigate?: (view: string) => void;
  /** Opens a record by its address ("/bulletins/<id>", "/cards/<id>"). */
  onOpenLink?: (path: string) => void;
  onQuickCreateNews?: () => void;
  newsList?: NewsItem[];
  programs?: Program[];
  episodes?: Episode[];
  guests?: Guest[];
  currentUser?: User;
  recentDatabaseId?: string | null;
  personalKeyboard?: React.ComponentProps<typeof PersonalKeyboardSettings>;
}

interface Result {
  key: string;
  group: string;
  icon: React.ElementType;
  title: string;
  meta?: string;
  badge?: string;
  news?: NewsItem;
  scope?: LauncherScope;
  screenNav?: string;
  open: () => void;
}

const RECENT_GROUP = 'فتح مؤخراً';
/** Screen names and their keywords also feed the suggestions. */
const QUICK_WORDS = QUICK_SCREENS.flatMap((s) => [s.label, s.keywords || '']);
const ACTIONS_GROUP = 'إجراءات سريعة';
const TASK_SEARCH_UNAVAILABLE = 'تعذّر التحقق من نتائج المهام.';
const SCREENS_GROUP = 'الشاشات';
const SHORTCUT_GROUP = 'اختصاراتي المثبّتة';
const KIND_LOOK: Record<RecentKind, { icon: React.ElementType; label: string }> = {
  news: { icon: FileText, label: 'خبر' },
  program: { icon: Tv, label: 'برنامج' },
  episode: { icon: Video, label: 'حلقة' },
  guest: { icon: Users, label: 'ضيف' },
  task: { icon: CheckSquare, label: 'مهمة' },
  bulletin: { icon: ListVideo, label: 'نشرة' },
  card: { icon: ClipboardList, label: 'تكليف' },
  story: { icon: FileText, label: 'تغطية' },
};
const RESULT_GROUPS = ['الأخبار', 'النشرات', 'التكليفات', 'البرامج', 'الحلقات', 'الضيوف', 'المهام', 'ملاحظاتي', 'مهامي الشخصية', 'الوسائط', 'مجلدات الوسائط'];
const EMPTY_SEARCH_HISTORY: string[] = [];
const RESULT_FORMS = { one: 'نتيجة واحدة', two: 'نتيجتان', few: 'نتائج', many: 'نتيجة' };

/**
 * Unified search (Ctrl+K) as an accessible dialog: a combobox with a listbox of results.
 * ↑/↓ move, Enter opens, Escape closes from anywhere inside, and focus stays in the dialog.
 * With an empty query it lists recently opened records, quick actions and screens; while typing,
 * matching screens and actions follow the record results.
 */
export const CommandPalette: React.FC<CommandPaletteProps> = ({
  isOpen,
  onClose,
  onSelectNews = () => {},
  onSelectProgram = () => {},
  onSelectEpisode = () => {},
  onSelectGuest = () => {},
  onSelectTask = () => {},
  onNavigate,
  onOpenLink,
  onQuickCreateNews,
  currentUser,
  recentDatabaseId = null,
  personalKeyboard,
}) => {
  const [query, setQuery] = useState('');
  // The box stays responsive while a large archive is searched: results follow the typing.
  const searchTerm = useDeferredValue(query);
  const [active, setActive] = useState(0);
  const [groupFilter, setGroupFilter] = useState('');
  const [filters, setFilters] = useState(defaultLauncherFilters);
  const [coverage, setCoverage] = useState<{ query: string; sources: { collection: string; hasMore: boolean }[] }>();
  const { order: sectionOrder } = useSectionOrder(currentUser);
  const [limit, setLimit] = useState(40);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const dataVersion = useLiveData(['news', 'programs', 'episodes', 'guests', 'tasks', 'bulletins', 'productionCards', 'personalNotes', 'personalTasks', 'media', 'mediaFolders', 'settings']);
  const userId = currentUser?.id || '';
  const recentKey = recentScopeKey({ userId, databaseId: recentDatabaseId });
  const [recent, setRecent] = useState<{ owner: string | null; entries: RecentEntry[] }>({ owner: null, entries: [] });
  useEffect(() => {
    if (!isOpen || !recentKey) return;
    const refresh = () => setRecent({ owner: recentKey, entries: loadRecent({ userId, databaseId: recentDatabaseId }) });
    refresh();
    const onStorage = (event: StorageEvent) => { if (event.key === recentKey || event.key === null) refresh(); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [isOpen, recentKey, recentDatabaseId, userId]);
  const [searchHistory, setSearchHistory] = useState<{ owner: string; terms: string[] } | null>(null);
  const shortcutKey = commandShortcutScopeKey({ userId, databaseId: recentDatabaseId });
  const [shortcuts, setShortcuts] = useState<{ owner: string | null; ids: string[] }>({ owner: null, ids: [] });
  const [shortcutNotice, setShortcutNotice] = useState('');
  const [showShortcutManager, setShowShortcutManager] = useState(false);
  const [managedNav, setManagedNav] = useState('');
  useEffect(() => {
    if (!isOpen) return;
    setShortcuts({ owner: shortcutKey, ids: loadCommandShortcuts({ userId, databaseId: recentDatabaseId }) });
    setShortcutNotice('');
    setShowShortcutManager(false);
    if (!shortcutKey) return;
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea !== localStorage || (event.key !== shortcutKey && event.key !== null)) return;
      setShortcuts({ owner: shortcutKey, ids: loadCommandShortcuts({ userId, databaseId: recentDatabaseId }) });
      setActive(0);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [isOpen, shortcutKey, userId, recentDatabaseId]);
  const hasQuery = !!searchTerm.trim();
  const historyScope = recentDatabaseId ? `global-v2:${JSON.stringify(recentDatabaseId)}` : null;
  const historyOwner = historyScope ? JSON.stringify([userId, historyScope]) : '';
  const recentSearches = searchHistory?.owner === historyOwner ? searchHistory.terms : EMPTY_SEARCH_HISTORY;
  const typedTasks = useTypedTaskSearch(
    isOpen && query.trim() === searchTerm.trim() && !!currentUser && RbacService.canOpenScreen(currentUser, 'tasks'),
    searchTerm.trim(), userId, recentDatabaseId,
  );
  const selectedSource = (Object.keys(EXTENDED_LAUNCHER_SOURCES) as ExtendedLauncherSource[])
    .find(source => EXTENDED_LAUNCHER_SOURCES[source].group === groupFilter);
  const catalogSearch = useLauncherSourceSearch(
    isOpen && onOpenLink && currentUser && query.trim() === searchTerm.trim() && selectedSource &&
      RbacService.canOpenScreen(currentUser, EXTENDED_LAUNCHER_SOURCES[selectedSource].screen) ? selectedSource : undefined,
    searchTerm.trim(), userId, recentDatabaseId,
  );
  const recentTasks = useRecentTaskAccess(isOpen && !hasQuery && !query.trim(), recent, recentKey, userId, recentDatabaseId);
  // The newsroom's own words, for suggestions and «هل تقصد»; built once per data change, on first use.
  const vocabulary = useMemo(
    () => (isOpen && hasQuery ? buildVocabulary([...ApiService.searchVocabularyTexts(), ...QUICK_WORDS]) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isOpen, hasQuery, dataVersion]
  );

  useEffect(() => {
    if (!isOpen || !searchTerm.trim()) return;
    const controller = new AbortController();
    setCoverage(undefined);
    const timer = window.setTimeout(() => {
      void withRequestDeadline(4_000, signal => dataStore.prefetchLauncherCatalog(searchTerm, signal), controller.signal)
        .catch(() => undefined).then(sources => {
          if (!controller.signal.aborted) setCoverage({ query: searchTerm, sources: sources ?? [] });
        });
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [isOpen, searchTerm, userId, recentDatabaseId]);

  React.useLayoutEffect(() => {
    if (!isOpen) return;
    openerRef.current = document.activeElement as HTMLElement | null;
    inputRef.current?.focus();
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && !document.querySelector('[role=alertdialog]')) { event.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', escape, true);
    return () => {
      window.removeEventListener('keydown', escape, true);
      openerRef.current?.focus?.();
    };
  }, [isOpen]);

  useEffect(() => {
    // Unprovenanced legacy free-text history may contain formerly allowed task titles.
    setSearchHistory(isOpen && historyScope ? { owner: historyOwner, terms: loadRecentSearches(userId, historyScope) } : null);
  }, [isOpen, userId, historyScope, historyOwner]);

  const results: Result[] = useMemo(() => {
    const openLink = onOpenLink || (() => {});
    const openers: Record<RecentKind, (id: string) => void> = {
      news: onSelectNews, program: onSelectProgram, episode: onSelectEpisode, guest: onSelectGuest, task: onSelectTask,
      bulletin: (id) => openLink(`/bulletins/${encodeURIComponent(id)}`), card: (id) => openLink(`/cards/${encodeURIComponent(id)}`),
      story: (id) => openLink(`/stories/${encodeURIComponent(id)}`),
    };
    const pick = (kind: RecentKind, id: string) => () => {
      if (kind !== 'task' && userId && historyScope && searchTerm.trim()) rememberSearch(userId, historyScope, searchTerm);
      openers[kind](id);
      onClose();
    };
    const run = (fn: () => void) => () => {
      fn();
      onClose();
    };
    const can = (permission: string) => !currentUser || RbacService.hasPermission(currentUser, permission);
    const actions: Result[] = [];
    if (onQuickCreateNews && can('news.create') && (!currentUser || RbacService.canOpenScreen(currentUser, 'news')) && matchesQuery(searchTerm, 'خبر جديد', 'انشاء كتابة مسودة')) {
      actions.push({ key: 'a-new-news', group: ACTIONS_GROUP, icon: FilePlus2, title: 'خبر جديد', meta: 'فتح محرر الخبر على مسودة فارغة', open: run(onQuickCreateNews) });
    }
    const canOpen = (nav: string) => canOpenDestination(currentUser, nav);
    if (onOpenLink) {
      if (currentUser && canOpen('work-log') && can('tasks.view') && matchesQuery(searchTerm, 'إنشاء سجل عمل', 'إضافة إنجاز تسجيل إنجاز جديد')) actions.push({ key: 'a-new-work-log', group: ACTIONS_GROUP, icon: FilePlus2, title: 'إنشاء سجل عمل', meta: 'إضافة إنجاز إلى الدفعة', open: run(() => onOpenLink('/work-log/new')) });
      if (canOpen('personal-tasks') && matchesQuery(searchTerm, 'مهمة شخصية جديدة', 'انشاء تذكير')) actions.push({ key: 'a-personal-task', group: ACTIONS_GROUP, icon: FilePlus2, title: 'مهمة شخصية جديدة', open: run(() => onOpenLink('/personal-tasks/new')) });
      if (canOpen('tasks') && currentUser && !assignedWorkOnly(permission => RbacService.hasPermission(currentUser, permission)) && (RbacService.hasPermission(currentUser, 'tasks.create_assign') || RbacService.leadsDepartment(currentUser)) && matchesQuery(searchTerm, 'مهمة عمل جديدة', 'انشاء إسناد تكليف')) actions.push({ key: 'a-new-task', group: ACTIONS_GROUP, icon: FilePlus2, title: 'مهمة عمل جديدة', open: run(() => onOpenLink('/tasks/new')) });
      if (canOpen('work-calendar') && matchesQuery(searchTerm, 'تقويم العمل', 'موعد يوم أسبوع شهر')) actions.push({ key: 'a-calendar', group: ACTIONS_GROUP, icon: CheckSquare, title: 'فتح تقويم العمل', open: run(() => onOpenLink('/work-calendar')) });
    }
    const allowedScreens = onNavigate
      ? QUICK_SCREENS.filter(screen => canOpen(screen.nav) && matchesRecordQuery(searchTerm, screen.nav, screen.label, screen.keywords))
      : [];
    const screenById = new Map(allowedScreens.map(screen => [screen.nav, screen]));
    const shortcutIds = shortcutKey && shortcuts.owner === shortcutKey && !searchTerm.trim() ? shortcuts.ids : [];
    const screens: Result[] = [];
    const addScreen = (nav: string, group: string, icon: React.ElementType = ArrowUpLeft) => {
      const screen = screenById.get(nav);
      if (!screen) return;
      screens.push({ key: `s-${nav}`, screenNav: nav, group, icon, title: screen.label, open: run(() => { onNavigate?.(nav); }) });
      screenById.delete(nav);
    };
    shortcutIds.forEach(nav => addScreen(nav, SHORTCUT_GROUP, Pin));
    for (const section of sectionOrder) {
      // Reuse rail categories and order, not a second permission or navigation list.
      NAV_SECTIONS[section].items.forEach(nav => addScreen(nav, NAV_SECTIONS[section].label));
      for (const nav of screenById.keys()) if (sectionOfScreen(nav) === section) addScreen(nav, NAV_SECTIONS[section].label);
    }
    for (const nav of screenById.keys()) addScreen(nav, SCREENS_GROUP);

    if (!searchTerm.trim()) {
      const recentResults = visibleRecent(recent.owner === recentKey ? recent.entries : [], entry => {
        const title = currentRecentTitle(entry, currentUser, recentDatabaseId);
        return entry.kind !== 'task' || recentTasks.titles.get(entry.id) === title ? title : null;
      }).map((entry): Result => {
        const look = KIND_LOOK[entry.kind];
        return { key: `r-${entry.kind}-${entry.id}`, group: RECENT_GROUP, icon: History, title: entry.title, meta: look.label, open: () => {
          // A permission change can arrive while the launcher is open.
          const currentTitle = () => currentRecentTitle(entry, currentUser, recentDatabaseId);
          if (entry.kind === 'task') {
            recentTasks.open(entry.id, title => {
              if (title !== entry.title || title !== currentTitle()) return false;
              pick(entry.kind, entry.id)();
              return true;
            });
          } else if (currentTitle() !== null) pick(entry.kind, entry.id)();
        } };
      });
      return [...screens.filter(result => result.group === SHORTCUT_GROUP), ...recentResults, ...actions, ...screens.filter(result => result.group !== SHORTCUT_GROUP)];
    }

    const r = ApiService.globalSearch(searchTerm, { includeTasks: false });
    const canScreen = (nav: string) => !!onOpenLink && (!currentUser || canOpenDestination(currentUser, nav));
    const bulletins = canScreen('bulletins') ? r.bulletins : [];
    const cards = canScreen('cards') ? r.cards : [];
    const extra: Result[] = [];
    const matchingMedia = onOpenLink && canOpen('media') ? ApiService.getMedia().filter(asset =>
      matchesRecordQuery(searchTerm, asset.id, asset.title, asset.fileName, asset.description, ...(asset.tags || []))) : [];
    if (onOpenLink && currentUser) {
      if (canOpen('personal-notes')) for (const note of ApiService.getPersonalNotes()) if (note.ownerId === currentUser.id && matchesQuery(searchTerm, note.title, note.body)) extra.push({ scope: launcherScope(note), key: `note-${note.id}`, group: 'ملاحظاتي', icon: FileText, title: note.title, meta: note.body.slice(0, 150), open: run(() => onOpenLink(`/personal-notes/${encodeURIComponent(note.id)}`)) });
      if (canOpen('personal-tasks')) for (const task of ApiService.getPersonalTasks()) if (task.ownerId === currentUser.id && matchesQuery(searchTerm, task.title, task.notes)) extra.push({ scope: launcherScope(task), key: `pt-${task.id}`, group: 'مهامي الشخصية', icon: CheckSquare, title: task.title, meta: task.notes.slice(0, 150), open: run(() => onOpenLink(`/personal-tasks/${encodeURIComponent(task.id)}`)) });
      if (canOpen('media')) {
        for (const asset of matchingMedia) extra.push({ scope: launcherScope(asset), key: `media-${asset.id}`, group: 'الوسائط', icon: Video, title: asset.title || asset.fileName, meta: asset.description, open: run(() => onOpenLink(`/media/${encodeURIComponent(asset.id)}`)) });
        for (const folder of dataStore.get<MediaFolder[]>(COLLECTIONS.mediaFolders.storageKey, [])) if (!folder.deletedAt && matchesQuery(searchTerm, folder.name)) extra.push({ key: `folder-${folder.id}`, group: 'مجلدات الوسائط', icon: ClipboardList, title: folder.name, open: run(() => onOpenLink(`/media/${encodeURIComponent(`folder:${folder.id}`)}`)) });
      }
    }
    if (selectedSource && catalogSearch.hits && onOpenLink) {
      const source = EXTENDED_LAUNCHER_SOURCES[selectedSource];
      const existing = new Set((selectedSource === 'bulletins' ? bulletins : selectedSource === 'productionCards'
        ? cards : matchingMedia).map(record => record.id));
      const icon = selectedSource === 'bulletins' ? ListVideo : selectedSource === 'productionCards' ? ClipboardList : Video;
      for (const hit of catalogSearch.hits) {
        if (existing.has(hit.id)) continue;
        extra.push({
          key: `older-${selectedSource}-${hit.id}`, group: source.group, title: hit.title, icon,
          open: run(() => onOpenLink(`/${source.screen}/${encodeURIComponent(hit.id)}`)),
        });
      }
    }
    return [
      ...(canOpen('news') ? r.news : []).map((n) => ({ scope: launcherScope(n), key: `n-${n.id}`, group: 'الأخبار', icon: FileText, title: n.title, meta: n.summary, badge: statusLabel(n.status, 'news'), news: n, open: pick('news', n.id) })),
      ...bulletins.map((b) => ({ scope: launcherScope(b), key: `b-${b.id}`, group: 'النشرات', icon: ListVideo, title: b.title, meta: [bulletinKindName(b.kind, ApiService.getSettings()), `${b.date} ${b.startTime}`, b.editorName && `المحرر: ${b.editorName}`].filter(Boolean).join(' · '), badge: BULLETIN_STATUSES.find((x) => x.id === b.status)?.name, open: pick('bulletin', b.id) })),
      ...cards.map((c) => ({ scope: launcherScope(c), key: `c-${c.id}`, group: 'التكليفات', icon: ClipboardList, title: c.title, meta: [cardKindName(c.kind, ApiService.getSettings().cardKinds), c.ownerName && `المسؤول: ${c.ownerName}`, c.brief].filter(Boolean).join(' · '), badge: CARD_STATUSES.find((x) => x.id === c.status)?.name, open: pick('card', c.id) })),
      ...(canOpen('programs') ? r.programs : []).map((p) => ({ scope: launcherScope(p), key: `p-${p.id}`, group: 'البرامج', icon: Tv, title: p.name, meta: [p.presenterName && `تقديم: ${p.presenterName}`, p.producerName && `إنتاج: ${p.producerName}`].filter(Boolean).join(' · '), open: pick('program', p.id) })),
      ...(canOpen('episodes') ? r.episodes : []).map((e) => ({ scope: launcherScope(e), key: `e-${e.id}`, group: 'الحلقات', icon: Video, title: e.title, meta: `${e.programName} · حلقة ${e.episodeNumber} · ${e.broadcastDate || ''}`, badge: statusLabel(e.status, 'episode'), open: pick('episode', e.id) })),
      ...(canOpen('guests') ? r.guests : []).map((g) => ({ scope: launcherScope(g), key: `g-${g.id}`, group: 'الضيوف', icon: Users, title: g.fullName, meta: [g.jobTitle, g.organization].filter(Boolean).join(' — '), open: pick('guest', g.id) })),
      ...typedTasks.hits.map(t => ({ scope: launcherScope(t), key: `t-${t.id}`, group: 'المهام', icon: CheckSquare, title: t.title,
        meta: t.assignee ? `المسند إليه: ${t.assignee}` : 'غير مسندة', badge: statusLabel(t.status, 'task'),
        open: () => typedTasks.open(t, pick('task', t.id)),
      })),
      ...extra,
      ...actions,
      ...screens,
    ];
  }, [sectionOrder, searchTerm, dataVersion, catalogSearch.hits, selectedSource, recent, recentKey, recentDatabaseId, recentTasks, typedTasks, historyScope, shortcuts, shortcutKey, userId, currentUser, onClose, onNavigate, onOpenLink, onQuickCreateNews, onSelectNews, onSelectProgram, onSelectEpisode, onSelectGuest, onSelectTask]);

  const recordCount = results.filter((r) => !r.screenNav && RESULT_GROUPS.includes(r.group)).length;
  // «هل تقصد»: only when the records found are few, and only when the correction finds more.
  const correction = useMemo(() => {
    if (!vocabulary || !hasQuery || recordCount > FEW_RESULTS) return null;
    const fixed = didYouMean(searchTerm, vocabulary);
    if (!fixed) return null;
    const r = ApiService.globalSearch(fixed, { includeTasks: false });
    const found = r.news.length + r.programs.length + r.episodes.length + r.guests.length + r.bulletins.length + r.cards.length;
    return found > recordCount ? fixed : null;
  }, [vocabulary, hasQuery, recordCount, searchTerm]);
  const hints: SearchHint[] = useMemo(() => {
    if (!isOpen) return [];
    const past = matchingRecentSearches(recentSearches, query, hasQuery ? 2 : 5).map((q): SearchHint => ({ query: q, kind: 'recent' }));
    const next = vocabulary && query.trim() ? completeQuery(query, vocabulary, 5).map((c): SearchHint => ({ query: c.query, label: c.word, kind: 'completion' })) : [];
    return [...next.filter((c) => !past.some((p) => p.query === c.query)), ...past];
  }, [isOpen, recentSearches, query, hasQuery, vocabulary]);
  const pickQuery = (q: string) => {
    setQuery(q);
    inputRef.current?.focus();
  };

  const searchUpdating = query.trim() !== searchTerm.trim();
  const searchingRecords = hasQuery && groupFilter !== SCREENS_GROUP && !searchUpdating;
  const useFilters = searchingRecords && Object.values(filters).some(Boolean);
  const scoped = searchUpdating ? [] : results.filter(r => !groupFilter || (groupFilter === SCREENS_GROUP ? !!r.screenNav : !r.screenNav && r.group === groupFilter));
  const filteredResults = useFilters ? scoped.filter(result => matchesLauncherScope(result.scope, filters)) : scoped;
  const stationNames = new Map(searchingRecords ? stationsOf(ApiService.getSettings()).map(station => [station.id, station.name]) : []);
  const stationIds = [...new Set(scoped.flatMap(result => result.scope?.station ? [result.scope.station] : []))];
  const owners = [...new Set(scoped.flatMap(result => result.scope?.owner ? [result.scope.owner] : []))].sort((a, b) => a.localeCompare(b, 'ar'));
  const visibleResults = filteredResults.slice(0, limit);
  const showsTaskResults = !groupFilter || groupFilter === 'المهام';
  const taskSearchPending = showsTaskResults && typedTasks.pending;
  const taskSearchUnavailable = !searchUpdating && showsTaskResults && typedTasks.unavailable;
  const selectedScreen = visibleResults[active];
  const pinOptions = showShortcutManager && currentUser ? QUICK_SCREENS
    .filter(screen => canOpenDestination(currentUser, screen.nav)) : [];
  const managedScreen = pinOptions.find(screen => screen.nav === managedNav) || pinOptions[0];
  const shortcutIds = shortcutKey && shortcuts.owner === shortcutKey ? shortcuts.ids : [];
  const pinned = !!managedScreen && shortcutIds.includes(managedScreen.nav);
  const persistShortcuts = (ids: string[], notice: string) => {
    if (!shortcutKey || !saveCommandShortcuts({ userId, databaseId: recentDatabaseId }, ids)) {
      setShortcutNotice('تعذّر حفظ الاختصارات في هذا المتصفح.');
      return false;
    }
    setShortcuts({ owner: shortcutKey, ids });
    setShortcutNotice(notice);
    setActive(0);
    return true;
  };
  const toggleShortcut = () => {
    if (!managedScreen || !shortcutKey || !currentUser || !canOpenDestination(currentUser, managedScreen.nav)) return;
    const nav = managedScreen.nav;
    // Recheck the current device data: another tab could have edited the set.
    const allowedIds = loadCommandShortcuts({ userId, databaseId: recentDatabaseId })
      .filter(id => canOpenDestination(currentUser, id));
    const pinnedNow = allowedIds.includes(nav);
    if (!pinnedNow && allowedIds.length >= SHORTCUT_LIMIT) {
      setShortcutNotice(`يمكن تثبيت ${SHORTCUT_LIMIT} شاشات. أزل تثبيت إحدى الشاشات أولًا.`);
      return;
    }
    const ids = pinnedNow ? allowedIds.filter(id => id !== nav) : [...allowedIds, nav];
    persistShortcuts(ids, pinnedNow ? `أُزيل تثبيت «${managedScreen.label}».` : `ثُبّتت «${managedScreen.label}».`);
  };
  const restoreDefaultShortcuts = () => {
    if (persistShortcuts([], 'استُعيدت اختصارات البحث الافتراضية.')) inputRef.current?.focus({ preventScroll: true });
  };
  useEffect(() => { setActive(0); setLimit(40); }, [query, dataVersion, groupFilter, filters]);
  useEffect(() => { if (!hasQuery) setFilters(defaultLauncherFilters); }, [hasQuery]);
  useEffect(() => {
    document.getElementById(`cmdk-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  if (!isOpen) return null;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      if (e.defaultPrevented || e.nativeEvent.isComposing || document.querySelector('[role=alertdialog]')) return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === 'ArrowDown' && e.target === inputRef.current) {
      e.preventDefault();
      setActive((i) => (visibleResults.length ? (i + 1) % visibleResults.length : 0));
    } else if (e.key === 'ArrowUp' && e.target === inputRef.current) {
      e.preventDefault();
      setActive((i) => (visibleResults.length ? (i - 1 + visibleResults.length) % visibleResults.length : 0));
    } else if (e.key === 'Enter' && visibleResults[active] && e.target === inputRef.current) {
      e.preventDefault();
      visibleResults[active].open();
    } else if (e.key === 'Tab' && dialogRef.current) {
      trapTab(e.nativeEvent, dialogRef.current);
    }
  };

  const recentGroupVisible = visibleResults.some(result => result.group === RECENT_GROUP);
  let lastGroup = '';
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-4 sm:pt-20 p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="fixed inset-0" onClick={onClose} aria-hidden />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="البحث الموحد"
        onKeyDown={onKeyDown}
        className="relative w-full max-w-2xl bg-white rounded-lg shadow-2xl border border-slate-200 overflow-hidden text-start flex flex-col max-h-[calc(100dvh-2rem)] sm:max-h-[75vh]"
      >
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-y-2 px-4 py-2.5 border-b border-slate-200 bg-slate-50/50">
          <Search className="w-5 h-5 text-slate-500 shrink-0 me-3" aria-hidden />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={visibleResults.length > 0}
            aria-controls={visibleResults.length ? "cmdk-results" : undefined}
            aria-activedescendant={visibleResults[active] ? `cmdk-${active}` : undefined}
            aria-autocomplete="list"
            aria-label="بحث في الأخبار والبرامج والحلقات والضيوف والمهام"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="بحث فوري في الأخبار، البرامج، الحلقات، الضيوف، والمهام…"
            className="input-bare flex-1 min-w-0 min-h-11 px-1 bg-transparent text-slate-800 text-sm focus:outline-hidden placeholder:text-slate-500"
          />
          <select aria-label="نوع نتائج البحث" value={groupFilter} onChange={e => setGroupFilter(e.target.value)} className="order-last sm:order-none w-full sm:w-auto min-h-11 sm:min-h-9 sm:ms-2 bg-white border border-slate-200 rounded-lg px-2.5 text-xs font-semibold text-slate-700">
            <option value="">كل الأنواع</option>
            {[...RESULT_GROUPS.filter((g) => (g !== 'النشرات' && g !== 'التكليفات') || (onOpenLink && (!currentUser || RbacService.canOpenScreen(currentUser, g === 'النشرات' ? 'bulletins' : 'cards')))), SCREENS_GROUP].map(group => <option key={group} value={group}>{group}</option>)}
          </select>
          {query && (
            <button type="button" onClick={() => { setQuery(''); inputRef.current?.focus(); }} aria-label="مسح البحث" title="مسح البحث" className="w-11 h-11 shrink-0 flex items-center justify-center text-slate-500 hover:bg-slate-100 rounded-md">
              <X className="w-4 h-4" />
            </button>
          )}
          <button type="button" onClick={onClose} aria-label="إغلاق البحث" title="إغلاق البحث" className="w-11 h-11 shrink-0 flex items-center justify-center text-slate-500 hover:bg-slate-100 rounded-md ms-1">
            <X className="w-5 h-5" />
          </button>
        </div>

        {searchingRecords && <details className="border-b border-slate-100 px-4 py-1 text-xs text-slate-700">
          <summary className="cursor-pointer py-2 font-semibold">تصفية النتائج وتغطية المصادر{useFilters ? ' · تصفية نشطة' : ''}</summary>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <label>المحطة<select value={filters.station} onChange={event => setFilters({ ...filters, station: event.target.value })} className="block min-h-11 w-full rounded-md border">
              <option value="">كل المحطات</option>
              {stationIds.map(id => <option key={id} value={id}>{stationNames.get(id) || id}</option>)}
            </select></label>
            <label>المسؤول<select value={filters.owner} onChange={event => setFilters({ ...filters, owner: event.target.value })} className="block min-h-11 w-full rounded-md border">
              <option value="">كل المسؤولين</option>
              {owners.map(name => <option key={name}>{name}</option>)}
            </select></label>
            <label>من تاريخ<GregorianDateField type="date" value={filters.from} onChange={event => setFilters({ ...filters, from: event.target.value })} className="block min-h-11 w-full rounded-md border" /></label>
            <label>إلى تاريخ<GregorianDateField type="date" value={filters.to} onChange={event => setFilters({ ...filters, to: event.target.value })} className="block min-h-11 w-full rounded-md border" /></label>
          </div>
          <p className="my-2">تُطبّق التصفية على السجلات ذات البيانات المعروفة. الفترة تخص الحدث أو البث، ثم آخر تعديل عند غياب الموعد.</p>
          <p>البيانات المحلية · ضمن السجلات المحمّلة فقط</p>
          {currentUser && [['episodes', 'الحلقات'], ['guests', 'الضيوف']].map(([screen, label]) => {
            if (!RbacService.canOpenScreen(currentUser, screen) || (groupFilter && groupFilter !== label)) return null;
            const source = coverage?.sources.find(item => item.collection === screen);
            return <p key={screen}>{label} · {searchTerm.trim().length < 2 ? 'بحث محلي فقط'
              : coverage?.query !== searchTerm ? 'جارٍ البحث' : !source ? 'تعذّر التحقق من المصدر'
                : source.hasMore ? 'نتائج جزئية' : 'اكتمل بحث المصدر'}</p>;
          })}
          {showsTaskResults && currentUser && RbacService.canOpenScreen(currentUser, 'tasks') &&
            <p>المهام · {taskSearchPending ? 'جارٍ التحقق' : taskSearchUnavailable ? 'تعذّر التحقق' : 'ضمن النتائج المتاحة'}</p>}
          {selectedSource && <p>{groupFilter} · {catalogSearch.pending ? 'جارٍ البحث' : catalogSearch.unavailable ? 'تعذّر التحقق'
            : catalogSearch.incomplete ? 'نتائج جزئية' : catalogSearch.hits ? 'اكتمل بحث المصدر' : 'بحث محلي فقط'}</p>}
          {useFilters && <button type="button" onClick={() => setFilters(defaultLauncherFilters)} className="min-h-11 font-semibold text-blue-700">مسح التصفية</button>}
        </details>}

        {(hints.length > 0 || (correction && visibleResults.length > 0)) && (
          <div className="px-4 py-2 border-b border-slate-100 space-y-1">
            {correction && visibleResults.length > 0 && <DidYouMean suggestion={correction} onPick={pickQuery} />}
            <SearchHints
              hints={hints}
              onPick={pickQuery}
              inputRef={inputRef}
              onClearRecent={!hasQuery ? () => { if (historyScope) clearRecentSearches(userId, historyScope); setSearchHistory(null); inputRef.current?.focus(); } : undefined}
            />
          </div>
        )}
        {recentGroupVisible && (
          <div className="flex shrink-0 justify-end border-b border-slate-100 px-4">
            <button type="button" onClick={() => {
              clearRecent({ userId, databaseId: recentDatabaseId });
              setRecent({ owner: recentKey, entries: [] });
              setActive(0);
              inputRef.current?.focus({ preventScroll: true });
            }} className="min-h-11 min-w-11 rounded-md px-2 text-xs font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-600">
              مسح السجل
            </button>
          </div>
        )}
        <div className="p-2 overflow-y-auto overscroll-contain min-h-0 flex-1">
          {!query.trim() && userId && !recentGroupVisible && (
            <p role="status" className="px-2 pb-2 text-2xs text-slate-600">
              {!recentKey || recent.owner !== recentKey || recentTasks.checking ? 'جارٍ التحقق من السجلات الأخيرة…' : 'لا توجد سجلات مفتوحة حديثًا في هذه المساحة.'}
            </p>
          )}
          {taskSearchUnavailable && (
            <div className="mx-2 mb-2 flex flex-wrap items-center justify-between gap-x-3 rounded-md bg-slate-50 px-3 py-1">
              <p role="status" className="text-sm text-slate-700">{TASK_SEARCH_UNAVAILABLE}</p>
              <button
                type="button"
                className="min-h-11 rounded-md px-2 text-sm font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-600"
                onClick={() => {
                  typedTasks.retry();
                  inputRef.current?.focus({ preventScroll: true });
                }}
              >
                إعادة محاولة بحث المهام
              </button>
            </div>
          )}
          {selectedSource && (catalogSearch.unavailable || catalogSearch.incomplete) && (
            <p role="status" className="mx-2 mb-2 rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-700">
              {catalogSearch.unavailable ? 'تعذّر التحقق من نتائج المصدر.' : 'عُرض جزء من نتائج المصدر. ضيّق عبارة البحث للمزيد.'}
            </p>
          )}
          {searchUpdating ? (
            <p role="status" className="p-8 text-center text-sm text-slate-600">جارٍ تحديث النتائج…</p>
          ) : !query.trim() && visibleResults.length === 0 ? (
            <p className="p-8 text-center text-slate-500 text-xs">اكتب كلمة للبحث في المنظومة الإخبارية كلها</p>
          ) : visibleResults.length === 0 && (taskSearchUnavailable || catalogSearch.unavailable || catalogSearch.incomplete) ? null : visibleResults.length === 0 ? (
            <div className="p-8 text-center text-slate-500 text-sm" role="status">
              {catalogSearch.pending ? 'جارٍ البحث في المصدر…' : taskSearchPending ? 'جارٍ التحقق من نتائج المهام…' : `لا نتائج لـ«${query.trim()}»`}
              <DidYouMean suggestion={correction} onPick={pickQuery} className="mt-2" />
              {groupFilter && <button type="button" onClick={() => { setGroupFilter(''); inputRef.current?.focus(); }} className="block mx-auto mt-3 min-h-11 text-blue-600 font-semibold">البحث في كل الأنواع</button>}
            </div>
          ) : (
            <ul id="cmdk-results" role="listbox" aria-label="نتائج البحث" className="space-y-0.5">
              {visibleResults.map((r, i) => {
                const header = r.group !== lastGroup ? r.group : null;
                lastGroup = r.group;
                const Icon = r.icon;
                const contentMatch = r.news && newsMatchUsesContent(r.news, searchTerm);
                return (
                  <React.Fragment key={r.key}>
                    {header && (
                      <li role="presentation" className="text-2xs font-bold text-slate-500 mt-2 mb-1 px-2 flex items-center justify-between gap-2">
                        <span>{header}</span>
                      </li>
                    )}
                    <li
                      id={`cmdk-${i}`}
                      role="option"
                      aria-selected={i === active}
                      onMouseEnter={() => setActive(i)}
                      onClick={r.open}
                      className={`px-3 py-2 min-h-11 rounded-lg cursor-pointer flex items-center gap-3 ${i === active ? 'bg-blue-50 ring-1 ring-blue-200' : 'hover:bg-slate-50'}`}
                    >
                      <Icon className={`w-4 h-4 shrink-0 ${i === active ? 'text-blue-600' : 'text-slate-500'}`} aria-hidden />
                      <span className="truncate flex-1 min-w-0">
                        <span className="text-sm font-semibold text-slate-800 block truncate" title={r.title}><Highlight text={r.title} query={searchTerm} /></span>
                        {r.scope?.station && <span className="block truncate text-xs text-slate-600">{stationNames.get(r.scope.station) || r.scope.station}</span>}
                        {(contentMatch || r.meta) && (
                          <span className="text-2xs text-slate-600 block truncate">
                            {contentMatch && <span className="font-semibold">مطابقة في نص الخبر{r.meta ? ' · ' : ''}</span>}
                            {r.meta && <Highlight text={r.meta} query={searchTerm} />}
                          </span>
                        )}
                      </span>
                      {r.badge && <span className="text-2xs px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 font-medium shrink-0">{r.badge}</span>}
                    </li>
                  </React.Fragment>
                );
              })}
            </ul>
          )}
        </div>

        {visibleResults.length < filteredResults.length && (
          <button type="button" onClick={() => {
            setLimit(current => current + 40);
            inputRef.current?.focus({ preventScroll: true });
          }} className="min-h-11 px-4 py-2 text-sm font-semibold text-blue-700 border-t border-slate-200 hover:bg-blue-50">
            عرض المزيد من النتائج ({filteredResults.length - visibleResults.length})
          </button>
        )}
        {shortcutKey && onNavigate && (
          <div className="px-2 border-t border-slate-100">
            <button type="button" aria-expanded={showShortcutManager} aria-controls="cmdk-shortcuts" className="min-h-11 px-2 rounded-md text-sm text-start font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-600" onClick={() => {
              if (!showShortcutManager) setManagedNav(selectedScreen?.screenNav || shortcutIds[0] || '');
              setShowShortcutManager(open => !open);
              setShortcutNotice('');
            }}>إدارة الاختصارات</button>
            <div id="cmdk-shortcuts" hidden={!showShortcutManager} className="pb-2">
              {managedScreen && <div className="flex flex-wrap items-end gap-2 px-2">
                <label className="grid flex-1 min-w-40 gap-1 text-xs font-semibold text-slate-700">الشاشة
                  <select value={managedScreen.nav} onChange={event => { setManagedNav(event.target.value); setShortcutNotice(''); }} className="min-h-11 w-full min-w-0 px-2 rounded-lg border border-slate-200 bg-white">
                    {pinOptions.map(screen => <option key={screen.nav} value={screen.nav}>{screen.label}</option>)}
                  </select>
                </label>
                <button type="button" onClick={toggleShortcut} className="min-h-11 px-2 max-w-full inline-flex items-center gap-2 rounded-md text-sm text-start font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-600">
                  {pinned ? <PinOff className="w-4 h-4 shrink-0" aria-hidden /> : <Pin className="w-4 h-4 shrink-0" aria-hidden />}
                  {pinned ? `إزالة تثبيت «${managedScreen.label}»` : `تثبيت «${managedScreen.label}»`}
                </button>
              </div>}
              <button type="button" onClick={restoreDefaultShortcuts} disabled={!shortcutIds.length}
                className="ms-2 mt-1 min-h-11 rounded-md px-2 text-start text-sm font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:text-slate-500 disabled:hover:bg-transparent">
                استعادة اختصاراتي الافتراضية
              </button>
              {showShortcutManager && personalKeyboard && <PersonalKeyboardSettings key={shortcutKey} {...personalKeyboard} />}
            </div>
          </div>
        )}
        <div className="p-3 bg-slate-50 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-2xs text-slate-500">
          <span className="hidden sm:inline">{query.trim() ? '↑↓ للتنقل · Enter للفتح · Esc للإغلاق' : 'اكتب للبحث، أو اختر من الوصول السريع بالأسهم وEnter'}</span>
          <span role="status">{shortcutNotice}</span>
          <span aria-live="polite">{query.trim() && (visibleResults.length > 0 || (!taskSearchPending && !taskSearchUnavailable))
            ? `${visibleResults.length} من ${countLabel(filteredResults.length, RESULT_FORMS)}` : ''}</span>
        </div>
      </div>
    </div>
  );
};

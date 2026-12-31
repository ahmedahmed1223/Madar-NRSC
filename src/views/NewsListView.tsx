import { SelectionCheckbox } from '../components/common/SelectionCheckbox';
import { useConfirmedStatusMotion } from '../components/common/useConfirmedStatusMotion';
import { keepAssistantClear } from '../components/aiWorkspace/useLauncherClearance';
import { TableColumnFilter } from '../components/common/TableColumnFilter';
import { SizedTable, TableSizeGrip } from '../components/common/SizedTable';
import { SavedNewsFilters } from '../components/news/SavedNewsFilters';
import { ListViewSharing } from '../components/common/ListViewSharing';
import { NewsListFilterControls, newsPriorityFilterOptions } from '../components/news/NewsListFilterControls';
import { selectReviewDeadlines, submittedForReview, reviewDeadlineLabel, reviewBroadcastVisibility } from '../shared/reviewDeadlines';
import { useLiveData } from '../hooks/useLiveData';
import { appLocale, zoneOptions } from '../shared/dateFormat';
import { notify } from '../services/notify';
import { navigateTo } from '../services/uiEvents';
import { useNewsListPreferences } from '../hooks/useNewsListPreferences';
import { useWorkContext } from '../hooks/useWorkContext';
import { workContextPage, type WorkContext } from '../shared/workContext';
import { NEWS_COLUMNS, sanitizeNewsListPreferences } from '../shared/newsListPreferences';
import { categoryBranchIds, categoryTree, resolveCategoryId } from '../shared/newsCategories';
import { filterNewsList } from '../shared/newsListQuery';
import { canFocus } from '../shared/focus';
import { confirmDialog } from '../services/dialogs';
import { attributionIncomplete, NewsAttribution } from '../components/news/NewsAttribution';
import { canEditNewsContent, isUnderEmbargo, fieldIntake } from '../shared/newsWorkflow';
import { deskQueues, deskLabels, type DeskFilter } from '../shared/deskQueue';
import { RevisionRecipient } from '../components/news/RevisionRecipient';
import { newsApprovalBlock, urgentApprovalAllowed, type NewsDecisionOptions } from '../shared/newsApproval';
import { editorialDefaults } from '../shared/editorialDefaults';
import { approvalCandidates, sameReviewTarget, type ReviewStage } from '../shared/newsReviewQueue';
import { breakingActionLabel, newsTimeLabel } from '../services/newsTime';
import { matchesQuery } from '../shared/search';
import { buildVocabulary, completeQuery, didYouMean, matchingRecentSearches, FEW_RESULTS } from '../shared/arabicSearch';
import { clearRecentSearches, loadRecentSearches, rememberSearch } from '../services/recentSearches';
import { Highlight } from '../components/common/Highlight';
import { DidYouMean, SearchHints, type SearchHint } from '../components/common/SearchHints';
import { AR, countLabel } from '../shared/arabicPlural';
import { SortTh, sortList } from '../components/common/SortHeader';
import { DEFAULT_NEWS_SORT, newsSortOf, type NewsSortDirection, type NewsSortKey, type SavedNewsFilterDefinition } from '../shared/savedNewsFilters';
import { ExportMenu, docContext } from '../components/common/ExportMenu';
import { newsListDoc } from '../services/documents/builders';
import { NEWS_STATUS_LABELS } from '../shared/newsWorkflow';
import { stationName, stationsOf } from '../shared/stations';
import { NewsPreview } from '../components/news/NewsPreview';
import { NewsArchiveModal } from '../components/news/NewsArchiveModal';
import '../components/news/midone-news-list.css';
import React, { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Plus, Search, Flame, CheckCircle, Clock, Eye, Edit2, Trash2, Archive, Send, CheckSquare, Square, Radio, X, Lock, RotateCcw, Undo2, BookOpen, Sparkles, ChevronDown, MoreHorizontal } from 'lucide-react';
import { NewsItem, NewsStatus, NewsPriority, User, Category, NewsSource } from '../types';
import { Badge } from '../components/common/Badge';
import { FilterTabs } from '../components/common/FilterTabs';
import { Modal } from '../components/common/Modal';
import { ConfirmDialog } from '../components/common/ConfirmDialog';
import { apiService } from '../services/api';
import { RbacService } from '../services/rbacService';
import { dataStore } from '../services/dataStore';
import { transitionDenial, isBreakingLive, isQualityPassed, activeReviewClaim } from '../shared/newsWorkflow';
import { isLockActive, EditLock } from '../shared/collections';
import { useUiStyle } from '../hooks/useUiStyle';

interface NewsListViewProps {
  trashLink?: React.ReactNode;
  newsList: NewsItem[];
  categories?: Category[];
  sources?: NewsSource[];
  currentUser: User;
  onEditNews: (newsId: string) => void;
  onCreateNews: () => void;
  onUpdateStatus: (newsId: string, toStatus: NewsStatus, comment?: string, scheduledDate?: string, decision?: NewsDecisionOptions) => Promise<boolean | 'queued'>;
  onDeleteNews: (newsId: string) => void;
  onToggleBreaking: (newsItem: NewsItem) => void;
  onBulkAction: (newsIds: string[], action: 'PUBLISH' | 'APPROVE' | 'ARCHIVE' | 'DELETE') => Promise<{ done: number; failures: { id: string; title: string; reason: string }[] }>;
  onReviewNews: (newsId: string, queue: string[], stage: ReviewStage) => void;
  /** Opens the list on a specific tab (e.g. the breaking-news desk). */
  initialTab?: ListTab;
}

type ListTab = 'ALL' | NewsStatus | 'BREAKING';

const PRIORITY_RANK: Record<string, number> = { LOW: 0, NORMAL: 1, MEDIUM: 1, HIGH: 2, URGENT: 3, CRITICAL: 4 };
const STATUS_RANK: Record<string, number> = { DRAFT: 0, IN_PROGRESS: 1, NEEDS_REVISION: 2, UNDER_REVIEW: 3, APPROVED: 4, SCHEDULED: 5, PUBLISHED: 6, UNPUBLISHED: 7, REJECTED: 8, ARCHIVED: 9 };
const newsSortValue = (n: NewsItem, key: NewsSortKey): unknown =>
  key === 'title' ? n.title : key === 'category' ? n.categoryName : key === 'priority' ? PRIORITY_RANK[n.priority] ?? 1 : key === 'author' ? n.authorName : key === 'status' ? STATUS_RANK[n.status] ?? 0 : n.updatedAt;

const findNewsRow = (scroller: HTMLElement, id: string) =>
  scroller.querySelector<HTMLElement>(`[data-news-id="${CSS.escape(id)}"]`);

const desktopPreviewQuery = '(min-width: 80rem)';
const isDesktopPreview = () => window.matchMedia(desktopPreviewQuery).matches;
const subscribePreviewWidth = (onChange: () => void) => {
  const query = window.matchMedia(desktopPreviewQuery);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
};
const noDesktopPreview = () => false;

const RESULT_FORMS = { one: 'نتيجة واحدة', two: 'نتيجتان', few: 'نتائج', many: 'نتيجة' };

export const NewsListView: React.FC<NewsListViewProps> = (props) => <NewsListContent key={`${props.currentUser.id}:${props.initialTab || 'ALL'}`} {...props} />;

const NewsListContent: React.FC<NewsListViewProps> = ({
  trashLink,
  newsList = [],
  categories = [],
  sources = [],
  currentUser,
  onEditNews: openNews,
  onCreateNews: createNews,
  onUpdateStatus,
  onDeleteNews,
  onToggleBreaking,
  onBulkAction,
  onReviewNews: openReview,
  initialTab = 'ALL',
}) => {
  const { isClassic, isMidone } = useUiStyle();
  const deskDataVersion = useLiveData(['bulletins', 'bulletinStories', 'episodes', 'programs', 'settings'], 60_000);
  const [listPreferences, saveListPreferences] = useNewsListPreferences(currentUser.id);
  const [selectedSavedView, setSelectedSavedView] = useState('');
  const PAGE_SIZE = listPreferences.pageSize;
  const showColumn = (key: typeof NEWS_COLUMNS[number]) => listPreferences.columns.includes(key);
  const { context: savedContext, save: saveContext } = useWorkContext(currentUser.id, initialTab);
  const textValue = (key: string, fallback = '') => typeof savedContext.definition[key] === 'string' ? savedContext.definition[key] : fallback;
  const savedTab = textValue('activeTab', initialTab);
  const [activeTab, setActiveTab] = useState<ListTab>(() => ['ALL', 'BREAKING', ...Object.keys(STATUS_RANK)].includes(savedTab) ? savedTab as ListTab : initialTab);
  const [isArchiveOpen, setIsArchiveOpen] = useState(false);
  const [archiveNotice, setArchiveNotice] = useState<string | null>(null);
  const [page, setPage] = useState(() => Number.isInteger(savedContext.page) && savedContext.page >= 0 ? savedContext.page : 0);
  const [locks, setLocks] = useState<EditLock[]>(() => apiService.getEditLocks());
  const [searchQuery, setSearchQuery] = useState(() => textValue('searchQuery'));
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const [searchFocused, setSearchFocused] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>(() => loadRecentSearches(currentUser.id, 'news'));
  // Categories are filtered by id; a name saved by an earlier version is mapped to its id.
  const [categorySelection, setSelectedCategory] = useState(() => textValue('selectedCategory', 'ALL'));
  const selectedCategory = resolveCategoryId(categories, categorySelection);
  const categoryOptions = useMemo(() => categoryTree(categories).filter(({ category }) => !category.mergedIntoId), [categories]);
  const categoryIds = useMemo(
    () => selectedCategory === 'ALL' ? null : categoryBranchIds(categories, selectedCategory),
    [categories, selectedCategory],
  );
  const [selectedSource, setSelectedSource] = useState(() => textValue('selectedSource', 'ALL'));
  const [selectedPriority, setSelectedPriority] = useState(() => textValue('selectedPriority', 'ALL'));
  const [onlyMine, setOnlyMine] = useState(savedContext.definition.onlyMine === true);
  const [authorId, setAuthorId] = useState(() => textValue('authorId', 'ALL'));
  const [fromDate, setFromDate] = useState(() => textValue('fromDate'));
  const [toDate, setToDate] = useState(() => textValue('toDate'));
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreButton = useRef<HTMLButtonElement>(null);
  const closeMoreOnEscape = (event: React.KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !moreOpen || !event.currentTarget.contains(event.target as Node)) return;
    // A nested dialog owns Escape and restores focus to its trigger inside this group.
    if (event.target instanceof Element && event.target.closest('[role="dialog"], [role="alertdialog"], dialog')) return;
    event.stopPropagation();
    setMoreOpen(false);
    moreButton.current?.focus();
  };
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkSubmitting, setBulkSubmitting] = useState(false);
  const eligibleApprovals = (ids: string[], items: NewsItem[]) => {
    const settings = apiService.getSettings();
    return approvalCandidates(ids, items.filter(item => !newsApprovalBlock(item, currentUser.id, editorialDefaults(settings, item.stationId ?? currentUser.stationId))));
  };
  const approvalCount = selectedIds.length ? eligibleApprovals(selectedIds, newsList).length : 0;
  const [bulkResult, setBulkResult] = useState<{ done: number; failures: { id: string; title: string; reason: string }[]; action: 'PUBLISH' | 'APPROVE' | 'ARCHIVE' | 'DELETE' } | null>(null);
  const runBulkAction = async (action: 'PUBLISH' | 'APPROVE' | 'ARCHIVE' | 'DELETE', ids = selectedIds) => {
    if (bulkSubmitting || !ids.length) return;
    setBulkSubmitting(true);
    try {
      const labels = { APPROVE: 'اعتماد', PUBLISH: 'نشر', ARCHIVE: 'أرشفة', DELETE: 'حذف' };
      const candidates = action === 'APPROVE' ? apiService.getNews() : [];
      const eligible = action === 'APPROVE' ? eligibleApprovals(ids, candidates) : ids;
      if (!eligible.length) {
        notify({ type: 'warning', message: 'الاعتماد الجماعي متاح للأخبار قيد المراجعة فقط. لم يتغيّر أي موعد نشر.' });
        return;
      }
      const selected = new Set(eligible);
      const incomplete = candidates.filter(item => selected.has(item.id) && attributionIncomplete(item)).length;
      const warning = incomplete ? ` راجع المصدر والتصنيف قبل التأكيد. عدد الأخبار ذات البيانات الناقصة ${incomplete}.` : '';
      if (!await confirmDialog({ title: `${labels[action]} الأخبار المحددة`,
        message: action === 'APPROVE' ? `اعتماد ${eligible.length} من ${ids.length} من الأخبار المحددة؟ يشمل القرار الأخبار قيد المراجعة فقط وتحافظ الأخبار المجدولة على مواعيدها.${warning}` :
          `تنفيذ ${labels[action]} على ${ids.length} خبر؟ تُنفذ العملية فقط على الأخبار التي تسمح حالتها وصلاحياتك بذلك.`,
        confirmLabel: labels[action], danger: action === 'DELETE', focusCancel: action === 'DELETE' })) return;
      const result = await onBulkAction(eligible, action);
      setSelectedIds(result.failures.map(f => f.id));
      setBulkResult({ ...result, action });
    } finally {
      setBulkSubmitting(false);
    }
  };
  const [previewId, setPreviewId] = useState<string | null>(null);
  const previewNews = previewId ? newsList.find(item => item.id === previewId && !item.deletedAt) : undefined;
  const desktopPreview = useSyncExternalStore(subscribePreviewWidth, isDesktopPreview, noDesktopPreview);
  const splitPreview = desktopPreview && !!previewNews;
  const previewPanelRef = useRef<HTMLElement>(null);
  const previewTrigger = useRef<HTMLButtonElement | null>(null);
  const showPreview = (news: NewsItem, trigger: HTMLButtonElement) => {
    previewTrigger.current = trigger;
    setPreviewId(news.id);
  };
  const closePreview = () => {
    const trigger = previewTrigger.current;
    setPreviewId(null);
    requestAnimationFrame(() => {
      // The desktop preview button may disappear when the window reflows to a phone layout.
      const rowTitle = trigger?.closest('[data-news-id]')?.querySelector<HTMLButtonElement>('[data-testid="news-preview-title"]');
      [trigger, rowTitle, searchInputRef.current].find(canFocus)?.focus();
    });
  };
  useEffect(() => {
    if (splitPreview) previewPanelRef.current?.focus({ preventScroll: true });
  }, [splitPreview, previewId]);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Status Change with Comment Modal
  const [statusModalNews, setStatusModalNews] = useState<NewsItem | null>(null);
  const [targetStatus, setTargetStatus] = useState<NewsStatus>('APPROVED');
  const [statusComment, setStatusComment] = useState('');
  const [revisionUserId, setRevisionUserId] = useState('');

  // Same permission model the server enforces (custom roles and per-user overrides included).
  const can = (perm: string) => RbacService.hasPermission(currentUser, perm);
  const settings = apiService.getSettings();
  const policyFor = (row: NewsItem) => editorialDefaults(settings, row.stationId ?? currentUser.stationId);
  const blockFor = (row: NewsItem) => newsApprovalBlock(row, currentUser.id, policyFor(row));
  const allowed = (item: NewsItem, to: NewsStatus) => transitionDenial(can, currentUser.id, item, to) === null &&
    (to !== 'APPROVED' || (!fieldIntake(item) && (!blockFor(item) || urgentApprovalAllowed(item, policyFor(item)))));
  const canPublish = can('news.publish');
  const canReview = can('news.review') || can('news.approve');
  const canApprove = can('news.approve');
  const canDelete = can('news.delete');
  const canManageBreaking = can('news.breaking_push');
  const [, updateWriteStatus] = useState(0);

  useEffect(
    () =>
      dataStore.subscribe((evt) => {
        if (evt.type === 'write-confirmation' && evt.collection === 'news') updateWriteStatus(n => n + 1);
        if (evt.type !== 'data-changed') return;
        if (evt.collections.includes('editLocks')) setLocks(apiService.getEditLocks());
      }),
    []
  );

  const lockByNewsId = useMemo(() => {
    const map = new Map<string, EditLock>();
    locks.forEach((l) => {
      if (l.collection === 'news' && isLockActive(l) && l.userId !== currentUser.id) map.set(l.entityId, l);
    });
    return map;
  }, [locks, currentUser.id]);

  // Filter logic
  const sourceList = newsList || [];
  const [deskFilter, setDeskFilter] = useState<DeskFilter | null>(null);
  const [showEmptyQueues, setShowEmptyQueues] = useState(false);
  const [deskQueuesOpen, setDeskQueuesOpen] = useState(false);
  const deskQueuesId = useId();
  const [deskEditor, setDeskEditor] = useState(savedContext.deskEditor ?? '');
  const [deadlineLimit, setDeadlineLimit] = useState(savedContext.deadlineLimit ?? 5);
  const [loadOpen, setLoadOpen] = useState(savedContext.loadOpen === true);
  const [deskNow, setDeskNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setDeskNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const reviewAccess = reviewBroadcastVisibility(can);
  const visibleBulletins = useMemo(() => reviewAccess.bulletins ? apiService.getBulletins() : undefined, [reviewAccess.bulletins, deskDataVersion]);
  const visibleStories = useMemo(() => reviewAccess.bulletins ? apiService.getBulletinStories() : undefined, [reviewAccess.bulletins, deskDataVersion]);
  const visibleEpisodes = useMemo(() => reviewAccess.episodes ? apiService.getEpisodes() : undefined, [reviewAccess.episodes, deskDataVersion]);
  const allDeadlines = useMemo(() => selectReviewDeadlines(sourceList, visibleBulletins ?? [], visibleStories ?? [],
    visibleEpisodes ?? [], settings.defaultTimezone, deskNow, 'desk'),
    [sourceList, visibleBulletins, visibleStories, visibleEpisodes, settings.defaultTimezone, deskNow]);
  const desk = useMemo(() => deskQueues(sourceList, allDeadlines, currentUser.id, settings, deskNow),
    [sourceList, allDeadlines, currentUser.id, settings, deskNow]);
  // Same account/tab scope as the rest of this news desk's working filters, never the old shared sort.
  const [sort, setSort] = useState(() => newsSortOf(savedContext.definition) ?? DEFAULT_NEWS_SORT);
  const toggleSort = (key: NewsSortKey, defaultDir: NewsSortDirection = 'asc') =>
    setSort(previous => ({ key, dir: previous.key === key ? previous.dir === 'asc' ? 'desc' : 'asc' : defaultDir }));
  const listDefinition: SavedNewsFilterDefinition = { activeTab, searchQuery, selectedCategory, selectedSource, selectedPriority,
    onlyMine, authorId, fromDate, toDate, sortKey: sort.key, sortDir: sort.dir };
  const currentSavedView = { ...listDefinition, columns: listPreferences.columns, density: listPreferences.density };
  const applySavedView = (filter: SavedNewsFilterDefinition) => {
    setReviewStage('ALL');
    setDeskEditor('');
    setDeskFilter(null);
    setActiveTab(filter.activeTab === 'TRASH' ? 'ALL' : filter.activeTab);
    setSearchQuery(filter.searchQuery);
    setSelectedCategory(resolveCategoryId(categories, filter.selectedCategory));
    setSelectedSource(filter.selectedSource || 'ALL');
    setSelectedPriority(filter.selectedPriority);
    setOnlyMine(filter.onlyMine);
    setAuthorId(filter.authorId);
    setFromDate(filter.fromDate);
    setToDate(filter.toDate);
    const savedSort = newsSortOf(filter);
    if (savedSort) setSort(savedSort);
    if (filter.columns !== undefined || filter.density !== undefined) saveListPreferences({
      ...listPreferences, columns: filter.columns ?? listPreferences.columns, density: filter.density ?? listPreferences.density,
    });
    setPage(0);
    setSelectedIds([]);
    anchorRef.current = undefined;
  };
  const scheduledDeadlines = allDeadlines.filter(row => row.destination);
  const editorLoad = (canReview || canManageBreaking) && initialTab !== 'BREAKING' ? desk.load.find(row => row.userId === deskEditor) : undefined;
  // Review shortcuts select a stage. Filtering twice here would also hide the
  // other stages' counts and keep their stories out of «كل المراجعات».
  const reviewMode = activeTab === 'UNDER_REVIEW' && canReview;
  const stageShortcut = reviewMode && (deskFilter === 'quality' || (deskFilter === 'decision' && canApprove));
  const emptyQueues = Array.from(desk.filters).filter(([key, ids]) => !ids.size && key !== deskFilter).length;
  const filterClock = activeTab === 'BREAKING' || fromDate || toDate ? Date.now() : 0;
  const filteredNews = useMemo(() => sortList(filterNewsList({
    items: editorLoad ? sourceList.filter(n => editorLoad.ids.has(n.id)) : deskFilter && !stageShortcut ? sourceList.filter(n => desk.filters.get(deskFilter)?.has(n.id))
      : activeTab === 'UNDER_REVIEW' ? sourceList.filter(n => !fieldIntake(n)) : sourceList,
    tab: activeTab,
    categories,
    categoryIds,
    selectedSource,
    selectedPriority,
    onlyMine,
    currentUserId: currentUser.id,
    authorId,
    fromDate,
    toDate,
    searchQuery,
    isBreakingLive: item => isBreakingLive(item, filterClock),
  }), sort, newsSortValue), [sourceList, editorLoad, desk, deskFilter, stageShortcut, activeTab, categories, categoryIds, selectedSource, selectedPriority, onlyMine, currentUser.id, authorId, fromDate, toDate, searchQuery, sort, filterClock, settings.defaultTimezone]);

  const [reviewStage, setReviewStage] = useState<ReviewStage>('ALL');
  const reviewBase = reviewMode ? filteredNews.filter(news => canApprove || !isQualityPassed(news)) : [];
  const reviewStages = {
    ALL: reviewBase,
    QUALITY: reviewBase.filter(news => !isQualityPassed(news)),
    DECISION: reviewBase.filter(isQualityPassed),
    MINE: reviewBase.filter(news => activeReviewClaim(news)?.userId === currentUser.id),
  };
  const activeReviewStage = reviewStage === 'DECISION' && !canApprove ? 'ALL' : reviewStage;
  const reviewNews = reviewStages[activeReviewStage];
  const reviewNow = Date.now();
  const queueIds = new Set(reviewNews.map(item => item.id));
  const deadlines = reviewMode ? allDeadlines.filter(d => queueIds.has(d.newsId)) : [];
  const deadlineById = new Map(deadlines.map(row => [row.newsId, row]));
  const reviewById = new Map(reviewNews.map(news => [news.id, news]));
  const reviewQueue = deadlines.map(row => reviewById.get(row.newsId)!);
  const listRows = reviewMode ? reviewQueue : filteredNews;
  const pageCount = Math.max(1, Math.ceil(listRows.length / PAGE_SIZE));
  const restoredPosition = useRef(false);
  const anchorRef = useRef(savedContext.anchorId);
  const offsetRef = useRef(savedContext.anchorOffset);
  const currentPage = !restoredPosition.current ? workContextPage(savedContext, listRows.map(item => item.id), PAGE_SIZE) : Math.min(page, pageCount - 1);
  const pagedNews = filteredNews.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);

  // The newsroom's own words, for suggestions and «هل تقصد» (built only once the search is used).
  const wantsVocabulary = searchFocused || !!searchQuery.trim();
  const vocabulary = useMemo(
    () => (wantsVocabulary ? buildVocabulary(sourceList.flatMap((n) => [n.title, n.shortTitle, n.summary, n.authorName, n.categoryName, n.sourceName, n.locationName, ...(n.keywords || [])])) : null),
    [wantsVocabulary, sourceList]
  );
  const searchFields = (item: NewsItem) => [item.title, item.shortTitle, item.summary, item.authorName, item.categoryName, item.sourceName, item.locationName, item.keywords || []];
  const correction = useMemo(() => {
    if (!vocabulary || !searchQuery.trim() || filteredNews.length > FEW_RESULTS) return null;
    const fixed = didYouMean(searchQuery, vocabulary);
    if (!fixed) return null;
    const more = sourceList.filter((item) => matchesQuery(fixed, ...searchFields(item))).length;
    return more > filteredNews.length ? fixed : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vocabulary, searchQuery, filteredNews.length, sourceList]);
  const searchHints: SearchHint[] = useMemo(() => {
    if (!searchFocused) return [];
    const past = matchingRecentSearches(recentSearches, searchQuery, searchQuery.trim() ? 2 : 5).map((q): SearchHint => ({ query: q, kind: 'recent' }));
    const next = vocabulary ? completeQuery(searchQuery, vocabulary, 5).map((c): SearchHint => ({ query: c.query, label: c.word, kind: 'completion' })) : [];
    return [...next.filter((c) => !past.some((h) => h.query === c.query)), ...past];
  }, [searchFocused, recentSearches, searchQuery, vocabulary]);
  const applySearch = (q: string) => {
    setSearchQuery(q);
    setRecentSearches(rememberSearch(currentUser.id, 'news', q));
    searchInputRef.current?.focus();
  };
  // Selection never includes rows hidden by a filter or tab change.
  const initialFilters = useRef(true);
  useEffect(() => {
    if (initialFilters.current) { initialFilters.current = false; return; }
    setSelectedIds([]);
    setPage(0);
    anchorRef.current = undefined;
  }, [activeTab, deskFilter, deskEditor, searchQuery, selectedCategory, selectedSource, selectedPriority, onlyMine, authorId, fromDate, toDate]);

  const contextRef = useRef<WorkContext>(savedContext);
  const leavingRef = useRef(false);
  contextRef.current = { schemaVersion: 1, definition: listDefinition, page: currentPage, anchorId: anchorRef.current, anchorOffset: offsetRef.current,
    deskEditor, deadlineLimit, loadOpen };
  const changePage = (nextPage: number) => {
    restoredPosition.current = true;
    anchorRef.current = undefined;
    offsetRef.current = undefined;
    // Save the user's choice even if the list unmounts before its effects run.
    contextRef.current = { ...contextRef.current, page: nextPage, anchorId: undefined, anchorOffset: undefined };
    saveContext(contextRef.current);
    setPage(nextPage);
  };
  const rememberPosition = (id?: string) => {
    anchorRef.current = id;
    const scroller = document.getElementById('app-main')?.parentElement;
    const row = id && scroller ? findNewsRow(scroller, id) : null;
    offsetRef.current = row && scroller ? Math.round(row.getBoundingClientRect().top - scroller.getBoundingClientRect().top) : undefined;
    saveContext({ ...contextRef.current, anchorId: id, anchorOffset: offsetRef.current });
    if (searchQuery.trim()) setRecentSearches(rememberSearch(currentUser.id, 'news', searchQuery));
    leavingRef.current = true;
  };
  const onEditNews = (id: string) => { rememberPosition(id); openNews(id); };
  const onCreateNews = () => { rememberPosition(); createNews(); };
  const onReviewNews = (id: string, queue: string[]) => { rememberPosition(id); openReview(id, queue, activeReviewStage); };
  useEffect(() => {
    if (restoredPosition.current || !dataStore.isReady()) return;
    const scroller = document.getElementById('app-main')?.parentElement;
    if (!scroller) return;
    const frame = requestAnimationFrame(() => {
      if (restoredPosition.current) return;
      // A data update can cancel this frame before it runs. Leave restoration pending until applied.
      restoredPosition.current = true;
      setPage(currentPage);
      const target = savedContext.anchorId ? findNewsRow(scroller, savedContext.anchorId) : null;
      if (!target) scroller.scrollTop = 0;
      else if (savedContext.anchorOffset === undefined) target.scrollIntoView({ block: 'center', inline: 'nearest' });
      else scroller.scrollTop += target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - savedContext.anchorOffset;
    });
    return () => cancelAnimationFrame(frame);
  }, [currentPage, savedContext, newsList]);
  useEffect(() => {
    if (!leavingRef.current) saveContext(contextRef.current);
  }, [activeTab, deskEditor, deadlineLimit, loadOpen, searchQuery, selectedCategory, selectedSource, selectedPriority, onlyMine, authorId, fromDate, toDate, sort.key, sort.dir, currentPage, saveContext]);


  // Narrowing filters beyond search and «أخباري فقط»; their count shows on the «الفلاتر» button.
  const activeFilterCount = [authorId !== 'ALL', !!fromDate, !!toDate, selectedCategory !== 'ALL', selectedSource !== 'ALL', selectedPriority !== 'ALL'].filter(Boolean).length;
  const anyFilter = !!editorLoad || !!deskFilter || !!searchQuery || onlyMine || activeFilterCount > 0;
  const resetFilters = () => {
    setReviewStage('ALL');
    setDeskEditor('');
    setDeskFilter(null);
    setSearchQuery('');
    setSelectedCategory('ALL');
    setSelectedSource('ALL');
    setSelectedPriority('ALL');
    setOnlyMine(false);
    setAuthorId('ALL');
    setFromDate('');
    setToDate('');
  };

  const pageSelection = pagedNews.filter(item => selectedIds.includes(item.id)).length;
  const togglePageSelection = (checked: boolean) => {
    const pageIds = new Set(pagedNews.map(item => item.id));
    setSelectedIds(current => checked ? [...new Set([...current, ...pageIds])] : current.filter(id => !pageIds.has(id)));
  };

  const toggleSelectOne = (id: string) => {
    if (selectedIds.includes(id)) {
      setSelectedIds(selectedIds.filter((item) => item !== id));
    } else {
      setSelectedIds([...selectedIds, id]);
    }
  };

  const handleOpenStatusModal = (item: NewsItem, status: NewsStatus) => {
    setRevisionUserId(item.authorId);
    setStatusModalNews(item);
    setTargetStatus(status);
    setStatusComment('');
  };

  const [statusSubmitting, setStatusSubmitting] = useState(false);
  const { confirmStatus, statusRef } = useConfirmedStatusMotion();
  const unscheduling = statusModalNews?.status === 'SCHEDULED' && targetStatus === 'APPROVED';
  const exception = !!(targetStatus === 'APPROVED' && statusModalNews && blockFor(statusModalNews));
  const handleConfirmStatusChange = async () => {
    if (!statusModalNews || statusSubmitting) return;
    if (!sameReviewTarget(statusModalNews, apiService.getNewsById(statusModalNews.id))) {
      setStatusModalNews(null);
      notify({ type: 'warning', message: 'تغيّر الخبر أو موعده. راجع النسخة الحالية قبل تأكيد القرار.' });
      return;
    }
    setStatusSubmitting(true);
    try {
      const result = await onUpdateStatus(statusModalNews.id, targetStatus, statusComment, undefined,
        targetStatus === 'NEEDS_REVISION' ? { revisionUserId } : exception ? { urgentApprovalReason: statusComment.trim() } : undefined);
      if (result) setStatusModalNews(null);
      const slot = window.matchMedia('(min-width: 40rem)').matches ? 'wide' : 'small';
      confirmStatus(slot + statusModalNews.id, statusModalNews.status, targetStatus, result === true);
    } finally {
      setStatusSubmitting(false);
    }
  };

  const countBy = (status: NewsStatus) => sourceList.filter(n => n.status === status && (status !== 'UNDER_REVIEW' || !fieldIntake(n))).length;

  const statusBadgeInfo: Record<NewsStatus, { label: string; variant: 'primary' | 'success' | 'warning' | 'danger' | 'info' | 'purple' | 'default' }> = {
    DRAFT: { label: 'مسودة', variant: 'default' },
    IN_PROGRESS: { label: 'قيد التحرير', variant: 'info' },
    UNDER_REVIEW: { label: 'قيد المراجعة', variant: 'warning' },
    NEEDS_REVISION: { label: NEWS_STATUS_LABELS.NEEDS_REVISION, variant: 'danger' },
    APPROVED: { label: 'معتمد للنشر', variant: 'purple' },
    SCHEDULED: { label: 'مجدول للبث', variant: 'info' },
    PUBLISHED: { label: 'منشور', variant: 'success' },
    ARCHIVED: { label: 'مؤرشف', variant: 'default' },
    REJECTED: { label: 'مرفوض / مرتجع', variant: 'danger' },
    UNPUBLISHED: { label: 'تم سحبه', variant: 'default' },
  };

  const priorityBadgeInfo: Record<NewsPriority, { label: string; variant: 'danger' | 'warning' | 'primary' | 'default' }> = {
    CRITICAL: { label: 'خطير (خبر عاجل)', variant: 'danger' },
    URGENT: { label: 'عاجل جداً', variant: 'danger' },
    HIGH: { label: 'أولوية عالية', variant: 'warning' },
    MEDIUM: { label: 'متوسط', variant: 'default' },
    NORMAL: { label: 'عادي', variant: 'default' },
    LOW: { label: 'منخفض', variant: 'default' },
  };

  type RowMenuAction = {
    id: string;
    label: string;
    icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;
    danger?: boolean;
    onSelect: () => void;
  };
  const [rowMenu, setRowMenu] = useState<{ item: NewsItem; rect: DOMRect; trigger: HTMLButtonElement; actions: RowMenuAction[] } | null>(null);
  const secondaryActionsFor = (item: NewsItem): RowMenuAction[] => {
    const actions: RowMenuAction[] = [];
    if (['DRAFT', 'IN_PROGRESS', 'NEEDS_REVISION'].includes(item.status) && allowed(item, 'UNDER_REVIEW')) {
      actions.push({ id: 'review', label: 'إرسال للمراجعة', icon: Send, onSelect: () => handleOpenStatusModal(item, 'UNDER_REVIEW') });
    }
    if (allowed(item, 'APPROVED') && item.status !== 'APPROVED' && item.status !== 'SCHEDULED') {
      actions.push({ id: 'approve', label: item.aiAssisted ? 'مراجعة النص واعتماده' : 'اعتماد الخبر', icon: CheckCircle,
        onSelect: () => item.aiAssisted ? onEditNews(item.id) : handleOpenStatusModal(item, 'APPROVED') });
    }
    if (['UNDER_REVIEW', 'APPROVED'].includes(item.status) && allowed(item, 'NEEDS_REVISION')) {
      actions.push({ id: 'revision', label: 'إعادة للكاتب مع ملاحظات', icon: Undo2, onSelect: () => handleOpenStatusModal(item, 'NEEDS_REVISION') });
    }
    if (allowed(item, 'PUBLISHED') && item.status !== 'PUBLISHED') {
      actions.push({ id: 'publish', label: 'نشر رسمي الآن', icon: Radio, onSelect: () => handleOpenStatusModal(item, 'PUBLISHED') });
    }
    if (canManageBreaking && (item.status === 'PUBLISHED' || item.isBreaking)) {
      actions.push({
        id: 'breaking',
        label: breakingActionLabel(item, currentUser.stationId),
        icon: Flame,
        danger: isBreakingLive(item),
        onSelect: () => onToggleBreaking(item),
      });
    }
    return actions;
  };
  useEffect(() => {
    if (!rowMenu) return;
    if (!pagedNews.some(item => item.id === rowMenu.item.id)) {
      setRowMenu(null);
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest('[data-news-row-menu]') || rowMenu.trigger.contains(target)) return;
      setRowMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      const trigger = rowMenu.trigger;
      setRowMenu(null);
      requestAnimationFrame(() => trigger.focus());
    };
    const close = () => setRowMenu(null);
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [rowMenu, pagedNews]);

  return (
    <div className="midone-news-page space-y-3 sm:space-y-4">
      {/* Top Header */}
      <div className="midone-news-heading workspace-heading flex min-w-0 flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
              {initialTab === 'BREAKING' ? 'العاجل' : 'الأخبار'}
            </h1>
            {isMidone ? (
              <span className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-2xs font-semibold tabular-nums text-slate-600">
                {initialTab === 'BREAKING' ? newsList.filter((n) => isBreakingLive(n)).length : newsList.length} مادة في غرفة التحرير
              </span>
            ) : !isClassic && (
              <span className="inline-flex items-center rounded-full border border-slate-200 bg-white px-2.5 py-0.5 font-mono text-xs font-bold tabular-nums text-slate-700 shadow-2xs">
                {initialTab === 'BREAKING' ? newsList.filter((n) => isBreakingLive(n)).length : newsList.length}
              </span>
            )}
          </div>
          <p className="mt-1 hidden text-xs text-slate-600 sm:block">
            {initialTab === 'BREAKING'
              ? 'الأخبار العاجلة المفعّلة على شريط مدار الداخلي'
              : 'إدارة وصياغة وتدقيق المواد الصحفية وسير عمل الاعتماد والنشر'}
          </p>
        </div>

        {isClassic ? (
          <>
            <div className="workspace-actions order-last flex min-w-0 basis-full gap-2 empty:hidden sm:order-none sm:basis-auto">
              {initialTab !== 'BREAKING' && RbacService.canOpenScreen(currentUser, 'news-preparation') && (
                <button type="button" onClick={() => navigateTo.emit('/news-preparation')} className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-blue-700 shadow-2xs transition-colors hover:bg-slate-50 sm:flex-none sm:px-3.5">
                  <Sparkles size={16} aria-hidden="true" />الإعداد الذكي للأخبار
                </button>
              )}
              {can('news.create') && <button
                type="button"
                data-tour="news-create"
                onClick={onCreateNews}
                className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3 text-xs font-bold text-white shadow-2xs transition-colors hover:bg-blue-700 sm:flex-none sm:px-4"
              >
                <Plus className="w-4 h-4" />
                إنشاء خبر جديد
              </button>}
            </div>
            {trashLink}
          </>
        ) : (
          <div className="order-last flex min-w-0 basis-full flex-wrap items-center gap-2 empty:hidden sm:order-none sm:basis-auto">
            {trashLink}
            <div className="workspace-actions flex min-w-0 flex-1 flex-wrap gap-2 empty:hidden sm:flex-none">
              {initialTab !== 'BREAKING' && RbacService.canOpenScreen(currentUser, 'news-preparation') && (
                <button type="button" onClick={() => navigateTo.emit('/news-preparation')} className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3 text-xs font-bold text-blue-700 shadow-2xs transition-colors hover:bg-slate-50 sm:flex-none sm:px-3.5 whitespace-nowrap">
                  <Sparkles size={16} aria-hidden="true" />الإعداد الذكي للأخبار
                </button>
              )}
              {can('news.create') && <button
                type="button"
                data-tour="news-create"
                onClick={onCreateNews}
                className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3 text-xs font-bold text-white shadow-2xs transition-colors hover:bg-blue-700 sm:flex-none sm:px-4 whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                إنشاء خبر جديد
              </button>}
            </div>
          </div>
        )}
      </div>

      <NewsArchiveModal
        isOpen={isArchiveOpen}
        onClose={() => setIsArchiveOpen(false)}
        canReactivate={RbacService.hasPermission(currentUser, 'news.edit_any')}
        onReactivated={() => {
          setIsArchiveOpen(false);
          setArchiveNotice('أُعيد الخبر إلى غرفة الأخبار وسيظهر في القائمة خلال لحظات.');
        }}
      />
      {archiveNotice && (
        <div role="status" className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-800 flex justify-between shadow-2xs">
          <span>{archiveNotice}</span>
          <button type="button" onClick={() => setArchiveNotice(null)} aria-label="إغلاق">×</button>
        </div>
      )}

      {/* Status tabs, in workflow order; archive and trash after a divider. */}
      <div className="midone-news-workbench space-y-2">
      <FilterTabs<ListTab> className="midone-news-status-tabs"
        label="تصفية الأخبار حسب الحالة"
        active={activeTab}
        onChange={value => { setDeskEditor(''); setDeskFilter(null); setReviewStage('ALL'); setActiveTab(value); }}
        tabs={[
          { id: 'ALL', label: 'الكل', count: newsList.length, tone: 'blue' },
          { id: 'DRAFT', label: 'مسودات', count: countBy('DRAFT'), tone: 'slate' },
          { id: 'UNDER_REVIEW', label: 'قيد المراجعة', count: countBy('UNDER_REVIEW'), tone: 'amber' },
          { id: 'NEEDS_REVISION', label: 'مُعاد للتعديل', count: countBy('NEEDS_REVISION'), tone: 'rose' },
          { id: 'APPROVED', label: 'معتمد للنشر', count: countBy('APPROVED'), tone: 'violet' },
          { id: 'SCHEDULED', label: 'مجدول', count: countBy('SCHEDULED'), tone: 'sky' },
          { id: 'PUBLISHED', label: 'منشور', count: countBy('PUBLISHED'), tone: 'emerald' },
          { id: 'BREAKING', label: 'شريط العاجل', count: (newsList || []).filter((n) => isBreakingLive(n)).length, tone: 'red', secondary: true },
          { id: 'ARCHIVED', label: 'أرشيف', count: countBy('ARCHIVED'), tone: 'slate', secondary: true },
        ]}
      />


      {initialTab !== 'BREAKING' && <section ref={keepAssistantClear} aria-label="متابعة الديسك" className="midone-news-desk min-w-0 border-b border-slate-200 pb-1" data-queues-expanded={deskQueuesOpen}>
        {isMidone && <button type="button" className="midone-news-queue-toggle hidden min-h-11 w-full min-w-0 items-center justify-between gap-2 rounded-lg px-2 text-start text-sm font-semibold text-slate-800 hover:bg-slate-50"
          aria-expanded={deskQueuesOpen} aria-controls={deskQueuesId} onClick={() => setDeskQueuesOpen(open => !open)}>
          <span className="min-w-0 flex flex-wrap items-center gap-x-2 gap-y-1">
            طوابير سير العمل
            {emptyQueues > 0 && <span className="rounded-md bg-slate-100 px-1.5 text-xs tabular-nums">
              فلاتر فارغة <bdi>{emptyQueues}</bdi>
            </span>}
            {deskFilter && <span className="rounded-md bg-blue-50 px-2 text-xs font-bold text-blue-700">{deskLabels[deskFilter]}</span>}
          </span>
          <ChevronDown size={16} aria-hidden="true" className={`shrink-0 ${deskQueuesOpen ? 'rotate-180' : ''}`} />
        </button>}
        <div id={deskQueuesId} className="flex flex-wrap items-center gap-1 py-1 xl:flex-nowrap xl:overflow-x-auto" role="group" aria-label="فرز المسؤوليات">
          {Array.from(desk.filters, ([key, ids]) => <button key={key} type="button" aria-pressed={deskFilter === key}
            onClick={() => {
              const next = deskFilter === key ? null : key;
              setActiveTab(next === 'quality' || next === 'decision' ? 'UNDER_REVIEW' : 'ALL');
              setReviewStage(next === 'quality' ? 'QUALITY' : next === 'decision' ? 'DECISION' : 'ALL');
              setDeskEditor('');
              setDeskFilter(next);
            }}
            className={`${!ids.size && deskFilter !== key && !showEmptyQueues ? (isMidone ? 'hidden' : 'hidden sm:inline-flex') : 'inline-flex'} min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-bold text-slate-700 hover:bg-slate-100 aria-pressed:bg-blue-700 aria-pressed:text-white`}>
            {deskLabels[key]} <span className="tabular-nums">{ids.size}</span>
          </button>)}
          {emptyQueues > 0 && <button type="button" aria-expanded={showEmptyQueues}
            onClick={() => setShowEmptyQueues(value => !value)}
            className={`inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-blue-700 ${isMidone ? 'hover:bg-blue-50' : 'sm:hidden'}`}>
            {showEmptyQueues ? 'إخفاء الفلاتر الفارغة' : 'عرض الفلاتر الفارغة'} · <bdi>{emptyQueues}</bdi>
            <ChevronDown aria-hidden="true" size={15} className={showEmptyQueues ? 'rotate-180' : ''} />
          </button>}
        </div>
        {(canReview || canManageBreaking) && <details open={loadOpen} onToggle={event => setLoadOpen(event.currentTarget.open)} className="text-xs leading-6 text-slate-700">
          <summary className="cursor-pointer py-1 font-bold">أحمال المحررين ومواعيد البث</summary>
          <p>متوسط الاستلام للمواد المفتوحة {desk.averageSeconds === null ? 'غير متاح' : desk.averageSeconds + ' ثانية (' + desk.received + ' مواد)'} · يُعدّ الخبر متأخرًا عند تجاوز مهلة الاستلام أو موعد البث.</p>
          <ul className="flex flex-wrap gap-2">{desk.load.map(row => <li key={row.userId}>
            <button type="button" className="min-h-11 rounded-lg px-2 aria-pressed:bg-blue-700 aria-pressed:text-white"
              aria-pressed={deskEditor === row.userId} onClick={() => {
                setActiveTab('ALL'); setDeskFilter(null); setReviewStage('ALL');
                setDeskEditor(deskEditor === row.userId ? '' : row.userId);
              }}>{row.name} · {row.count}</button></li>)}</ul>
          {scheduledDeadlines.slice(0, deadlineLimit).map(row => <button type="button" key={row.newsId}
            className="block min-h-11 max-w-full text-start text-blue-700 underline [overflow-wrap:anywhere]" onClick={event => showPreview(sourceList.find(n => n.id === row.newsId)!, event.currentTarget)}>
            {row.destination!.title} · {sourceList.find(n => n.id === row.newsId)?.title} · {reviewDeadlineLabel(row, reviewNow)}
          </button>)}
          {deadlineLimit < scheduledDeadlines.length && <button type="button" className="min-h-11 font-semibold" onClick={() => setDeadlineLimit(n => n + 10)}>
            عرض مواعيد إضافية · المتبقي {scheduledDeadlines.length - deadlineLimit}
          </button>}
        </details>}
        {editorLoad && <button type="button" className="min-h-11 px-2 text-sm" onClick={() => setDeskEditor('')}>أخبار {editorLoad.name} ×</button>}
      </section>}
      {/* Filter Toolbar */}
      <div className="midone-panel midone-news-toolbar flex min-w-0 flex-wrap items-center gap-2 rounded-2xl border border-slate-200/90 bg-white p-3 shadow-2xs sm:gap-2.5">
        {/* Search */}
        <div
          ref={searchBoxRef}
          className="min-w-0 basis-full space-y-2 sm:min-w-60 sm:flex-1"
          onFocus={() => setSearchFocused(true)}
          onBlur={(e) => { if (!searchBoxRef.current?.contains(e.relatedTarget as Node | null)) setSearchFocused(false); }}
        >
          <div className="relative">
            <Search className="w-4 h-4 text-slate-500 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              id="news-list-search-input"
              type="search"
              aria-label="البحث في الأخبار"
              aria-describedby="news-search-help"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && searchQuery.trim()) setRecentSearches(rememberSearch(currentUser.id, 'news', searchQuery));
                else if (e.key === 'ArrowDown' && searchHints.length) {
                  e.preventDefault();
                  searchBoxRef.current?.querySelector<HTMLButtonElement>('button[data-hint]')?.focus();
                }
              }}
              placeholder="بحث بالعنوان، الملخص، أو اسم المحرر..."
              className="min-h-11 w-full ps-9 pe-12 py-2 sm:pointer-fine:min-h-9 sm:pointer-fine:py-1.5 bg-slate-50/70 border border-slate-200 rounded-xl text-sm text-slate-800 placeholder:text-slate-500 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-cancel-button]:hidden"
            />
            <span id="news-search-help" className="sr-only">اكتب كلمات البحث؛ ضع العبارة بين علامتي تنصيص للبحث عنها كما هي، وضع «-» قبل كلمة لاستبعادها. السهم للأسفل يفتح الاقتراحات.</span>
            {searchQuery && (
              <button
                type="button"
                onClick={() => { setSearchQuery(''); searchInputRef.current?.focus(); }}
                className="absolute end-0 top-1/2 -translate-y-1/2 min-h-11 min-w-11 flex items-center justify-center text-slate-500 hover:text-slate-600"
                aria-label="مسح البحث"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <SearchHints
            hints={searchHints}
            onPick={applySearch}
            inputRef={searchInputRef}
            onClearRecent={!searchQuery.trim() ? () => { clearRecentSearches(currentUser.id, 'news'); setRecentSearches([]); searchInputRef.current?.focus(); } : undefined}
          />
        </div>

        {/* Dropdowns & Reset */}
        <div className="workspace-actions contents">
          <label className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2 text-xs font-semibold text-slate-700 sm:px-3 sm:pointer-fine:min-h-9">
            <input type="checkbox" checked={onlyMine} onChange={e => setOnlyMine(e.target.checked)} className="w-4 h-4 accent-blue-600" />
            أخباري فقط
          </label>
          <NewsListFilterControls
            expanded={filtersExpanded}
            onExpandedChange={setFiltersExpanded}
            activeFilterCount={activeFilterCount}
            authors={Array.from(new Map(newsList.map(n => [n.authorId, n.authorName])).entries()).filter(([id]) => id).map(([id, name]) => ({ id, name }))}
            authorId={authorId}
            onAuthorChange={setAuthorId}
            fromDate={fromDate}
            toDate={toDate}
            onFromDateChange={setFromDate}
            onToDateChange={setToDate}
            categoryOptions={categoryOptions}
            selectedCategory={selectedCategory}
            onCategoryChange={setSelectedCategory}
            sources={sources}
            selectedSource={selectedSource}
            onSourceChange={setSelectedSource}
            selectedPriority={selectedPriority}
            onPriorityChange={setSelectedPriority}
            preferences={listPreferences}
            onPageSizeChange={size => { anchorRef.current = undefined; saveListPreferences({ ...listPreferences, pageSize: size }); setPage(0); }}
            onDensityChange={density => saveListPreferences({ ...listPreferences, density })}
            onColumnChange={(column, checked) => saveListPreferences({ ...listPreferences, columns: checked ? [...listPreferences.columns, column] : listPreferences.columns.filter(existing => existing !== column) })}
            onResetPreferences={() => { anchorRef.current = undefined; setSelectedSavedView(''); saveListPreferences(sanitizeNewsListPreferences(null)); setSort(DEFAULT_NEWS_SORT); setPage(0); }}
          />
          <button
            type="button"
            ref={moreButton}
            aria-expanded={moreOpen}
            aria-controls="news-more-actions"
            onClick={() => setMoreOpen(open => !open)}
            onKeyDown={closeMoreOnEscape}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 aria-expanded:border-blue-300 aria-expanded:bg-blue-50 aria-expanded:text-blue-800 sm:px-3"
          >
            المزيد
            <ChevronDown aria-hidden="true" size={15} className={moreOpen ? 'rotate-180' : ''} />
          </button>
          <ExportMenu
            className={moreOpen ? 'max-sm:order-1' : 'max-sm:hidden!'}
            items={[
              {
                id: 'list',
                label: 'قائمة الأخبار المعروضة',
                hint: `${countLabel(filteredNews.length, AR.news)} حسب البحث والفلاتر الحالية`,
                build: () => newsListDoc(filteredNews, activeTab === 'ALL' ? 'كل الأخبار' : activeTab === 'BREAKING' ? 'العاجل' : NEWS_STATUS_LABELS[activeTab as NewsStatus] || '', docContext()),
              },
            ]}
          />
          {anyFilter && (
            <button type="button" onClick={resetFilters} className="min-h-11 px-2 text-xs font-bold text-rose-700 hover:bg-rose-50 rounded-lg transition-colors">
              إعادة تعيين الفلاتر
            </button>
          )}

          <div role="status" aria-live="polite" className="ms-auto whitespace-nowrap py-1 text-xs tabular-nums text-slate-600 sm:px-1">
            {countLabel(filteredNews.length, RESULT_FORMS)}
          </div>
          {selectedCategory !== 'ALL' && !categories.some(category => category.id === selectedCategory) && <button type="button" aria-label="إزالة القسم غير المتاح" onClick={() => setSelectedCategory('ALL')} className="min-h-11 inline-flex items-center gap-2 px-3 border border-amber-300 rounded-lg text-xs text-amber-800"><X className="w-4 h-4" />القسم المحفوظ غير متاح</button>}
          {selectedSource !== 'ALL' && !sources.some(source => source.id === selectedSource) && <button type="button" aria-label="إزالة المصدر غير المتاح" onClick={() => setSelectedSource('ALL')} className="min-h-11 inline-flex items-center gap-2 px-3 border border-amber-300 rounded-lg text-xs text-amber-800"><X className="w-4 h-4" />المصدر المحفوظ غير متاح</button>}
          {authorId !== 'ALL' && !newsList.some(item => item.authorId === authorId) && <button type="button" aria-label="إزالة الكاتب غير المتاح" onClick={() => setAuthorId('ALL')} className="min-h-11 inline-flex items-center gap-2 px-3 border border-amber-300 rounded-lg text-xs text-amber-800"><X className="w-4 h-4" />الكاتب المحفوظ غير متاح</button>}
          {correction && filteredNews.length > 0 && <DidYouMean suggestion={correction} onPick={applySearch} className="px-2" />}

        </div>
        <div
          id="news-more-actions"
          onKeyDown={closeMoreOnEscape}
          className={moreOpen ? "workspace-actions order-2 flex min-w-0 basis-full flex-wrap items-center gap-2" : "contents"}
        >
          {/* Shared links still need an explicit accept/dismiss prompt when the toolbar is collapsed. */}
          <ListViewSharing kind="news" current={currentSavedView} onApply={applySavedView} canCopy={moreOpen} />
          <div className={moreOpen ? 'min-w-0 max-sm:w-full' : 'hidden'}>
            <SavedNewsFilters key={currentUser.id} userId={currentUser.id} definition={currentSavedView}
              selected={selectedSavedView} onSelect={setSelectedSavedView} onApply={applySavedView} />
          </div>
          {moreOpen && (
            <button type="button" onClick={() => setIsArchiveOpen(true)} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50">
              <Archive size={16} aria-hidden="true" />
              الأرشيف القديم
            </button>
          )}
        </div>
      </div>

      </div>
      {/* Bulk Action Bar (when selected) */}
      {bulkResult && (
        <section aria-label="نتيجة الإجراء الجماعي" className="border-y border-slate-200 py-3 space-y-2">
          <p role="status" className="text-sm font-semibold text-slate-800 tabular-nums">نجح: {bulkResult.done}، تعذر: {bulkResult.failures.length}</p>
          <ul className="space-y-1 text-sm text-rose-800">{bulkResult.failures.map(f => <li key={f.id} className="break-words">{f.title}: {f.reason}</li>)}</ul>
          <div className="flex flex-wrap gap-2">
            {bulkResult.failures.length > 0 && <button type="button" disabled={bulkSubmitting} onClick={() => void runBulkAction(bulkResult.action, bulkResult.failures.map(f => f.id))} className="min-h-11 px-3 border border-slate-300 rounded-lg text-sm inline-flex items-center gap-2 disabled:opacity-50"><RotateCcw className="w-4 h-4" />إعادة محاولة الفاشل فقط</button>}
            <button type="button" onClick={() => setBulkResult(null)} title="إغلاق نتيجة الإجراء الجماعي" aria-label="إغلاق نتيجة الإجراء الجماعي" className="min-h-11 min-w-11 flex items-center justify-center"><X className="w-4 h-4" /></button>
          </div>
        </section>
      )}
      {!reviewMode && selectedIds.length > 0 && (
        <div role="group" aria-label="تحديد الأخبار" className={isClassic
          ? 'workspace-actions sticky top-[var(--workspace-toolbar-height)] z-10 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-900 sm:static'
          : 'workspace-actions sticky top-[var(--workspace-toolbar-height)] z-10 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-2xl border border-blue-200/80 bg-blue-50/60 px-3.5 py-2 text-xs text-slate-900 shadow-2xs sm:static'}>
            {filteredNews.length > pagedNews.length && <button type="button" disabled={bulkSubmitting}
              className="min-h-11 rounded-lg px-2 font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50"
              onClick={() => setSelectedIds(filteredNews.map(item => item.id))}>
              تحديد كل النتائج المحمّلة ({filteredNews.length})
            </button>}
          <div className="flex flex-wrap items-center gap-2">
            <span role="status" aria-live="polite" className="font-bold tabular-nums">{bulkSubmitting ? 'جارٍ تأكيد الإجراء...' : `تم تحديد ${countLabel(selectedIds.length, AR.news)}`}</span>
            <button type="button" disabled={bulkSubmitting} onClick={() => setSelectedIds([])} aria-label="إلغاء تحديد الأخبار"
              title="إلغاء التحديد" className="min-h-11 min-w-11 flex items-center justify-center rounded-lg hover:bg-slate-200 disabled:opacity-50"><X className="w-4 h-4" /></button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canApprove && (
              <button
                type="button"
                onClick={() => {
                  void runBulkAction('APPROVE');
                }}
                disabled={bulkSubmitting || !approvalCount}
                title="اعتماد الأخبار قيد المراجعة فقط مع إبقاء الجدولة"
                className="min-h-11 px-3 py-1.5 bg-blue-600 text-white hover:bg-blue-700 rounded-xl font-semibold disabled:opacity-50"
              >
                اعتماد المحدد
              </button>
            )}
            {canApprove && approvalCount < selectedIds.length && <span className="text-xs">قيد المراجعة {approvalCount} من {selectedIds.length} · تُستثنى المجدولة</span>}
            {canPublish && (
              <button
                type="button"
                onClick={() => {
                  void runBulkAction('PUBLISH');
                }}
                disabled={bulkSubmitting}
                className="min-h-11 px-3 py-1.5 border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 rounded-xl font-semibold disabled:opacity-50"
              >
                نشر المحدد
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                void runBulkAction('ARCHIVE');
              }}
              disabled={bulkSubmitting}
              className="min-h-11 px-3 py-1.5 border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 rounded-xl font-semibold disabled:opacity-50"
            >
              أرشفة المحدد
            </button>
            {canDelete && (
              <button
                type="button"
                onClick={() => {
                  void runBulkAction('DELETE');
                }}
                disabled={bulkSubmitting}
                className="min-h-11 px-3 py-1.5 bg-red-600 text-white hover:bg-red-700 rounded-xl font-semibold disabled:opacity-50"
              >
                حذف المحدد
              </button>
            )}
          </div>
        </div>
      )}

      {/* News Table */}
      <div className={splitPreview ? 'grid min-w-0 items-start gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(19rem,32%)]' : undefined}>
      <div className={isClassic
        ? 'midone-news-list-panel min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white'
        : 'midone-panel midone-news-list-panel min-w-0 overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-2xs'}>
        {reviewMode ? (
          <section aria-label="طابور مراجعة الأخبار" className="midone-news-review p-3 sm:p-4 space-y-1">
            <h2 className="text-sm font-bold text-slate-800">طابور المراجعة: {countLabel(reviewQueue.length, { ...AR.news, zero: 'لا أخبار' })}</h2>
            <p className="text-xs text-slate-600">أقرب موعد للبث أولاً، ثم الأولوية ومدة الانتظار. افتح الخبر للمراجعة، وينتقل الاعتماد إلى الخبر التالي.</p>
            <div role="group" aria-label="مرحلة مراجعة الخبر" className="flex flex-wrap gap-1.5 py-2">
              {([
                ['ALL', 'كل المراجعات'], ['QUALITY', 'بانتظار التدقيق'], ['DECISION', 'بانتظار القرار'], ['MINE', 'أراجعها'],
              ] as const).filter(([id]) => id !== 'DECISION' || canApprove).map(([id, label]) => (
                <button key={id} type="button" aria-pressed={activeReviewStage === id}
                  className="min-h-11 rounded-lg border border-slate-200 px-2.5 text-xs font-semibold hover:bg-slate-100 aria-pressed:border-blue-300 aria-pressed:bg-blue-50 aria-pressed:text-blue-900 sm:min-h-8"
                  onClick={() => { setDeskFilter(null); setReviewStage(id); setPage(0); }}>
                  {label} <span className="ms-1 tabular-nums">{reviewStages[id].length}</span>
                </button>
              ))}
            </div>
            {reviewQueue.length === 0 ? (
              <div className="py-8 text-center text-sm text-slate-600">
                {searchQuery.trim() ? `لا نتائج لـ«${searchQuery.trim()}» في طابور المراجعة.` : 'لا توجد أخبار تنتظر المراجعة ضمن الفلاتر الحالية.'}
                <DidYouMean suggestion={correction} onPick={applySearch} className="mt-2" />
              </div>
            ) : (
              <ul className="divide-y divide-slate-100">
                {reviewQueue.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE).map((item) => {
                  const submitted = submittedForReview(item);
                  const minutes = Math.max(0, Math.floor((reviewNow - Date.parse(submitted)) / 60000)) || 0;
                  const pInfo = priorityBadgeInfo[item.priority] || { label: item.priority, variant: 'default' as const };
                  const lock = lockByNewsId.get(item.id);
                  const deadline = deadlineById.get(item.id)!;
                  return (
                    <li key={item.id} data-news-id={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                      <button type="button" onClick={() => onReviewNews(item.id, reviewQueue.map((n) => n.id))} className="min-h-11 text-right font-semibold text-blue-700 hover:underline flex-1 min-w-[12rem] break-words">
                        <Highlight text={item.title} query={searchQuery} />
                      </button>
                      <Badge variant={pInfo.variant} size="sm">{pInfo.label}</Badge>
                      <span className={`text-xs break-words ${deadline.overdue ? 'text-red-700' : 'text-slate-600'}`}>
                        {reviewDeadlineLabel(deadline, reviewNow)}{deadline.destination ? ` · ${deadline.destination.title}` : ''}
                      </span>
                      {item.authorName && <span className="text-xs text-slate-600">{item.authorName}</span>}
                      {lock && <span className="text-2xs font-bold text-amber-700">يحرره الآن: {lock.userName}</span>}
                      {dataStore.hasPendingWrite('news', item.id)
                        ? <span className="text-xs font-bold text-amber-800">بانتظار تأكيد الخادم</span>
                        : isQualityPassed(item) && <span className="text-2xs font-bold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800">اجتازت التدقيق</span>}
                      {(() => {
                        const claim = activeReviewClaim(item);
                        return claim && claim.userId !== currentUser.id ? <span className="text-2xs font-bold text-slate-700">يراجعها {claim.userName}</span> : null;
                      })()}
                      <span className="text-xs text-slate-600 tabular-nums" title={new Date(submitted).toLocaleString(appLocale(), zoneOptions())}>
                        بانتظار المراجعة منذ {minutes < 60 ? countLabel(minutes, { ...AR.minute, zero: 'أقل من دقيقة' }) : countLabel(Math.floor(minutes / 60), AR.hour)}
                      </span>
                      <button type="button" onClick={event => showPreview(item, event.currentTarget)} className="min-h-11 min-w-11 flex items-center justify-center text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg" title="معاينة وسجل التدقيق" aria-label="معاينة وسجل التدقيق">
                        <Eye className="w-4 h-4" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        ) : (
        <div className="midone-news-table-wrap overflow-x-auto">
          <SizedTable preference="news" deferDefaultMeasurement data-news-list data-density={listPreferences.density} className="workspace-dense-table max-sm:border-separate max-sm:border-spacing-y-2 max-sm:[&_tbody_tr]:outline max-sm:[&_tbody_tr]:outline-slate-200 max-sm:[&_tbody_tr]:-outline-offset-1 max-sm:[&_tbody_tr]:rounded-lg w-full table-fixed text-right text-xs sm:table-auto">
            <thead>
              <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-600 font-bold">
                <th scope="col" className="w-13 px-1 text-center sm:w-10 sm:px-3">
                  <SelectionCheckbox label="تحديد صفحة الأخبار" checked={pageSelection > 0 && pageSelection === pagedNews.length}
                    mixed={pageSelection > 0 && pageSelection < pagedNews.length} disabled={bulkSubmitting || !pagedNews.length} onChange={togglePageSelection} />
                </th>
                <SortTh className={splitPreview ? 'px-2 sm:py-3.5' : 'px-2 sm:min-w-[14rem] sm:px-4 sm:py-3.5 2xl:min-w-[16rem]'} label="عنوان الخبر والموضوع" sortKey="title" compactTouchSort sizeControl={<TableSizeGrip axis="column" id="title" label="عنوان الخبر والموضوع" min={160} compactTouch="start" />} sort={sort} onSort={toggleSort} />
                {!splitPreview && showColumn('category') && <SortTh className="py-3.5 px-3 whitespace-nowrap hidden xl:table-cell" label="القسم" sortKey="category" sizeControl={<TableSizeGrip axis="column" id="category" label="القسم" />} sort={sort} onSort={toggleSort} />}
                {!splitPreview && showColumn('priority') && <SortTh className="py-3.5 px-3 whitespace-nowrap hidden xl:table-cell" label="الأولوية" sortKey="priority" sizeControl={<>
                    <TableColumnFilter label="أولوية الخبر" value={selectedPriority} allLabel="جميع الأولويات" options={newsPriorityFilterOptions} onChange={setSelectedPriority} />
                    <TableSizeGrip axis="column" id="priority" label="الأولوية" min={108} />
                  </>} sort={sort} onSort={toggleSort} defaultDir="desc" />}
                {!splitPreview && showColumn('author') && <SortTh className="py-3.5 px-3 whitespace-nowrap hidden xl:table-cell" label="المصدر / المحرر" sortKey="author" sizeControl={<TableSizeGrip axis="column" id="author" label="المصدر / المحرر" />} sort={sort} onSort={toggleSort} />}
                <SortTh className="py-3.5 px-3 whitespace-nowrap hidden sm:table-cell" label="الحالة" sortKey="status" sizeControl={<TableSizeGrip axis="column" id="status" label="الحالة" />} sort={sort} onSort={toggleSort} />
                {!splitPreview && showColumn('updatedAt') && <SortTh className="py-3.5 px-3 whitespace-nowrap text-center hidden md:table-cell" label="آخر تحديث" sortKey="updatedAt" sizeControl={<TableSizeGrip axis="column" id="updatedAt" label="آخر تحديث" />} sort={sort} onSort={toggleSort} defaultDir="desc" />}
                <th className="sticky end-0 z-[1] w-13 bg-slate-50 px-1 text-center sm:w-24 sm:px-3 sm:py-3.5 xl:w-auto 2xl:static 2xl:bg-transparent" aria-label="إجراءات">إجراءات<TableSizeGrip axis="column" id="actions" label="إجراءات" min={120} /></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-800">
              {filteredNews.length > 0 && (
                pagedNews.map((item) => {
                  const lock = lockByNewsId.get(item.id);
                  const deadline = deadlineById.get(item.id)!;
                  const sInfo = fieldIntake(item) ? { label: 'وارد الميدان', variant: 'info' as const } : statusBadgeInfo[item.status] || { label: item.status, variant: 'default' };
                  const pInfo = priorityBadgeInfo[item.priority] || { label: item.priority, variant: 'default' };
                  const isSelected = selectedIds.includes(item.id);

                  return (
                    <tr
                      key={item.id}
                      data-news-id={item.id}
                      className={`transition-colors ${
                        isSelected || previewId === item.id ? 'bg-blue-50 hover:bg-blue-100/70' : 'hover:bg-slate-50/80'
                      }`}
                    >
                      {/* Select */}
                      <td className="px-1 text-center sm:px-3 sm:py-3.5">
                        <button
                          type="button"
                          disabled={bulkSubmitting}
                          onClick={() => toggleSelectOne(item.id)}
                          role="checkbox"
                          aria-checked={isSelected}
                          aria-label={`تحديد الخبر: ${item.title}`}
                          className="min-h-11 min-w-11 inline-flex items-center justify-center text-slate-500 hover:text-slate-700"
                        >
                          {isSelected ? (
                            <CheckSquare className="w-4 h-4 text-blue-600" />
                          ) : (
                            <Square className="w-4 h-4" />
                          )}
                        </button>
                      </td>

                      {/* Title */}
                      <td className="px-2 py-2.5 sm:px-4 sm:py-3.5">
                        <TableSizeGrip axis="row" id={item.id} label={item.title} />
                        <div className="flex flex-col items-start gap-1 sm:flex-row sm:gap-2">
                          {(isUnderEmbargo(item) || item.isBreaking) && (
                            <div className="order-last flex flex-wrap items-start gap-1 sm:order-none sm:flex-nowrap sm:gap-2">
                              {isUnderEmbargo(item) && (
                                <span className="inline-flex items-center gap-1 text-2xs font-bold px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200" title={item.embargoNote || ''}>
                                  محظور حتى {newsTimeLabel(item.embargoUntil!)}
                                </span>
                              )}
                              {item.isBreaking && <Badge variant="danger" size="sm" dot className="shrink-0 mt-0.5">عاجل</Badge>}
                            </div>
                          )}
                          <div className="min-w-0 max-w-full">
                            <button type="button"
                              onClick={event => showPreview(item, event.currentTarget)}
                              aria-expanded={previewId === item.id}
                              data-testid="news-preview-title"
                              className="block min-h-11 w-full rounded text-right text-base leading-snug font-bold wrap-anywhere text-slate-800 hover:text-blue-700 hover:underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 aria-expanded:text-blue-700 sm:min-h-0 sm:text-xs"
                            >
                              <Highlight text={item.title} query={searchQuery} />
                            </button>
                            <span className={`mt-0.5 text-2xs text-slate-500 ${searchQuery.trim() ? 'line-clamp-1' : 'hidden sm:line-clamp-1'}`}>
                              <Highlight text={item.summary} query={searchQuery} />
                            </span>
                            {/* Below 1280px (tablets, laptops with the sidebar) the category, priority, author and time columns fold in here. */}
                            <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 sm:hidden">
                              <Badge variant={sInfo.variant} size="sm"><span ref={statusRef('small' + item.id,item.status)}>{sInfo.label}</span></Badge>
                              {!isClassic && !splitPreview && showColumn('updatedAt') && item.updatedAt && (
                                <time dateTime={item.updatedAt} className="text-2xs tabular-nums text-slate-600">
                                  {new Date(item.updatedAt).toLocaleString(appLocale(), { ...zoneOptions(), day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                                </time>
                              )}
                            </span>
                            <span className={splitPreview ? "mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-700" : "mt-1 hidden flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-slate-700 sm:flex xl:hidden"}>
                              {showColumn('category') && <span className="font-semibold text-slate-600">{item.categoryName}</span>}
                              {showColumn('priority') && <Badge variant={pInfo.variant} size="sm">
                                {pInfo.label}
                              </Badge>}
                              {showColumn('author') && item.authorName && <span>{item.authorName}</span>}
                              {showColumn('updatedAt') && item.updatedAt && (
                                <span className={splitPreview ? "tabular-nums" : "md:hidden tabular-nums"}>
                                  {new Date(item.updatedAt).toLocaleString(appLocale(), { ...zoneOptions(), day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                                </span>
                              )}
                            </span>
                            {item.deskAssignment && <span className="block text-xs text-slate-700">المحرر المكلّف {item.deskAssignment.userName}</span>}
                            {item.revisionFollowup && !item.revisionFollowup.completedAt && <span className="block text-xs text-amber-800">التعديل لدى {item.revisionFollowup.userName} · {item.revisionFollowup.receivedAt ? 'استلم' : 'بانتظار الاستلام'}</span>}
                            {dataStore.hasPendingWrite('news', item.id) ? <span className="block text-xs font-bold text-amber-800">بانتظار تأكيد الخادم</span>
                              : item.deskReceipt && <span className="block text-xs text-slate-700">أكّد الاستلام {item.deskReceipt.userName}</span>}
                            {isBreakingLive(item) && item.breakingUntil && <span className="block text-xs text-rose-700">ينتهي على شريط مدار في {newsTimeLabel(item.breakingUntil)}</span>}
                            {item.status === 'SCHEDULED' && item.scheduledDate && (
                              <span className="inline-flex items-center gap-1 mt-1 me-1 text-2xs font-bold text-sky-700 bg-sky-50 border border-sky-200 px-1.5 py-0.5 rounded">
                                <Clock className="w-3 h-3" />
                                ينشر في {newsTimeLabel(item.scheduledDate)}
                              </span>
                            )}
                            {lock && (
                              <span className="inline-flex items-center gap-1 mt-1 text-2xs font-bold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                                <Lock className="w-3 h-3" />
                                يحرره الآن: {lock.userName}
                              </span>
                            )}
                          </div>
                        </div>
                      </td>

                      {/* Category */}
                      {!splitPreview && showColumn('category') && <td className="py-3.5 px-3 hidden xl:table-cell">
                        {(() => {
                          const catObj = (categories || []).find(
                            (c) => c.nameAr === item.categoryName || c.id === item.categoryId
                          );
                          const color = catObj?.colorCode || catObj?.color || '#2563eb';
                          return (
                            <span
                              className="px-2 py-0.5 rounded-md text-2xs font-bold border inline-flex items-center gap-1.5"
                              style={{
                                backgroundColor: 'var(--color-slate-50)',
                                color: 'var(--color-slate-800)',
                                borderColor: `${color}30`,
                              }}
                            >
                              <span
                                className="w-1.5 h-1.5 rounded-full shrink-0"
                                style={{ backgroundColor: color }}
                              />
                              <span>{item.categoryName || catObj?.nameAr}</span>
                            </span>
                          );
                        })()}
                      </td>}

                      {/* Priority */}
                      {!splitPreview && showColumn('priority') && <td className="py-3.5 px-3 hidden xl:table-cell">
                        <Badge variant={pInfo.variant} size="sm">
                          {pInfo.label}
                        </Badge>
                      </td>}

                      {/* Source / Author */}
                      {!splitPreview && showColumn('author') && <td className="py-3.5 px-3 hidden xl:table-cell">
                        <div className="text-2xs">
                          <span className="text-slate-800 font-semibold block">{item.sourceName}</span>
                          <span className="text-slate-500 block">{item.authorName}</span>
                        </div>
                      </td>}

                      {/* Status */}
                      <td className="py-3.5 px-3 hidden sm:table-cell">
                        <Badge variant={sInfo.variant} size="sm">
                          <span ref={statusRef('wide' + item.id,item.status)}>{sInfo.label}</span>
                        </Badge>
                      </td>

                      {/* Last update */}
                      {!splitPreview && showColumn('updatedAt') && <td className="py-3.5 px-3 text-center text-2xs text-slate-500 whitespace-nowrap tabular-nums hidden md:table-cell" title={item.updatedAt ? new Date(item.updatedAt).toLocaleString(appLocale(), zoneOptions()) : ''}>
                        {item.updatedAt ? new Date(item.updatedAt).toLocaleString(appLocale(), { ...zoneOptions(), day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'}
                      </td>}

                      {/* Actions stay in view (sticky) while a narrow table scrolls. */}
                      <td className="sticky end-0 z-[1] bg-white px-1 text-center sm:px-3 sm:py-3.5 2xl:static 2xl:bg-transparent">
                        {(() => {
                          const secondaryActions = secondaryActionsFor(item);
                          const menuOpen = rowMenu?.item.id === item.id;
                          return (
                            <div className="news-row-actions flex flex-wrap items-center justify-center gap-0.5 sm:min-w-[4.75rem] xl:min-w-0 xl:flex-nowrap">
                              {/* Quick Preview (on phones the title itself opens it) */}
                              <button
                                type="button"
                                onClick={event => showPreview(item, event.currentTarget)}
                                className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 hidden sm:inline-flex items-center justify-center rounded-lg transition-colors text-slate-600 hover:text-slate-900 hover:bg-slate-100"
                                title="معاينة وسجل التدقيق"
                                aria-label="معاينة وسجل التدقيق"
                              >
                                <Eye className="w-4 h-4" aria-hidden="true" />
                              </button>

                              {/* Edit */}
                              <button
                                type="button"
                                onClick={() => onEditNews(item.id)}
                                className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 inline-flex items-center justify-center rounded-lg transition-colors text-blue-700 hover:bg-blue-50"
                                title={lock ? `يحرره الآن ${lock.userName} (فتح للقراءة)` : canEditNewsContent(can, currentUser.id, item) ? 'تحرير الخبر' : 'فتح الخبر للقراءة'}
                                aria-label={lock ? `يحرره الآن ${lock.userName} (فتح للقراءة)` : canEditNewsContent(can, currentUser.id, item) ? 'تحرير الخبر' : 'فتح الخبر للقراءة'}
                              >
                                {canEditNewsContent(can, currentUser.id, item) && !lock ? <Edit2 className="w-4 h-4" aria-hidden="true" /> : <BookOpen className="w-4 h-4" aria-hidden="true" />}
                              </button>

                              {/* Direct unschedule remains inline on scheduled items */}
                              {item.status === 'SCHEDULED' && allowed(item, 'APPROVED') && (
                                <button
                                  type="button"
                                  onClick={() => handleOpenStatusModal(item, 'APPROVED')}
                                  className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 inline-flex items-center justify-center rounded-lg transition-colors text-slate-600 hover:text-blue-700 hover:bg-blue-50"
                                  title="إلغاء الجدولة"
                                  aria-label="إلغاء الجدولة"
                                >
                                  <Undo2 className="w-4 h-4" aria-hidden="true" />
                                </button>
                              )}

                              {/* Overflow menu for secondary workflow and breaking actions */}
                              {secondaryActions.length > 0 && (
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    const trigger = event.currentTarget;
                                    if (menuOpen) {
                                      setRowMenu(null);
                                      return;
                                    }
                                    setRowMenu({ item, rect: trigger.getBoundingClientRect(), trigger, actions: secondaryActions });
                                  }}
                                  className={`min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 inline-flex items-center justify-center rounded-lg transition-colors ${
                                    menuOpen
                                      ? 'bg-blue-50 text-blue-700'
                                      : isBreakingLive(item)
                                      ? 'text-red-700 bg-red-50 hover:bg-red-100'
                                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                                  }`}
                                  aria-label="المزيد من الإجراءات"
                                  title="المزيد من الإجراءات"
                                  aria-haspopup="menu"
                                  aria-expanded={menuOpen}
                                >
                                  <MoreHorizontal className="w-4 h-4" aria-hidden="true" />
                                </button>
                              )}

                              {/* Delete */}
                              {canDelete && (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(item.id)}
                                  className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 inline-flex items-center justify-center rounded-lg transition-colors text-slate-600 hover:text-red-700 hover:bg-red-50"
                                  aria-label="نقل إلى سلة المحذوفات"
                                  title="نقل إلى سلة المحذوفات"
                                >
                                  <Trash2 className="w-4 h-4" aria-hidden="true" />
                                </button>
                              )}
                            </div>
                          );
                        })()}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </SizedTable>
          {/* A mobile colspan for hidden columns would squeeze the title under the sticky actions. */}
          {filteredNews.length === 0 && (
            <div role="status" className="break-words px-4 py-10 text-center text-xs leading-6 text-slate-600">
              {searchQuery.trim() ? `لا نتائج لـ«${searchQuery.trim()}» ضمن الفلاتر الحالية.` : activeTab === 'BREAKING' && !anyFilter ? 'لا عاجل على شريط مدار الآن. يُضاف الخبر المنشور من قائمة «المزيد» في عمود الإجراءات.' : 'لا أخبار مطابقة للتصنيف أو الفلاتر المحددة.'}
              <DidYouMean suggestion={correction} onPick={applySearch} className="mt-2" />
              {anyFilter && (
                <button type="button" onClick={() => { resetFilters(); document.getElementById('news-list-search-input')?.focus(); }} className="block mx-auto mt-3 min-h-11 px-4 text-blue-600 font-semibold">
                  مسح البحث والفلاتر
                </button>
              )}
            </div>
          )}
        </div>
        )}
        {pageCount > 1 && (
          <div className="midone-news-pagination flex items-center justify-between px-4 py-3 border-t border-slate-100 text-xs">
            <span className="text-slate-500 tabular-nums">
              {currentPage * PAGE_SIZE + 1}–{Math.min((currentPage + 1) * PAGE_SIZE, listRows.length)} من {listRows.length}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={currentPage === 0}
                onClick={() => changePage(currentPage - 1)}
                className="min-h-11 sm:min-h-9 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 disabled:opacity-40 font-bold"
              >
                السابق
              </button>
              <span className="px-2 font-mono tabular-nums">
                {currentPage + 1} من {pageCount}
              </span>
              <button
                type="button"
                disabled={currentPage >= pageCount - 1}
                onClick={() => changePage(currentPage + 1)}
                className="min-h-11 sm:min-h-9 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 disabled:opacity-40 font-bold"
              >
                التالي
              </button>
            </div>
          </div>
        )}
      </div>

      {previewNews && (() => {
        const editorLock = lockByNewsId.get(previewNews.id);
        const editorId = editorLock?.userId ?? previewNews.editorId ?? previewNews.authorId;
        const editor = apiService.getUsers().find(person => person.id === editorId);
        const editorLocation = editor?.stationId ? stationName(stationsOf(apiService.getSettings()), editor.stationId) : undefined;
        return <NewsPreview key={previewNews.id} news={previewNews} user={currentUser}
          statusLabel={statusBadgeInfo[previewNews.status]?.label ?? previewNews.status} statusVariant={statusBadgeInfo[previewNews.status]?.variant}
          activeEditor={editorLock?.userName} editorStation={editorLocation}
          canEdit={canEditNewsContent(can, currentUser.id, previewNews) && (!editorLock || editorLock.userId === currentUser.id)}
          sideBySide={splitPreview} panelRef={previewPanelRef} onClose={closePreview}
          onOpen={id => { setPreviewId(null); onEditNews(id); }} />;
      })()}
      </div>

      {/* Status Change with Comment Modal */}
      <Modal
        isOpen={!!statusModalNews}
        onClose={() => { if (!statusSubmitting) setStatusModalNews(null); }}
        title={unscheduling ? 'إلغاء جدولة النشر' : 'تحديث الحالة التحريرية وسير العمل'}
        subtitle={statusModalNews?.title}
        maxWidth="md"
      >
        <div className="space-y-4">
          <div>
            <p className="block text-xs font-bold text-slate-700 mb-1">
              {unscheduling ? 'موعد النشر الحالي' : 'الحالة المستهدفة'}
            </p>
            <div className="p-2.5 bg-blue-50 text-blue-900 rounded-lg text-xs font-bold">
              {unscheduling ? <>{statusModalNews?.scheduledDate ? newsTimeLabel(statusModalNews.scheduledDate) : 'غير متاح'} · سيُلغى النشر التلقائي ويعود الخبر إلى «معتمد».</> : statusBadgeInfo[targetStatus]?.label}
            </div>
          </div>

          {targetStatus === 'APPROVED' && !unscheduling && statusModalNews && <NewsAttribution item={statusModalNews} />}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="news-status-comment-textarea" className="block text-xs font-bold text-slate-700">
                {exception ? 'سبب تجاوز التدقيق للعاجل (مطلوب، ٥٠٠ حرف على الأكثر)' : 'ملاحظات أو تعليق التحرير (يسجل في سجل التدقيق)'}
              </label>
              {statusComment && (
                <button
                  type="button"
                  onClick={() => setStatusComment('')}
                  className="text-2xs text-slate-500 hover:text-slate-600"
                >
                  مسح الملاحظة
                </button>
              )}
            </div>
            {targetStatus === 'NEEDS_REVISION' && statusModalNews && <RevisionRecipient item={statusModalNews}
              value={revisionUserId} onChange={setRevisionUserId} disabled={statusSubmitting} />}
            <textarea
              id="news-status-comment-textarea"
              rows={3}
              value={statusComment}
              disabled={statusSubmitting}
              onChange={(e) => setStatusComment(e.target.value)}
              placeholder={exception ? 'لماذا يتطلب هذا العاجل اعتمادًا استثنائيًا؟' : unscheduling ? 'سبب إلغاء الجدولة (اختياري)' : 'مثال: تمت مراجعة الأرقام وصحة المصادر والتأكد من صياغة العناوين...'}
              className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 leading-relaxed transition-all"
            />
            {!unscheduling && !exception && <div className="flex flex-wrap gap-1.5 mt-2">
              {(targetStatus === 'NEEDS_REVISION'
                ? ['يرجى التأكد من اسم المتحدث الرسمي والمصدر', 'مطلوب استكمال التقرير المرئي المرافق']
                : targetStatus === 'APPROVED' ? ['تم التدقيق اللغوي والمعلوماتي بنجاح'] : []).map((template) => (
                <button
                  key={template}
                  type="button"
                  onClick={() => setStatusComment(template)}
                  className="text-2xs bg-slate-100 hover:bg-blue-50 text-slate-600 hover:text-blue-700 px-2 py-0.5 rounded-md transition-colors"
                >
                  +{template}
                </button>
              ))}
            </div>}
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setStatusModalNews(null)}
              disabled={statusSubmitting}
              className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl"
            >
              إلغاء
            </button>
            <button
              type="button"
              onClick={handleConfirmStatusChange}
              disabled={statusSubmitting || ((exception || ['NEEDS_REVISION', 'REJECTED'].includes(targetStatus)) && !statusComment.trim())}
              title={['NEEDS_REVISION', 'REJECTED'].includes(targetStatus) && !statusComment.trim() ? 'اكتب ملاحظات للكاتب أولاً' : undefined}
              className="px-4 py-2 text-xs font-bold bg-blue-600 text-white rounded-xl hover:bg-blue-700 shadow-xs disabled:opacity-50"
            >
              {statusSubmitting ? 'جارٍ تأكيد التحديث...' : unscheduling ? 'تأكيد إلغاء الجدولة' : exception ? 'تأكيد الاعتماد الاستثنائي' : 'تأكيد التحديث'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Delete Confirmation Dialog */}
      <ConfirmDialog
        isOpen={!!confirmDeleteId}
        onClose={() => setConfirmDeleteId(null)}
        onConfirm={() => {
          if (confirmDeleteId) onDeleteNews(confirmDeleteId);
          setConfirmDeleteId(null);
        }}
        title="نقل الخبر إلى سلة المحذوفات"
        message="سيختفي الخبر من القوائم وشريط العاجل، ويمكن لمن يملك صلاحية الحذف استعادته من «سلة المحذوفات»."
        confirmLabel="نقل إلى السلة"
        isDestructive
      />

      {rowMenu && typeof document !== 'undefined' && createPortal(
        (() => {
          const menuWidth = Math.min(240, window.innerWidth - 24);
          const left = Math.min(Math.max(12, rowMenu.rect.left), window.innerWidth - menuWidth - 12);
          const estimatedHeight = Math.min(280, rowMenu.actions.length * 48 + 16);
          const openUpwards = window.innerHeight - rowMenu.rect.bottom < estimatedHeight + 8 && rowMenu.rect.top >= estimatedHeight + 8;
          return (
            <div
              dir="rtl"
              data-news-row-menu
              role="menu"
              aria-label={`إجراءات الخبر: ${rowMenu.item.title}`}
              style={{
                left,
                width: menuWidth,
                ...(openUpwards ? { bottom: window.innerHeight - rowMenu.rect.top + 4 } : { top: rowMenu.rect.bottom + 4 }),
              }}
              className="fixed z-50 space-y-0.5 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg"
            >
              {rowMenu.actions.map((action) => {
                const Icon = action.icon;
                return (
                  <button
                    key={action.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setRowMenu(null);
                      action.onSelect();
                    }}
                    className={`flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-start text-xs font-semibold transition-colors focus-visible:ring-2 focus-visible:ring-blue-600 ${
                      action.danger
                        ? 'text-red-700 hover:bg-red-50'
                        : 'text-slate-700 hover:bg-blue-50 hover:text-blue-800'
                    }`}
                  >
                    <Icon className="size-4 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 break-words">{action.label}</span>
                  </button>
                );
              })}
            </div>
          );
        })(),
        document.body
      )}
    </div>
  );
};

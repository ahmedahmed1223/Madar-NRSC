import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowUpLeft, BookmarkPlus, CheckCircle2, ClipboardCheck, Clock, FileText, ListChecks, MessageSquareText, Plus, Radio, Search, Sparkles, Tv } from 'lucide-react';
import { AiNewsCoPilotModal } from '../components/editor/AiNewsCoPilotModal';
import { episodeStatusInfo } from '../components/episodes/episodeDetails';
import { Badge } from '../components/common/Badge';
import { StudioConversation } from '../components/preparation/StudioConversation';
import { AssistantEntry } from '../components/aiWorkspace/AssistantEntry';
import { StudioIdeaBank, type IdeaProgrammeOption, type IdeaSeed } from '../components/preparation/StudioIdeaBank';
import { Modal } from '../components/common/Modal';
import { AiStudioQualityCenter } from '../components/settings/aiStudioQuality/AiStudioQualityCenter';
import { ProgramsStudioPanel } from '../components/preparation/programmes/ProgramsStudioPanel';
import { EvidenceSearchPanel } from '../components/preparation/evidence/EvidenceSearchPanel';
import type { StudioEvidenceHit } from '../shared/studioEvidence';
import { CoverageResearchPanel } from '../components/stories/CoverageResearchPanel';
import { CoverageRelationsPanel } from '../components/stories/CoverageRelationsPanel';
import { CoverageFollowUpPanel } from '../components/stories/CoverageFollowUpPanel';
import { WireEditorialIdeaModal } from '../components/news/WireEditorialIdeaModal';
import { RisingWireStories } from '../components/news/RisingWireStories';
import { useUiStyle } from '../hooks/useUiStyle';
import { dataStore } from '../services/dataStore';
import { apiService } from '../services/api';
import { confirmDialog } from '../services/dialogs';
import { routeToPath, type EpisodeStage } from '../services/router';
import { RbacService } from '../services/rbacService';
import { arabicDate, localDateString } from '../shared/dates';
import { canEditNewsContent, NEWS_STATUS_LABELS, plainText } from '../shared/newsWorkflow';
import { matchesQuery } from '../shared/search';
import { stationGroupsOf, stationScope, stationsOf } from '../shared/stations';
import type { Episode, NewsItem, Program, Story, User, WireItem } from '../types';

type Kind = 'news' | 'programmes';
type Panel = 'queue' | 'record' | 'sources' | 'assistant' | 'ideas';
type QueueScope = 'mine' | 'available';
type Mode = 'IDEAS' | 'QUESTIONS' | 'GUESTS' | 'PROOFREAD';
type WorkRecord = {
  id: string;
  title: string;
  detail?: string;
  status: string;
  statusLabel: string;
  day?: string;
  stationId?: string;
  mine: boolean;
  href: string;
};
type Props = {
  kind: Kind;
  databaseId: string | null;
  user: User;
  news: NewsItem[];
  stories: Story[];
  wires: WireItem[];
  episodes: Episode[];
  programs: Program[];
  onNavigate: (href: string) => void;
  onCreateEpisode: () => void;
};

const panels: { id: Panel; label: string; wide?: string; icon: typeof FileText; target: string }[] = [
  { id: 'queue', label: 'قائمة العمل', icon: ListChecks, target: 'prep-queue' },
  { id: 'record', label: 'المراجعة', icon: FileText, target: 'prep-record' },
  { id: 'sources', label: 'المصادر', wide: 'البحث التحريري', icon: Search, target: 'prep-sources' },
  { id: 'ideas', label: 'الأفكار', wide: 'بنك الأفكار', icon: BookmarkPlus, target: 'studio-ideas-title' },
  { id: 'assistant', label: 'المساعد', wide: 'تحدث مع المساعد', icon: MessageSquareText, target: 'studio-assistant' },
];
const closedNews = new Set(['PUBLISHED', 'ARCHIVED', 'REJECTED']);
const closedEpisodes = new Set(['BROADCASTED', 'ARCHIVED', 'CANCELLED']);
const pageSize = 12;
const stages: { id: EpisodeStage; label: string; detail: (episode: Episode) => string | number }[] = [
  { id: 'plan', label: 'فكرة الحلقة', detail: episode => episode.brief?.idea ? 'مسجّلة' : 'بحاجة إلى إعداد' },
  { id: 'guests', label: 'الضيوف', detail: episode => episode.guests?.length || 0 },
  { id: 'questions', label: 'الأسئلة', detail: episode => episode.questions?.length || 0 },
  { id: 'script', label: 'نص المقدّم', detail: episode => episode.introScript?.trim() ? 'مسجّل' : 'بحاجة إلى إعداد' },
  { id: 'rundown', label: 'الرانداون', detail: episode => (episode.rundown ?? episode.rundownSegments)?.length || 0 },
];
function recordDay(date: string | undefined) {
  if (!date) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const parsed = new Date(date);
  return Number.isFinite(parsed.getTime()) ? localDateString(parsed) : undefined;
}
const input = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-800';
const panel = 'min-w-0 rounded-xl border border-slate-200 bg-white';
const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50';

type Target = Pick<WorkRecord, 'id' | 'stationId'>;

function restoredContext(key: string | null): { selection: Target | null; scope: QueueScope } {
  const fallback = { selection: null, scope: 'mine' as const };
  if (!key) return fallback;
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(key) || 'null');
    return (stored?.selection === null || typeof stored?.selection?.id === 'string') && ['mine', 'available'].includes(stored.scope)
      ? { selection: stored.selection, scope: stored.scope } : fallback;
  } catch { return fallback; }
}

export function PreparationStudioView(props: Props) {
  const { user, databaseId, kind } = props;
  const key = JSON.stringify([kind, databaseId, user.id, user.stationId, user.departmentId, user.customRoleId, user.role]);
  return <Studio key={key} {...props} resumeKey={databaseId ? `madar:preparation:${key}` : null} />;
}

function Studio({ kind, resumeKey, user, news, stories, wires, episodes, programs, onNavigate, onCreateEpisode }: Props & { resumeKey: string | null }) {
  const { isClassic } = useUiStyle();
  const [restored] = useState(() => restoredContext(resumeKey));
  const [selection, setSelection] = useState(restored.selection);
  const [scope, setScope] = useState<QueueScope>(restored.scope);
  const [todayOnly, setTodayOnly] = useState(false);
  const [stationId, setStationId] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [shortcut, setShortcut] = useState('');
  const [page, setPage] = useState(0);
  const [activePanel, setActivePanel] = useState<Panel>('record');
  const [conversationVisited, setConversationVisited] = useState(false);
  const [ideasVisited, setIdeasVisited] = useState(false);
  const [evidence, setEvidence] = useState<StudioEvidenceHit[]>([]);
  const [sourceRevision, setSourceRevision] = useState(0);
  const [coverageOpen, setCoverageOpen] = useState(false);
  const [qualityOpen, setQualityOpen] = useState(false);
  const [qualityDirty, setQualityDirty] = useState(false);
  const closeQuality = async () => {
    if (qualityDirty && !(await confirmDialog({
      title: 'تعديلات جودة غير محفوظة', message: 'هل تريد تجاهل التعديلات وإغلاق مركز الجودة؟',
      confirmLabel: 'تجاهل التعديلات', cancelLabel: 'متابعة العمل',
    }))) return;
    setQualityOpen(false);
    setQualityDirty(false);
  };
  useEffect(() => dataStore.subscribe(event => {
    if (event.type !== 'data-changed') return;
    if (event.collections.some(name => name === 'settings' || name === 'users' || name === 'roles' || name === 'sources')) {
      setEvidence([]);
      setSourceRevision(revision => revision + 1);
      return;
    }
    const collections = { news: 'news', wire: 'wires', story: 'stories', episode: 'episodes', program: 'programs' } as const;
    setEvidence(items => {
      const retained = items.filter(item => {
        const collection = collections[item.kind];
        if (!event.collections.includes(collection)) return true;
        const row = dataStore.confirmedRow(collection, item.id);
        return !row || (row.v === item.version && !row.d.deletedAt);
      });
      return retained.length === items.length ? items : retained;
    });
  }), []);
  const [ideaSeed, setIdeaSeed] = useState<IdeaSeed>();
  const [ideaWireId, setIdeaWireId] = useState<string | null>(null);
  const [assistant, setAssistant] = useState<{ id: string; mode: Mode; revision: number } | null>(null);
  const reviewTitle = useRef<HTMLHeadingElement>(null);
  const newsroom = kind === 'news';
  const title = newsroom ? 'الإعداد الذكي للأخبار' : 'الإعداد الذكي للبرامج';
  const can = (permission: string) => RbacService.hasPermission(user, permission);
  const opens = (screen: string) => RbacService.canOpenScreen(user, screen);
  const canStartConversation = (newsroom ? ['news.create', 'news.edit_any', 'news.edit_own'] : ['episodes.create', 'episodes.edit']).some(can);
  const canOpenQuality = (newsroom ? ['news.edit_any', 'news.review', 'news.approve'] : ['programs.manage', 'episodes.edit']).some(can);
  const openPanel = (value: Panel, focusTarget?: string) => {
    setActivePanel(value);
    if (value === 'assistant') setConversationVisited(true);
    if (value === 'ideas') setIdeasVisited(true);
    if (focusTarget) window.requestAnimationFrame(() => document.getElementById(focusTarget)?.focus());
  };
  const keepIdea = (seed: IdeaSeed) => {
    setIdeaWireId(null);
    setIdeaSeed(seed);
    openPanel('ideas', 'studio-ideas-title');
  };
  const records = useMemo((): WorkRecord[] => {
    if (newsroom) return news.filter(item => !item.deletedAt && !closedNews.has(item.status)).map(item => ({
      id: item.id, title: item.title, detail: item.categoryName,
      status: item.status, statusLabel: NEWS_STATUS_LABELS[item.status] || 'غير محددة',
      day: recordDay(item.updatedAt), stationId: item.stationId, mine: item.authorId === user.id || item.editorId === user.id,
      href: `/news/${encodeURIComponent(item.id)}`,
    })).sort((a, b) => (b.day || '').localeCompare(a.day || ''));
    const programById = new Map(programs.map(program => [program.id, program]));
    return episodes.filter(item => !item.deletedAt && !closedEpisodes.has(item.status)).map(item => {
      const program = programById.get(item.programId);
      return {
        id: item.id, title: item.title, detail: program?.name || item.programName,
        status: item.status, statusLabel: episodeStatusInfo(item.status).label, day: recordDay(item.broadcastDate),
        stationId: item.stationId || program?.stationId,
        mine: [item.producerId, item.presenterId, program?.producerId, program?.presenterId].includes(user.id)
          || (program?.teamMembers || []).includes(user.id),
        href: `/episodes/${encodeURIComponent(item.id)}`,
      };
    }).sort((a, b) => (a.day || '9999').localeCompare(b.day || '9999'));
  }, [news, episodes, programs, newsroom, user.id]);
  const settings = apiService.getSettings();
  const stations = stationsOf(settings);
  const stationIds = stationScope(stations, user, stationGroupsOf(settings));
  const canSeeStation = (id?: string) => !id || can('system.settings') || stationIds.has(id);
  const stationOptions = stations.filter(station => canSeeStation(station.id));
  const programmeOptions: IdeaProgrammeOption[] = ideasVisited && !newsroom ? programs.flatMap(program => {
    if (program.status === 'ARCHIVED' || program.deletedAt || (program.stationId && program.stationId !== user.stationId)) return [];
    const savedProgram = dataStore.confirmedRow('programs', program.id);
    return savedProgram ? [{ programId: program.id, programVersion: savedProgram.v, name: program.name }] : [];
  }) : [];
  const queue = records.filter(item => canSeeStation(item.stationId) && (scope === 'available' || item.mine));
  const collection = newsroom ? 'news' : 'episodes';
  const today = localDateString();
  const atStation = queue.filter(item => !stationId || item.stationId === stationId);
  const todayCount = atStation.filter(item => item.day === today).length;
  const statuses = [...new Map(atStation.map(item => [item.status, item.statusLabel]))];
  const episodeById = useMemo(() => new Map(episodes.map(item => [item.id, item])), [episodes]);
  const shortcuts = newsroom ? [
    { id: 'DRAFT', label: 'مسودات الأخبار', test: (item: WorkRecord) => item.status === 'DRAFT' },
    { id: 'UNDER_REVIEW', label: 'قيد المراجعة', test: (item: WorkRecord) => item.status === 'UNDER_REVIEW' },
    { id: 'NEEDS_REVISION', label: 'معادة للتعديل', test: (item: WorkRecord) => item.status === 'NEEDS_REVISION' },
  ] : [
    { id: 'today', label: 'حلقات اليوم', test: (item: WorkRecord) => item.day === today },
    { id: 'brief', label: 'بحاجة إلى موجز', test: (item: WorkRecord) => {
      const value = episodeById.get(item.id);
      return !value?.brief?.idea?.trim() && !value?.description?.trim();
    } },
    { id: 'rundown', label: 'بدون رانداون', test: (item: WorkRecord) => {
      const value = episodeById.get(item.id);
      return !(value?.rundown ?? value?.rundownSegments)?.length;
    } },
  ];
  const shortcutFilter = shortcuts.find(item => item.id === shortcut)?.test;
  const filtered = atStation.filter(item => (!todayOnly || item.day === today) && (!shortcutFilter || shortcutFilter(item)) &&
    (!status || item.status === status) && matchesQuery(query, item.title, item.detail, item.statusLabel));
  const lastPage = Math.max(0, Math.ceil(filtered.length / pageSize) - 1);
  const currentPage = Math.min(page, lastPage);
  const selected = selection ? filtered.find(item => item.id === selection.id && item.stationId === selection.stationId) : undefined;
  const article = selected && newsroom ? news.find(item => item.id === selected.id) : undefined;
  const episode = selected && !newsroom ? episodes.find(item => item.id === selected.id) : undefined;
  const primaryPath = newsroom ? '/news' : '/episodes';
  const saved = selected ? dataStore.confirmedRow(collection, selected.id) : null;
  const savedDraft = article && saved?.d.status === 'DRAFT' && saved.d.updatedAt === article.updatedAt;
  const canAsk = Boolean(saved && (article
    ? canEditNewsContent(can, user.id, article)
    : episode && can('episodes.edit') && (selected?.mine || can('programs.manage'))));
  const canOpenSelected = opens(newsroom ? 'news-editor' : 'episode-workspace');
  const articleText = article ? plainText(article.content || '') : '';
  const linkedWire = article?.wireId && opens('wires') ? wires.find(item => item.id === article.wireId) : undefined;
  const linkedCoverage = article?.storyId && opens('stories') ? stories.find(item => item.id === article.storyId && canSeeStation(item.stationId)) : undefined;
  const incoming = useMemo(() => newsroom ? wires.filter(item => !item.deletedAt)
    .sort((a, b) => (b.publishedAt || b.fetchedAt || '').localeCompare(a.publishedAt || a.fetchedAt || '')).slice(0, 3) : [], [newsroom, wires]);
  const related = article ? [
    linkedWire ? { href: `/wires/${encodeURIComponent(linkedWire.id)}`, text: linkedWire.title, detail: linkedWire.sourceName } : null,
    linkedCoverage ? { href: '/stories/' + encodeURIComponent(linkedCoverage.id), text: linkedCoverage.title, detail: 'ملف التغطية' } : null,
    article.diaryId && opens('diary') ? { href: `/diary/${encodeURIComponent(article.diaryId)}`, text: 'فتح الموعد المرتبط' } : null,
  ] : episode ? [
    opens('program-detail') && programs.some(item => item.id === episode.programId)
      ? { href: `/programs/${encodeURIComponent(episode.programId)}`, text: 'فتح بيانات البرنامج' } : null,
  ] : [];
  const links = newsroom
    ? [{ nav: 'wires', text: 'المصادر والوكالات' }, { nav: 'stories', text: 'التغطيات' }]
    : [{ nav: 'programs', text: 'البرامج' }, { nav: 'guests', text: 'دليل الضيوف' }, { nav: 'calendar', text: 'جدول البث' }];

  useEffect(() => {
    const target = selected ? selection : null;
    if (selection && !selected) {
      setSelection(null);
      setAssistant(null);
      setEvidence([]);
      setCoverageOpen(false);
    }
    try { if (resumeKey) window.sessionStorage.setItem(resumeKey, JSON.stringify({ selection: target, scope })); } catch { /* storage is optional */ }
  }, [selection, selected, scope, resumeKey]);
  const select = (record: WorkRecord) => {
    setSelection({ id: record.id, stationId: record.stationId });
    setAssistant(null);
    setEvidence([]);
    setCoverageOpen(false);
    setActivePanel('record');
    if (window.matchMedia('(max-width: 1023px)').matches) {
      window.requestAnimationFrame(() => reviewTitle.current?.focus({ preventScroll: true }));
    }
  };

  const loadMore = async () => {
    setLoadingMore(true);
    setLoadError('');
    try { await dataStore.loadMoreCollection(collection); }
    catch { setLoadError('تعذّر تحميل بقية السجلات. أعد المحاولة عند استقرار الاتصال.'); }
    finally { setLoadingMore(false); }
  };
  const link = (href: string, text: string, className: string) => (
    <a href={href} className={className} onClick={event => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      onNavigate(href);
    }}><span className="min-w-0 break-words">{text}</span><ArrowUpLeft size={15} className="shrink-0" aria-hidden="true" /></a>
  );
  const visible = (id: 'queue' | 'record') => activePanel === id ? ''
    : id === 'record' && (activePanel === 'assistant' || activePanel === 'sources') ? 'hidden xl:block' : 'hidden lg:block';
  const panelCls = isClassic ? panel : 'midone-panel min-w-0 overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-2xs';
  const inputCls = isClassic ? input : 'min-h-11 sm:min-h-10 w-full min-w-0 rounded-xl border border-slate-200 bg-slate-50/70 px-3 text-sm text-slate-800 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500';
  const selectCls = isClassic ? input : 'min-h-11 sm:min-h-10 w-full min-w-0 rounded-xl border border-slate-200 bg-slate-50/70 ps-3 pe-8 text-sm text-slate-800 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500';
  const buttonCls = isClassic ? button : 'inline-flex min-h-11 sm:min-h-10 items-center justify-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3 text-xs font-bold text-slate-700 shadow-2xs transition-colors hover:bg-slate-50 whitespace-nowrap';
  const primaryButtonCls = isClassic ? button : 'inline-flex min-h-11 sm:min-h-10 items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3.5 text-xs font-bold text-white shadow-2xs transition-colors hover:bg-blue-700 whitespace-nowrap';

  return (
    <div dir="rtl" data-midone-workspace="preparation" className="min-w-0 space-y-4">
      <header className="workspace-heading flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold text-slate-900 sm:text-2xl">{title}</h1>
            {!isClassic && (
              <span className="inline-flex items-center rounded-full border border-blue-200/80 bg-blue-50/80 px-2.5 py-0.5 text-2xs font-bold text-blue-800">
                {scope === 'mine' ? 'نطاق: عملي' : 'نطاق: العمل المتاح لي'}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-600">{newsroom ? 'تابع الأخبار الجاري إعدادها وراجع النص ومصادره.' : 'تابع إعداد الحلقات من موجز الحلقة إلى الأسئلة والرانداون.'}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canStartConversation && <AssistantEntry />}
          {canOpenQuality && <button type="button" className={buttonCls} onClick={() => setQualityOpen(true)}>
            <ClipboardCheck size={16} aria-hidden="true" />دليل الأسلوب والجودة
          </button>}
          {newsroom && opens('bulletins') && link('/bulletins', 'النشرات وقصصها', buttonCls)}
          {opens(newsroom ? 'news' : 'episodes') && link(primaryPath, newsroom ? 'فتح الأخبار' : 'فتح الحلقات', primaryButtonCls)}
        </div>
      </header>
      <nav aria-label="أجزاء مساحة الإعداد" className={`midone-panel grid ${canStartConversation ? 'grid-cols-5' : 'grid-cols-4'} gap-1 rounded-2xl border border-slate-200/90 bg-white p-1 shadow-2xs`}>
        {panels.filter(item => item.id !== 'assistant' || canStartConversation).map(({ icon: Icon, ...item }) => <button key={item.id} type="button" aria-pressed={item.id === activePanel}
          data-preparation-tool={item.id}
          onClick={() => openPanel(item.id, item.target)}
          className={`flex min-h-11 min-w-0 flex-col items-center justify-center gap-1 rounded-xl px-1 py-1 text-xs font-bold transition-colors focus-visible:ring-2 focus-visible:ring-blue-500 sm:flex-row sm:gap-2 xl:text-sm ${item.id === activePanel ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-700 hover:bg-slate-50'}`}>
          <Icon size={16} aria-hidden="true" className="shrink-0" />
          {item.wide ? <><span className="lg:hidden">{item.label}</span><span className="hidden lg:inline">{item.wide}</span></>
            : item.id === 'record' && !selected ? 'البداية' : item.label}
        </button>)}
      </nav>
      {isClassic ? (
        <section aria-label="ملخص العمل" className="rounded-2xl border border-slate-200/90 bg-white shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-x-3 px-4 pt-3 text-xs text-slate-600">
            <h2 className="font-bold text-slate-900">ملخص العمل</h2>
            <span>{scope === 'mine' ? 'عملي' : 'العمل المتاح لي'}{dataStore.collectionHasMore(collection) ? ' · السجلات المحمّلة' : ''}</span>
          </div>
          <div className="grid grid-cols-3 gap-2 p-3">
            {shortcuts.map(item => <button key={item.id} type="button" aria-pressed={shortcut === item.id}
              onClick={() => { setShortcut(shortcut === item.id ? '' : item.id); setQuery(''); setStatus(''); setTodayOnly(false); setPage(0); openPanel('queue'); }}
              className="flex min-h-14 min-w-0 flex-col items-start justify-center gap-0.5 rounded-xl border border-slate-200/80 bg-slate-50/50 px-2.5 text-start text-xs text-slate-700 transition-colors hover:bg-slate-100/80 aria-pressed:border-blue-500 aria-pressed:bg-blue-50 aria-pressed:text-blue-900 sm:flex-row sm:items-center sm:justify-between sm:px-3.5">
              <span className="wrap-anywhere font-semibold">{item.label}</span>
              <span className="font-mono text-base font-bold tabular-nums text-slate-900">{atStation.filter(item.test).length}</span>
            </button>)}
          </div>
        </section>
      ) : (
        <section aria-label="ملخص العمل">
          <h2 className="sr-only">ملخص العمل</h2>
          <div className="grid grid-cols-3 gap-2 sm:gap-3">
            {shortcuts.map((item, idx) => {
              const Icon = idx === 0 ? FileText : idx === 1 ? CheckCircle2 : AlertCircle;
              const iconTone = idx === 0
                ? 'bg-slate-100 text-slate-700'
                : idx === 1
                ? 'bg-blue-50 text-blue-700'
                : 'bg-amber-50 text-amber-700';
              const countTone = idx === 2 ? 'text-amber-700' : idx === 1 ? 'text-blue-700' : 'text-slate-900';
              return (
                <button key={item.id} type="button" aria-pressed={shortcut === item.id}
                  onClick={() => { setShortcut(shortcut === item.id ? '' : item.id); setQuery(''); setStatus(''); setTodayOnly(false); setPage(0); openPanel('queue'); }}
                  className="midone-panel flex min-h-16 min-w-0 items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white p-2 text-start shadow-2xs transition-colors hover:border-blue-300 aria-pressed:border-blue-600 aria-pressed:bg-blue-50/60 aria-pressed:ring-1 aria-pressed:ring-blue-600/30 sm:min-h-20 sm:p-4">
                  <span className="flex min-w-0 flex-1 flex-col gap-1 self-stretch">
                    <span className="block wrap-anywhere text-xs font-semibold text-slate-600">{item.label}</span>
                    <span className={`mt-auto block font-mono text-lg font-bold tabular-nums sm:text-2xl ${countTone}`}>{atStation.filter(item.test).length}</span>
                  </span>
                  <span className={`hidden size-10 shrink-0 items-center justify-center rounded-xl sm:flex ${iconTone}`} aria-hidden="true">
                    <Icon size={18} />
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}
      <div className={`grid items-start gap-3 lg:grid-cols-[minmax(16rem,0.85fr)_minmax(0,1.4fr)] ${activePanel === 'assistant'
        ? 'xl:grid-cols-[minmax(13rem,0.8fr)_minmax(0,1.35fr)_minmax(20rem,1fr)]'
        : 'xl:grid-cols-[minmax(16rem,0.95fr)_minmax(0,1.55fr)_minmax(13rem,0.8fr)]'}`}>
        <section className={`${panelCls} ${visible('queue')}`} aria-labelledby="prep-queue">
          <div className={isClassic ? 'space-y-3 border-b border-slate-200 p-3.5' : 'space-y-3 border-b border-slate-100 p-4'}>
            <div className="flex items-center justify-between gap-2">
              <h2 id="prep-queue" tabIndex={-1} className="font-bold text-slate-900">قائمة العمل</h2>
              {!isClassic && (
                <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 font-mono text-2xs font-bold tabular-nums text-slate-600">
                  {filtered.length}
                </span>
              )}
            </div>
            <div role="group" aria-label="نطاق قائمة العمل" className="grid grid-cols-2 gap-1 rounded-2xl border border-slate-200/80 bg-slate-100/80 p-1">
              {(['mine', 'available'] as const).map(value => <button key={value} aria-pressed={scope === value} type="button"
                className={`min-h-11 sm:min-h-9 rounded-xl px-2 text-xs font-bold transition-colors ${scope === value ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-700 hover:bg-white'}`}
                onClick={() => { setScope(value); setStatus(''); setPage(0); setAssistant(null); }}>
                {value === 'mine' ? 'عملي' : 'العمل المتاح لي'}
              </button>)}
            </div>
            <button type="button" aria-pressed={todayOnly} onClick={() => { setTodayOnly(value => !value); setShortcut(''); setPage(0); }}
              className={isClassic
                ? 'inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-200 px-2 text-start text-xs text-slate-700 hover:bg-slate-50 aria-pressed:bg-blue-50 aria-pressed:text-blue-800'
                : 'inline-flex min-h-11 sm:min-h-9 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 text-start text-xs font-semibold text-slate-700 hover:bg-slate-100 aria-pressed:border-blue-300 aria-pressed:bg-blue-50 aria-pressed:text-blue-800'}>
              {newsroom ? 'تحديثات اليوم' : 'حلقات اليوم'}<Badge size="sm">{todayCount}</Badge>
            </button>
            <label className="relative block">
              <span className="sr-only">{newsroom ? 'ابحث في الأخبار' : 'ابحث في الحلقات'}</span>
              <Search size={16} aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <input className={`${inputCls} ps-9`} type="search" placeholder={newsroom ? 'عنوان الخبر أو تصنيفه' : 'اسم الحلقة أو البرنامج'}
                value={query} onChange={e => { setQuery(e.target.value); setPage(0); }} />
            </label>
            <div className="space-y-3">
              {stationOptions.length > 1 && <label className="grid gap-1 text-xs font-semibold text-slate-700">
                المحطة
                <select className={selectCls} value={stationId} onChange={e => {
                  setStationId(e.target.value); setPage(0); setSelection(null); setAssistant(null); setEvidence([]); setCoverageOpen(false);
                }}>
                  <option value="">كل المحطات المتاحة</option>
                  {stationOptions.map(station => <option key={station.id} value={station.id}>{station.name}</option>)}
                </select>
              </label>}
              <label className="grid gap-1 text-xs font-semibold text-slate-700">
                حالة العمل
                <select className={selectCls} value={status} onChange={e => { setStatus(e.target.value); setShortcut(''); setPage(0); }}>
                  <option value="">جميع الحالات</option>
                  {statuses.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
            </div>
          </div>
          {filtered.length ? <ul className={isClassic ? 'divide-y divide-slate-200' : 'midone-prep-queue divide-y divide-slate-100'}>
            {filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map(item => (
              <li key={item.id}>
                <button type="button" aria-pressed={item.id === selected?.id} onClick={() => select(item)}
                  className={`grid min-h-14 w-full min-w-0 gap-1 px-3.5 py-2.5 text-start transition-colors ${item.id === selected?.id ? (isClassic ? 'bg-blue-50 text-blue-900' : 'bg-blue-50/75 text-blue-950') : 'text-slate-900 hover:bg-slate-50/80'}`}>
                  <span className="break-words text-sm font-semibold">{item.title || 'بدون عنوان'}</span>
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
                    <Badge size="sm">{item.statusLabel}</Badge>
                    {item.detail && <span className="break-words">{item.detail}</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul> : <p className="p-4 text-sm text-slate-600">{query || status || stationId || todayOnly || shortcut ? 'لا توجد نتائج مطابقة. غيّر البحث أو عوامل التصفية.' : 'لا توجد أعمال مفتوحة في هذا النطاق.'}</p>}
          {lastPage > 0 && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 p-3 text-xs">
            <button type="button" className={`${buttonCls} disabled:opacity-50`} disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>السابق</button>
            <span aria-live="polite" className="font-mono tabular-nums">{currentPage + 1} / {lastPage + 1}</span>
            <button type="button" className={`${buttonCls} disabled:opacity-50`} disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>التالي</button>
          </div>}
          {(loadError || dataStore.collectionHasMore(collection)) && <div className="space-y-2 border-t border-slate-200 p-3">
            {loadError && <p role="status" className="text-sm text-slate-700">{loadError}</p>}
            <button className={buttonCls} type="button" disabled={loadingMore} onClick={() => void loadMore()}>
              {loadingMore ? 'جارٍ تحميل السجلات…' : 'تحميل سجلات إضافية'}
            </button>
          </div>}
        </section>
        {ideasVisited && <div className={activePanel === 'ideas' ? 'min-w-0' : 'hidden'}>
          <StudioIdeaBank domain={kind} userId={user.id} seed={ideaSeed} programmeOptions={programmeOptions} onNavigate={onNavigate} />
        </div>}
        <section className={`${panelCls} ${activePanel === 'ideas' ? 'hidden' : visible('record')}`} aria-labelledby="prep-record">
          <h2 id="prep-record" ref={reviewTitle} tabIndex={-1} className={isClassic ? 'border-b border-slate-200 px-4 py-3 font-bold text-slate-900' : 'border-b border-slate-100 bg-slate-50/50 px-4 py-3 font-bold text-slate-900'}>{selected ? 'المراجعة' : 'البداية'}</h2>
          {selected ? <div className="space-y-4 p-4">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                <Badge size="sm" variant="primary">{selected.statusLabel}</Badge>
                {selected.day && <time dateTime={selected.day}>{arabicDate(selected.day)}</time>}
                {selected.detail && <span className="break-words">{selected.detail}</span>}
              </div>
              <h3 className="break-words text-xl font-bold text-slate-900">{selected.title || 'بدون عنوان'}</h3>
              <p className="whitespace-pre-line break-words text-sm leading-relaxed text-slate-700">
                {plainText(article?.summary || episode?.description || '') || (newsroom ? 'لم يُكتب ملخص الخبر بعد.' : 'لم يُكتب موجز الحلقة بعد.')}
              </p>
            </div>
            {articleText && <details className={isClassic ? 'rounded-lg border border-slate-200 bg-slate-50 px-3 text-sm' : 'rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 text-sm'}>
              <summary className="cursor-pointer py-3 font-semibold text-blue-800">معاينة متن الخبر</summary>
              <p className="whitespace-pre-line wrap-anywhere pb-3 leading-relaxed text-slate-700">
                {articleText.slice(0, 2400)}{articleText.length > 2400 ? '…' : ''}
              </p>
            </details>}
            {episode && <div className="space-y-1">
              <h4 id="studio-episode-stages" className="text-sm font-bold text-slate-900">مراحل إعداد الحلقة</h4>
              <ul aria-labelledby="studio-episode-stages" className="divide-y divide-slate-200 rounded-xl border border-slate-200">
                {stages.map(({ id, label, detail }) => <li key={id} className="flex min-h-11 items-center justify-between gap-2 px-3">
                  {canOpenSelected
                    ? link(routeToPath({ nav: 'episode-workspace', episodeId: episode.id, episodeStage: id }), label,
                      'inline-flex min-h-11 min-w-0 items-center gap-2 text-sm font-semibold text-blue-700 hover:underline')
                    : <span className="text-sm font-semibold text-slate-700">{label}</span>}
                  <Badge size="sm">{detail(episode)}</Badge>
                </li>)}
              </ul>
            </div>}
            <div className="flex flex-wrap gap-2">
              {canOpenSelected && link(selected.href, newsroom ? 'فتح محرر الخبر' : 'فتح مساحة الحلقة', isClassic ? 'inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-700 px-3 text-sm font-semibold text-white hover:bg-blue-800' : 'inline-flex min-h-11 items-center gap-2 rounded-xl bg-blue-600 px-3.5 text-xs sm:text-sm font-bold text-white shadow-2xs transition-colors hover:bg-blue-700')}
              {canAsk && (article ? [{ mode: 'IDEAS', label: 'اقتراح زوايا' }, { mode: 'PROOFREAD', label: 'مراجعة النص' }]
                : [{ mode: 'QUESTIONS', label: 'اقتراح أسئلة' }, { mode: 'GUESTS', label: 'اقتراح ضيوف' }])
                .map(({ mode, label }) => <button key={mode} className={buttonCls} type="button"
                  onClick={() => saved && setAssistant({ id: selected.id, mode: mode as Mode, revision: saved.v })}>
                  <Sparkles size={16} aria-hidden="true" />{label}
                </button>)}
            </div>
            {episode && canOpenSelected && <ProgramsStudioPanel key={'programme:' + episode.id}
              episode={episode} user={user} onNavigate={onNavigate} />}
            {linkedCoverage && <details className="rounded-xl border border-slate-200" open={coverageOpen} onToggle={event => setCoverageOpen(event.currentTarget.open)}>
              <summary className="cursor-pointer px-3 py-3 font-semibold text-blue-800">أدلة التغطية ومتابعتها</summary>
              {coverageOpen && <div className="space-y-4 border-t border-slate-200 px-3 py-3">
                <CoverageResearchPanel storyId={linkedCoverage.id} userId={user.id}
                  articleIds={news.filter(item => item.storyId === linkedCoverage.id && !item.deletedAt).map(item => item.id)} />
                <CoverageRelationsPanel storyId={linkedCoverage.id} userId={user.id} onOpenCoverage={id => onNavigate('/stories/' + encodeURIComponent(id))} />
                <CoverageFollowUpPanel storyId={linkedCoverage.id} userId={user.id} />
              </div>}
            </details>}
            {!saved && <p className="text-xs text-slate-600">تُتاح اقتراحات المساعد بعد تأكيد حفظ السجل.</p>}
            {assistant?.id === selected.id && assistant.revision !== saved?.v && (
              <p role="status" className="text-sm text-slate-700">تغيّرت نسخة السجل. افتح المساعدة من جديد للنسخة الحالية.</p>
            )}
            {assistant?.id === selected.id && assistant.revision === saved?.v && canAsk && <AiNewsCoPilotModal key={`${selected.id}:${saved?.v}:${assistant.mode}`}
              isOpen onClose={() => setAssistant(null)} planningOnly={!newsroom} initialMode={assistant.mode}
              workspace={newsroom ? 'newsroom' : 'programmes'}
              currentTitle={selected.title} currentSummary={article?.summary || episode?.description}
              currentContent={article?.content} currentShortTitle={article?.shortTitle}
              readinessDraftId={savedDraft ? article.id : undefined} readinessSavedAt={savedDraft ? article.updatedAt : undefined} />}
          </div> : (
            <div className="space-y-4 p-4 sm:p-5">
              <div className="space-y-1.5">
                {newsroom ? <FileText size={22} className="text-blue-700" aria-hidden="true" /> : <Tv size={22} className="text-blue-700" aria-hidden="true" />}
                <h3 className="text-lg font-bold text-slate-900">{newsroom ? 'من أين تبدأ التغطية؟' : 'من أين تبدأ الحلقة؟'}</h3>
                <p className="text-sm text-slate-700">
                  {newsroom ? 'اختر خبرًا لمتابعته، أو ابدأ من مادة واردة أو فكرة جديدة.' : 'اختر حلقة لمتابعة إعدادها، أو ابدأ بموضوع تريد استكشافه.'}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {canStartConversation && <button className={isClassic ? 'inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-700 px-3 text-sm font-semibold text-white hover:bg-blue-800' : 'inline-flex min-h-11 sm:min-h-10 items-center gap-2 rounded-xl bg-blue-600 px-3.5 text-xs font-bold text-white shadow-2xs transition-colors hover:bg-blue-700'} type="button"
                  onClick={() => openPanel('assistant', 'studio-assistant')}>
                  <Sparkles size={16} aria-hidden="true" />{newsroom ? 'ساعدني في إيجاد زاوية' : 'ساعدني في إيجاد فكرة حلقة'}
                </button>}
                {canStartConversation && <button type="button" className={buttonCls} onClick={() => keepIdea({})}>
                  <BookmarkPlus size={16} aria-hidden="true" />سجّل فكرة
                </button>}
                <button type="button" className={buttonCls} onClick={() => openPanel('sources', 'prep-sources')}>
                  <Radio size={16} aria-hidden="true" />{newsroom ? 'ابدأ من مادة واردة أو مصدر' : 'ابدأ من مصدر مرتبط'}
                </button>
                {(newsroom ? can('news.create') : can('episodes.create')) && <button type="button" className={buttonCls}
                  onClick={() => newsroom ? onNavigate('/news/new') : onCreateEpisode()}>
                  <Plus size={16} aria-hidden="true" />{newsroom ? 'إنشاء مسودة خبر' : 'إعداد حلقة جديدة'}
                </button>}
              </div>
            </div>
          )}
        </section>
        {conversationVisited && canStartConversation && <div
          className={activePanel === 'assistant' ? 'min-w-0' : 'hidden'}>
            <StudioConversation key={JSON.stringify([stationId, selection])} workspace={newsroom ? 'newsroom' : 'programmes'} userId={user.id} selectedTitle={selected?.title}
            selectedEvidence={evidence} onRemoveEvidence={(kind, id) => setEvidence(items => items.filter(item => item.kind !== kind || item.id !== id))}
            onOpenEvidence={() => openPanel('sources', 'prep-sources')} onKeepIdea={keepIdea} />
        </div>}
        <aside aria-labelledby="prep-sources" className={`${panelCls} ${activePanel === 'assistant' ? 'hidden' :
          activePanel === 'sources' ? '' : 'hidden lg:col-span-2 lg:block xl:col-span-1'}`}>
          <h2 id="prep-sources" tabIndex={-1} className={isClassic ? 'border-b border-slate-200 px-4 py-3 font-bold text-slate-900' : 'border-b border-slate-100 bg-slate-50/50 px-4 py-3 font-bold text-slate-900'}>{newsroom ? 'المصادر والسياق' : 'مراجع الإعداد'}</h2>
          <div className="space-y-3 p-3.5">
            <EvidenceSearchPanel key={`${selected?.id ?? 'start'}:${sourceRevision}`} workspace={newsroom ? 'newsroom' : 'programmes'}
              userId={user.id} storyId={linkedCoverage?.id} episodeId={episode?.id}
              selectedEvidence={evidence} onSelectionChange={setEvidence} />
            {related.some(Boolean) ? <ul className="space-y-1">
              {related.map(item => item && <li key={item.href}>
                {item.detail && <p className="text-xs text-slate-600">{item.detail}</p>}
                {link(item.href, item.text, 'inline-flex min-h-11 min-w-0 items-center gap-2 px-1 text-start text-sm font-semibold text-blue-700 hover:underline')}
              </li>)}
            </ul> : <p className="text-sm text-slate-600">{selected ? 'لا توجد روابط مرجعية متاحة لهذا السجل.' : 'تظهر الروابط المرجعية هنا عند اختيار سجل.'}</p>}
            {opens('wires') && incoming.length > 0 && <div className={isClassic ? 'space-y-1 border-t border-slate-200 pt-3' : 'space-y-2 border-t border-slate-100 pt-3'}>
              <RisingWireStories wires={wires} stationId={user.stationId} onReview={can('news.create') ? setIdeaWireId : undefined} />
              <h3 className="text-sm font-semibold text-slate-900">وصل حديثًا من المصادر</h3>
              <ul className={isClassic ? 'divide-y divide-slate-200' : 'space-y-2'}>
                {incoming.map(item => <li key={item.id} className={isClassic ? 'py-2' : 'rounded-xl border border-slate-200/80 bg-slate-50/40 p-3 space-y-1'}>
                  {link(`/wires/${encodeURIComponent(item.id)}`, item.title, 'inline-flex min-h-11 min-w-0 items-center gap-1 text-sm font-semibold text-blue-700 hover:underline')}
                  <p className="text-xs text-slate-600">{item.sourceName}</p>
                  {can('news.create') && <button type="button" className="inline-flex min-h-11 sm:min-h-8 items-center gap-1.5 text-xs font-semibold text-blue-700 hover:underline"
                    onClick={() => setIdeaWireId(item.id)} aria-label={'راجع فكرة متابعة ' + item.title}>
                    <Sparkles size={14} aria-hidden="true" />راجع فكرة متابعة
                  </button>}
                </li>)}
              </ul>
            </div>}
            <ul className="flex flex-wrap gap-1 border-t border-slate-200 pt-3 xl:block">
              {links.filter(item => opens(item.nav)).map(item => <li key={item.nav}>
                {link(`/${item.nav}`, item.text, 'inline-flex min-h-11 min-w-0 items-center gap-2 px-2 text-sm font-semibold text-blue-700 hover:underline')}
              </li>)}
            </ul>
          </div>
        </aside>
      </div>
      {qualityOpen && canOpenQuality && <Modal isOpen title="دليل الأسلوب وجودة المساعد" maxWidth="4xl" onClose={() => { void closeQuality(); }}>
        <AiStudioQualityCenter onDirtyChange={setQualityDirty} />
      </Modal>}
      {ideaWireId && can('news.create') && opens('wires') && wires.some(item => item.id === ideaWireId && !item.deletedAt) && (
        <WireEditorialIdeaModal wireId={ideaWireId} userId={user.id} onClose={() => setIdeaWireId(null)} onKeepIdea={keepIdea} />
      )}
    </div>
  );
}

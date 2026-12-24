import { appLocale, zoneOptions } from '../shared/dateFormat';

import { FilterTabs } from '../components/common/FilterTabs';
import { matchesQuery } from '../shared/search';
import { FormPage } from '../components/common/FormPage';
import { useFieldIssues } from '../hooks/useFieldIssues';
import { useFormDraft } from '../hooks/useFormDraft';
import { RbacService } from '../services/rbacService';
import { AR, countLabel } from '../shared/arabicPlural';
import React, { useEffect, useState } from 'react';
import { Search, Plus, FolderGit2, Calendar as CalendarIcon, Link as LinkIcon, ArrowUpRight, X, MapPin, Edit2, Trash2 } from 'lucide-react';
import { confirmDialog } from '../services/dialogs';
import { Story, NewsItem, NewsPriority, Category, User } from '../types';
import { Badge } from '../components/common/Badge';
import { CoverageHub } from '../components/stories/CoverageHub';
import { apiService } from '../services/api';
import { dataStore } from '../services/dataStore';
import { stationGroupsOf, stationName, stationsArchiveOf, stationsOf, stationScope } from '../shared/stations';
import { useUiStyle } from '../hooks/useUiStyle';

interface StoriesViewProps {
  trashLink?: React.ReactNode;
  stories: Story[];
  newsList: NewsItem[];
  categories?: Category[];
  currentUser?: User;
  focusId?: string | null;
  onClearFocus?: () => void;
  onSelectStory?: (id: string) => void;
  onCreateStory?: () => void;
  /** Resolves true once the server has stored the story (the form stays open otherwise). */
  onSaveStory?: (story: Partial<Story>) => boolean | Promise<boolean> | void;
  onDeleteStory?: (id: string) => void;
  onSelectNews?: (id: string) => void;
  onCreateNewsForStory?: (storyId: string) => void;
  onSelectEpisode?: (id: string) => void;
}


const LOCATION_PRESETS = [
  'غرفة الأخبار المركزية',
  'الرياض',
  'واشنطن',
  'بروكسل',
  'جنيف',
  'القاهرة',
  'لندن',
];

export const StoriesView: React.FC<StoriesViewProps> = ({
  trashLink,
  stories = [],
  newsList = [],
  categories = [],
  currentUser,
  focusId,
  onClearFocus,
  onSelectStory,
  onSaveStory,
  onDeleteStory,
  onSelectNews,
  onCreateNewsForStory,
  onSelectEpisode,
}) => {
  const { isClassic } = useUiStyle();
  const canCreateNews = RbacService.hasPermission(currentUser, 'news.create');
  const canManageStories = canCreateNews || RbacService.hasPermission(currentUser, 'news.edit_any');
  const settings = apiService.getSettings();
  const stations = stationsOf(settings);
  const stationArchive = stationsArchiveOf(settings);
  const allowedStations = stationScope(stations, currentUser, stationGroupsOf(settings));
  const stationChoices = RbacService.hasPermission(currentUser, 'system.settings') ? stations : stations.filter(station => allowedStations.has(station.id));
  // Mirrors the server's stories policy: deleting a coverage needs news.delete.
  const canDeleteStories = !!onDeleteStory && RbacService.hasPermission(currentUser, 'news.delete');
  const handleDeleteStory = async (story: Story) => {
    if (!onDeleteStory) return;
    const linked = newsList.filter((n) => n.storyId === story.id).length;
    const ok = await confirmDialog({
      title: 'حذف التغطية',
      message: `حذف التغطية «${story.title}»؟${linked ? ` لن تُحذف أخبارها (${linked}) وتبقى في قائمة الأخبار.` : ''}`,
      confirmLabel: 'حذف التغطية',
      cancelLabel: 'إلغاء',
      danger: true,
    });
    if (!ok) return;
    if (detailStoryId === story.id) closeCoverage();
    onDeleteStory(story.id);
  };
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTab, setActiveTab] = useState<'ACTIVE' | 'RESOLVED' | 'ARCHIVED'>('ACTIVE');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [stationFilter, setStationFilter] = useState('');

  // Modal states
  const [isModalOpen, setIsModalOpen] = useState(false);
  const fields = useFieldIssues(isModalOpen);
  const [saveIssue, setSaveIssue] = useState('');
  const closeForm = () => { setSaveIssue(''); setIsModalOpen(false); };
  const [editingStory, setEditingStory] = useState<Story | null>(null);
  const [detailStoryId, setDetailStoryId] = useState<string | null>(focusId ?? null);
  useEffect(() => { setDetailStoryId(focusId ?? null); }, [focusId]);
  const closeCoverage = () => {
    setDetailStoryId(null);
    if (focusId) onClearFocus?.();
  };
  const detailStory = stories.find(story => story.id === detailStoryId && !story.deletedAt);
  useEffect(() => {
    if (!focusId || !currentUser?.id || detailStory) return;
    const request = new AbortController();
    void dataStore.readWorkspaceRecord(currentUser.id, { kind: 'story', id: focusId }, request.signal, true).catch(() => null);
    return () => request.abort();
  }, [focusId, currentUser?.id, detailStory]);
  const openCoverage = (id: string) => {
    if (!stories.some(story => story.id === id && !story.deletedAt)) return;
    const openPage = detailStoryId ? document.activeElement?.closest<HTMLElement>('.form-page') : null;
    setDetailStoryId(id);
    onSelectStory?.(id);
    if (openPage) requestAnimationFrame(() => openPage.focus());
  };

  // Form states
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [priority, setPriority] = useState<NewsPriority>('HIGH');
  const [status, setStatus] = useState<'ACTIVE' | 'RESOLVED' | 'ARCHIVED'>('ACTIVE');
  const [locationName, setLocationName] = useState('غرفة الأخبار المركزية');
  const [stationId, setStationId] = useState('');
  const [keywordsInput, setKeywordsInput] = useState('');
  const draft = useFormDraft(`story:${currentUser?.id || 'anonymous'}:${editingStory?.id || 'new'}`, isModalOpen,
    { title, description, categoryId, priority, status, locationName, stationId, keywordsInput }, value => {
      setTitle(value.title); setDescription(value.description); setCategoryId(value.categoryId);
      setPriority(value.priority); setStatus(value.status); setLocationName(value.locationName);
      setStationId(value.stationId ?? editingStory?.stationId ?? '');
      setKeywordsInput(value.keywordsInput);
    }, ['stationId']);

  const handleOpenAddModal = () => {
    setEditingStory(null);
    setTitle('');
    setDescription('');
    setCategoryId(categories[0]?.id || '');
    setPriority('HIGH');
    setStatus('ACTIVE');
    setLocationName('');
    setStationId('');
    setKeywordsInput('');
    setIsModalOpen(true);
  };

  const handleOpenEditModal = (story: Story) => {
    setEditingStory(story);
    setTitle(story.title);
    setDescription(story.description);
    setCategoryId(story.categoryId);
    setPriority(story.priority);
    setStatus(story.status);
    setLocationName(story.locationName || '');
    setStationId(story.stationId || '');
    setKeywordsInput(story.keywords?.join('، ') || '');
    setIsModalOpen(true);
  };

  const [saving, setSaving] = useState(false);
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || saving) return;

    const matchedCat = categories.find((c) => c.id === categoryId);
    const keywords = keywordsInput
      .split(/[,،]+/)
      .map((k) => k.trim())
      .filter(Boolean);

    const storyData: Partial<Story> = {
      ...(editingStory ? { id: editingStory.id } : {}),
      title: title.trim(),
      description: description.trim(),
      categoryId,
      categoryName: matchedCat?.nameAr || 'أخبار عامة',
      priority,
      status,
      locationName: locationName.trim(),
      stationId: stationId || undefined,
      keywords,
      startedAt: editingStory?.startedAt || new Date().toISOString(),
    };

    setSaveIssue('');
    setSaving(true);
    try {
      if (onSaveStory && (await onSaveStory(storyData)) !== false) {
        draft.clearDraft();
        closeForm();
      } else setSaveIssue('لم يتأكد حفظ التغطية. راجع حالة الاتصال قبل إعادة المحاولة.');
    } catch {
      setSaveIssue('تعذر حفظ التغطية. ما زالت بياناتك في النموذج.');
    } finally {
      setSaving(false);
    }
  };

  const filteredStories = stories.filter((story) => {
    if (story.status !== activeTab) return false;
    if (stationFilter && (stationFilter === 'unassigned:' ? !!story.stationId : story.stationId !== stationFilter)) return false;
    if (selectedCategory !== 'ALL' && story.categoryId !== selectedCategory) return false;
    if (searchQuery.trim()) {
      if (!matchesQuery(searchQuery, story.title, story.description, story.locationName, story.categoryName,
        story.stationId && stationName(stations, story.stationId, stationArchive))) return false;
    }
    return true;
  });

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">التغطيات</h1>
            {!isClassic && (
              <span className="inline-flex items-center rounded-full border border-slate-200 bg-white px-2.5 py-0.5 font-mono text-xs font-bold tabular-nums text-slate-700 shadow-2xs">
                {stories.length}
              </span>
            )}
          </div>
          <p className="text-xs sm:text-sm text-slate-600 mt-1">الأحداث الكبرى وتطوراتها، مع الأخبار والمواد المرتبطة بكل تغطية.</p>
        </div>
        {(canManageStories || trashLink) && (
          <div className="workspace-actions flex flex-wrap items-center gap-2 self-start sm:self-auto">
            {trashLink}
            {canManageStories && (
              <button
                type="button"
                onClick={handleOpenAddModal}
                className={isClassic
                  ? 'flex items-center gap-2 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs'
                  : 'inline-flex items-center gap-1.5 min-h-11 sm:min-h-10 px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-colors shadow-2xs whitespace-nowrap'}
              >
                <Plus className="w-4 h-4" />
                تغطية جديدة
              </button>
            )}
          </div>
        )}
      </div>

      {/* Tabs & Search Filter */}
      <div className={isClassic
        ? 'flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-3 sm:p-4'
        : 'midone-toolbar flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-2xs'}>
        <FilterTabs<"ARCHIVED" | "ACTIVE" | "RESOLVED">
          label="تصفية التغطيات"
          className="w-full sm:w-auto"
          active={activeTab}
          onChange={setActiveTab}
          tabs={[
            { id: 'ACTIVE', label: 'نشطة', count: stories.filter((s) => s.status === 'ACTIVE').length, tone: 'blue' },
            { id: 'RESOLVED', label: 'منتهية', count: stories.filter((s) => s.status === 'RESOLVED').length, tone: 'emerald' },
            { id: 'ARCHIVED', label: 'الأرشيف', count: stories.filter((s) => s.status === 'ARCHIVED').length, tone: 'slate', secondary: true },
          ]}
        />

        <div className="flex min-w-0 flex-[1_1_24rem] flex-wrap items-center gap-2">
          {categories.length > 0 && (
            <select
              aria-label="تصنيف التغطية"
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              className={isClassic
                ? 'min-h-11 min-w-0 flex-[1_1_9rem] px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white font-semibold focus:ring-2 focus:ring-blue-500 sm:grow-0'
                : 'min-h-11 sm:min-h-9 min-w-0 flex-[1_1_9rem] ps-3 pe-8 py-1.5 border border-slate-200 bg-slate-50/70 rounded-xl text-xs font-semibold text-slate-700 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500 sm:grow-0'}
            >
              <option value="ALL">جميع التصنيفات</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nameAr}
                </option>
              ))}
            </select>
          )}

          <select aria-label="محطة التغطية" value={stationFilter} onChange={event => setStationFilter(event.target.value)}
            className={isClassic
              ? 'min-h-11 max-w-full rounded-lg border border-slate-300 bg-white px-3 text-xs'
              : 'min-h-11 sm:min-h-9 max-w-full rounded-xl border border-slate-200 bg-slate-50/70 ps-3 pe-8 text-xs font-semibold text-slate-700 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500'}>
            <option value="">كل المحطات المتاحة</option>
            {stationChoices.map(station => <option key={station.id} value={station.id}>{station.name}</option>)}
            <option value="unassigned:">محطة غير محددة</option>
          </select>

          <div className="relative min-w-0 flex-[1_1_12rem]">
            <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" aria-hidden="true" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="بحث في عنوان التغطية، الوصف، أو المدينة..."
              aria-label="بحث في التغطيات"
              className={isClassic
                ? 'min-h-11 w-full rounded-lg border border-slate-300 py-2 ps-9 pe-11 text-xs focus:ring-2 focus:ring-blue-500'
                : 'min-h-11 sm:min-h-9 w-full rounded-xl border border-slate-200 bg-slate-50/70 py-1.5 ps-9 pe-11 text-xs text-slate-800 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500'}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="مسح البحث"
                className="absolute end-0 top-1/2 inline-flex min-h-11 min-w-11 -translate-y-1/2 items-center justify-center text-slate-500 hover:text-slate-700"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Stories Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {filteredStories.map((story) => {
          const linkedArticles = newsList.filter((n) => n.storyId === story.id);

          return (
            <div
              key={story.id}
              className={isClassic
                ? 'bg-white border border-slate-200 rounded-2xl p-5 shadow-2xs hover:shadow-md transition-shadow group flex flex-col'
                : 'midone-work-surface midone-editorial-card bg-white border border-slate-200/90 rounded-2xl p-5 shadow-2xs hover:border-blue-300/80 hover:shadow-sm transition-all group flex flex-col'}
            >
              <div className="flex justify-between items-start gap-2 mb-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    variant={
                      story.priority === 'CRITICAL'
                        ? 'danger'
                        : story.priority === 'HIGH' || story.priority === 'URGENT'
                        ? 'warning'
                        : 'primary'
                    }
                    size="sm"
                  >
                    {story.priority === 'CRITICAL'
                      ? 'أولوية قصوى'
                      : story.priority === 'HIGH' || story.priority === 'URGENT'
                      ? 'عاجل وهام'
                      : 'متابعة مستمرة'}
                  </Badge>

                  {story.categoryName && (
                    <span className={isClassic
                      ? 'text-2xs font-bold text-slate-700 bg-slate-100 px-2 py-0.5 rounded-md'
                      : 'text-2xs font-bold text-slate-700 bg-slate-100 px-2.5 py-0.5 rounded-full'}>
                      {story.categoryName}
                    </span>
                  )}

                  {story.locationName && (
                    <span className="text-2xs text-slate-600 flex items-center gap-1 rounded-full bg-slate-50 px-2 py-0.5 border border-slate-200/70">
                      <MapPin className="w-3 h-3 text-slate-500" />
                      {story.locationName}
                    </span>
                  )}
                  {story.stationId && <span className="text-2xs font-semibold text-slate-700 rounded-full bg-slate-50 px-2 py-0.5 border border-slate-200/70">{stationName(stations, story.stationId, stationArchive)}</span>}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {canManageStories && (
                  <button
                    type="button"
                    onClick={() => handleOpenEditModal(story)}
                    className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 inline-flex items-center justify-center text-slate-600 hover:text-blue-700 hover:bg-blue-50 rounded-xl transition-colors"
                    title="تعديل بيانات التغطية"
                    aria-label={`تعديل التغطية: ${story.title}`}
                  >
                    <Edit2 className="w-4 h-4" />
                  </button>
                  )}

                  {canDeleteStories && (
                  <button
                    type="button"
                    onClick={() => void handleDeleteStory(story)}
                    aria-label={`حذف التغطية: ${story.title}`}
                    title="حذف التغطية"
                    className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 inline-flex items-center justify-center text-slate-600 hover:text-red-700 hover:bg-red-50 rounded-xl transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                  )}

                  <button
                    type="button"
                    onClick={() => openCoverage(story.id)}
                    className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 inline-flex items-center justify-center text-slate-600 hover:text-blue-700 hover:bg-blue-50 rounded-xl transition-colors"
                    title="فتح ملف التغطية"
                    aria-label={`فتح ملف التغطية: ${story.title}`}
                  >
                    <ArrowUpRight className="w-4 h-4 rtl:-scale-x-100" />
                  </button>
                </div>
              </div>

              <h3 className="text-base font-bold text-slate-900 mb-2">
                <button type="button" onClick={() => openCoverage(story.id)} className="text-right hover:text-blue-700 transition-colors">
                  {story.title}
                </button>
              </h3>

              <p className="text-xs text-slate-600 line-clamp-2 mb-4 leading-relaxed">{story.description}</p>

              {story.keywords && story.keywords.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mb-4">
                  {story.keywords.map((kw, i) => (
                    <span key={i} className={isClassic
                      ? 'text-2xs text-slate-500 bg-slate-100 px-2 py-0.5 rounded'
                      : 'text-2xs font-medium text-slate-600 bg-slate-50 border border-slate-200/80 px-2.5 py-0.5 rounded-full'}>
                      #{kw}
                    </span>
                  ))}
                </div>
              )}

              <div className="mt-auto pt-3.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-2xs text-slate-500">
                <span className="flex items-center gap-1.5">
                  <CalendarIcon className="w-3.5 h-3.5 text-slate-500" />
                  بدأت: {new Date(story.startedAt).toLocaleDateString(appLocale(), { ...zoneOptions(), day: 'numeric', month: 'long', year: 'numeric' })}
                </span>

                <button
                  type="button"
                  onClick={() => openCoverage(story.id)}
                  className={isClassic
                    ? 'flex items-center gap-1 min-h-9 text-blue-700 font-bold bg-blue-50 hover:bg-blue-100 px-2.5 py-1 rounded-lg transition-colors'
                    : 'inline-flex items-center gap-1.5 min-h-11 sm:min-h-9 text-blue-700 font-bold border border-blue-200/70 bg-blue-50/80 hover:bg-blue-100 px-3 py-1 rounded-full transition-colors'}
                >
                  <LinkIcon className="w-3 h-3" />
                  {linkedArticles.length ? `${countLabel(linkedArticles.length, AR.news)} في التغطية` : 'لا أخبار بعد'}
                </button>
              </div>
            </div>
          );
        })}

        {filteredStories.length === 0 && (
          <div className="col-span-full py-12 flex flex-col items-center justify-center text-slate-500 bg-white rounded-2xl border border-dashed border-slate-200 shadow-2xs">
            <FolderGit2 className="w-12 h-12 mb-3 text-slate-300" />
            <p className="font-semibold text-sm">{searchQuery.trim() || selectedCategory !== 'ALL' ? 'لا تغطيات مطابقة للبحث أو التصنيف' : activeTab === 'ACTIVE' ? 'لا تغطيات نشطة' : activeTab === 'RESOLVED' ? 'لا تغطيات منتهية' : 'الأرشيف فارغ'}</p>
            {canManageStories && activeTab === 'ACTIVE' && <p className="text-xs text-slate-500 mt-1">افتح ملفاً لحدث كبير بزر «تغطية جديدة» واربط به أخباره ومواده.</p>}
          </div>
        )}
      </div>

      {/* Create / Edit Story Modal */}
      <FormPage drawer={!editingStory}
        isOpen={isModalOpen}
        draft={draft}
        closeDisabled={saving}
        onClose={closeForm}
        title={editingStory ? 'تعديل التغطية' : 'تغطية جديدة'}
        subtitle="ملف واحد للحدث: أخباره وتقاريره وتطوراته"
        maxWidth="2xl"
      >
        <form onSubmit={handleSubmit} inert={saving} aria-busy={saving} className="space-y-4">
          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="stories-view-field-1" className="block text-xs font-bold text-slate-700">عنوان التغطية *</label>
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
            <input id="stories-view-field-1"
              type="text"
              required pattern=".*\S.*" {...fields.props('title', 'أدخل عنوان التغطية.')}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="مثال: تغطية القمة الاقتصادية، مستجدات الانتخابات..."
              className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-bold focus:ring-2 focus:ring-blue-500"
            />
            {fields.hint('title')}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="stories-view-field-2" className="block text-xs font-bold text-slate-700 mb-1">التصنيف الإخباري</label>
              <select id="stories-view-field-2"
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white font-semibold focus:ring-2 focus:ring-blue-500"
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.nameAr}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="stories-view-field-3" className="block text-xs font-bold text-slate-700 mb-1">الأولوية التحريرية</label>
              <select id="stories-view-field-3"
                value={priority}
                onChange={(e) => setPriority(e.target.value as NewsPriority)}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white font-semibold focus:ring-2 focus:ring-blue-500"
              >
                <option value="CRITICAL">أولوية قصوى</option>
                <option value="HIGH">عاجل وهام</option>
                <option value="NORMAL">متابعة اعتيادية</option>
                <option value="LOW">أرشفة وخلفيات</option>
              </select>
            </div>

            <div>
              <label htmlFor="stories-view-field-4" className="block text-xs font-bold text-slate-700 mb-1">حالة التغطية</label>
              <select id="stories-view-field-4"
                value={status}
                onChange={(e) => setStatus(e.target.value as 'ACTIVE' | 'RESOLVED' | 'ARCHIVED')}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white font-semibold focus:ring-2 focus:ring-blue-500"
              >
                <option value="ACTIVE">تغطية نشطة ومستمرة</option>
                <option value="RESOLVED">ملف مكتمل / منتهي</option>
                <option value="ARCHIVED">مؤرشف</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="block text-xs font-bold text-slate-700">
              المحطة أو النقطة الميدانية
              <select value={stationId} onChange={event => setStationId(event.target.value)} className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs">
                <option value="">مشتركة بين المحطات</option>
                {stationId && !stationChoices.some(station => station.id === stationId) && <option value={stationId}>{stationName(stations, stationId, stationArchive)}</option>}
                {stationChoices.map(station => <option key={station.id} value={station.id}>{station.name}</option>)}
              </select>
            </label>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="stories-view-field-5" className="block text-xs font-bold text-slate-700">الموقع / المدينة الرئيسية</label>
                {locationName && (
                  <button
                    type="button"
                    onClick={() => setLocationName('')}
                    className="text-2xs text-slate-500 hover:text-rose-500"
                  >
                    مسح
                  </button>
                )}
              </div>
              <input id="stories-view-field-5"
                type="text"
                list="story-cities"
                    value={locationName}
                onChange={(e) => setLocationName(e.target.value)}
                placeholder="مثال: الرياض، واشنطن..."
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs focus:ring-2 focus:ring-blue-500"
              />
                  <datalist id="story-cities">{LOCATION_PRESETS.map(city => <option key={city} value={city} />)}</datalist>
              <div className="mt-1 flex flex-wrap gap-1">
                {LOCATION_PRESETS.map((loc) => (
                  <button
                    key={loc}
                    type="button"
                    onClick={() => setLocationName(loc)}
                    className="min-h-11 text-xs bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-700 px-2 rounded-lg"
                  >
                    {loc}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="stories-view-field-6" className="block text-xs font-bold text-slate-700">الكلمات الدلالية (مفصولة بفواصل)</label>
                {keywordsInput && (
                  <button
                    type="button"
                    onClick={() => setKeywordsInput('')}
                    className="text-2xs text-slate-500 hover:text-rose-500"
                  >
                    مسح
                  </button>
                )}
              </div>
              <input id="stories-view-field-6"
                type="text"
                value={keywordsInput}
                onChange={(e) => setKeywordsInput(e.target.value)}
                placeholder="اقتصاد، قمة، طاقة، تضخم..."
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="stories-view-field-7" className="block text-xs font-bold text-slate-700">شرح وتفاصيل التغطية</label>
              <div className="flex items-center gap-2">
                <span className="text-2xs text-slate-500">{description.length} حرف</span>
                {description && (
                  <button
                    type="button"
                    onClick={() => setDescription('')}
                    className="text-2xs text-slate-500 hover:text-rose-500"
                  >
                    مسح
                  </button>
                )}
              </div>
            </div>
            <textarea id="stories-view-field-7"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="اكتب أهداف التغطية، الزوايا التحريرية، والجهات والمسؤولين المعنيين بالملف..."
              className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {saveIssue && <p role="alert" className="text-sm font-semibold text-red-700">{saveIssue}</p>}
          <div className="flex justify-end gap-2 pt-4 border-t border-slate-100">
            <button
              type="button"
              onClick={() => void draft.close(closeForm)}
              className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 text-xs font-bold bg-blue-600 text-white rounded-xl hover:bg-blue-700 shadow-xs disabled:opacity-60"
            >
              {saving ? 'جارٍ الحفظ…' : editingStory ? 'حفظ التعديلات' : 'إنشاء التغطية'}
            </button>
          </div>
        </form>
      </FormPage>

      {detailStory && (
        <FormPage
          isOpen
          onClose={closeCoverage}
          title={`ملف التغطية: ${detailStory.title}`}
          subtitle={detailStory.stationId ? stationName(stations, detailStory.stationId, stationArchive) : 'مواد التغطية وغرفة العمليات ونقاش الفريق'}
          maxWidth="6xl"
        >
          <CoverageHub
            key={detailStory.id}
            story={detailStory}
            newsList={newsList}
            currentUser={(currentUser || apiService.getCurrentUser()) as User}
            canCreateNews={canCreateNews}
            canManage={canManageStories}
            onOpenNews={onSelectNews ? (id) => { setDetailStoryId(null); onSelectNews(id); } : undefined}
            onCreateNews={onCreateNewsForStory ? () => { const id = detailStory.id; setDetailStoryId(null); onCreateNewsForStory(id); } : undefined}
            onOpenEpisode={onSelectEpisode ? (id) => { setDetailStoryId(null); onSelectEpisode(id); } : undefined}
            onOpenCoverage={openCoverage}
            onEdit={() => { handleOpenEditModal(detailStory); setDetailStoryId(null); }}
          />
        </FormPage>
      )}
    </div>
  );
};

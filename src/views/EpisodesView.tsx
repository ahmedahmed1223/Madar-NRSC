import { programRoleSuggestedName } from '../shared/programAssignments';
import { ShowMore, useIncremental } from '../components/common/ShowMore';
import { AR, countLabel } from '../shared/arabicPlural';
import { EP_NOUNS } from '../shared/episodeNouns';
import { confirmDialog } from '../services/dialogs';
import { matchesQuery } from '../shared/search';
import { storyFlagName } from '../shared/storyFlags';
import { ExportMenu, docContext } from '../components/common/ExportMenu';
import { episodesScheduleDoc } from '../services/documents/builders';
import { FormPage } from '../components/common/FormPage';
import { ListEmptyState } from '../components/common/ListEmptyState';
import { EpisodeResumePanel, useEpisodeResume } from '../components/episodes/EpisodeResumePanel';
import { notify } from '../services/notify';
import { navigateTo } from '../services/uiEvents';
import { EpisodeDetailsFields } from '../components/episodes/EpisodeDetailsFields';
import { EpisodeDetailsEditor } from '../components/episodes/EpisodeDetailsEditor';
import { EPISODE_STATUS_INFO, episodeEndTime, episodeStatusInfo, type EpisodeDetailsValues } from '../components/episodes/episodeDetails';
import { apiService } from '../services/api';
import { dataStore } from '../services/dataStore';
import { useFormDraft } from '../hooks/useFormDraft';
import { studioConflictsFor } from '../shared/schedule';
import { bulletinSlotsAround } from '../components/episodes/airSlots';
import { arabicDate, localDateString } from '../shared/dates';
import { RbacService } from '../services/rbacService';
import { useUiStyle } from '../hooks/useUiStyle';
import React, { useEffect, useState } from 'react';
import { Plus, Search, ChevronLeft, ListOrdered, Users, Trash2, X, Edit2, Pin, Sparkles } from 'lucide-react';
import { Episode, Program, User } from '../types';
import { newId } from '../shared/ids';
import { SortTh, sortList, usePersistentSort } from '../components/common/SortHeader';

const EPISODE_SORT_KEYS = ['date', 'title', 'number', 'presenter', 'segments', 'status'] as const;
type EpisodeSortKey = (typeof EPISODE_SORT_KEYS)[number];
const EPISODE_STATUS_RANK: Record<string, number> = Object.fromEntries(EPISODE_STATUS_INFO.map((s, i) => [s.id, i]));
const episodeSortValue = (e: Episode, key: EpisodeSortKey): unknown =>
  key === 'title'
    ? e.title
    : key === 'number'
    ? (Number(e.seasonNumber) || 0) * 10000 + (Number(e.episodeNumber) || 0)
    : key === 'presenter'
    ? e.presenterName
    : key === 'segments'
    ? (e.rundown || []).length
    : key === 'status'
    ? EPISODE_STATUS_RANK[e.status] ?? 0
    : `${e.broadcastDate} ${e.startTime}`;
import { structureFromTemplate, templateFromEpisode } from '../shared/episodePlan';
import { Badge } from '../components/common/Badge';

interface EpisodesViewProps {
  /** Changes when another screen asks to create an episode (opens the form at once). */
  openNewRequest?: boolean;
  onOpenNewHandled?: () => void;
  episodes: Episode[];
  programs: Program[];
  currentUser: User;
  onSelectEpisode: (episodeId: string) => void;
  onSaveEpisode: (episode: Partial<Episode>, scopeIsCurrent?: () => boolean) => boolean | Promise<boolean>;
  filterProgramId?: string | null;
  onFilterProgramChange: (id: string | null) => void;
  onDeleteEpisode?: (episodeId: string) => void;
  trashLink?: React.ReactNode;
}

export const EpisodesView: React.FC<EpisodesViewProps> = ({
  episodes = [],
  programs = [],
  currentUser,
  onSelectEpisode,
  onSaveEpisode,
  filterProgramId,
  onFilterProgramChange,
  onDeleteEpisode,
  openNewRequest,
  onOpenNewHandled,
  trashLink,
}) => {
  const { isClassic } = useUiStyle();
  const canCreate = RbacService.hasPermission(currentUser, 'episodes.create');
  const canEditDetails = RbacService.hasPermission(currentUser, 'episodes.edit');
  // Deleting is its own permission (producers and managers), not part of editing.
  const canDelete = RbacService.hasPermission(currentUser, 'episodes.delete');
  const selectedProgId = filterProgramId || 'ALL';
  const [selectedStatus, setSelectedStatus] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);

  // Form state for a new episode: the program and structure, plus the shared details fields.
  const [programId, setProgramId] = useState(programs[0]?.id || '');
  const [details, setDetails] = useState<EpisodeDetailsValues>(() => ({
    title: '', episodeNumber: 1, seasonNumber: 1, broadcastDate: localDateString(), startTime: '21:00', durationMinutes: 50,
    presenterName: currentUser.fullName, producerName: currentUser.fullName, studioName: '', directorName: '', description: '',
  }));
  const changeDetails = (patch: Partial<EpisodeDetailsValues>) => setDetails((d) => ({ ...d, ...patch }));
  // The episode whose details are being edited from the list («تعديل بيانات الحلقة»).
  const [editingEpisode, setEditingEpisode] = useState<Episode | null>(null);
  const resume = useEpisodeResume(currentUser, !isAddModalOpen && !editingEpisode &&
    RbacService.canOpenScreen(currentUser, 'episodes'));

  // Episode numbers run per program (next = highest number in that program + 1).
  const nextEpisodeNumber = (progId: string) =>
    episodes.filter((e) => e.programId === progId).reduce((max, e) => Math.max(max, Number(e.episodeNumber) || 0), 0) + 1;

  const selectProgramForNew = (progId: string) => {
    const prog = programs.find((p) => p.id === progId);
    setProgramId(progId);
    const prev = episodes.filter((e) => e.programId === progId && (e.rundown || []).length > 0).sort((a, b) => (b.broadcastDate || '').localeCompare(a.broadcastDate || ''));
    setCopyFromId(prev[0]?.id || '');
    setStartMode(prog?.template?.segments.length ? 'TEMPLATE' : 'BLANK');
    changeDetails({
      episodeNumber: nextEpisodeNumber(progId),
      ...(prog
        ? {
            studioName: prog.studioName || '',
            presenterName: programRoleSuggestedName(prog.presenterName, prog.presenterAssignment, currentUser.fullName),
            producerName: programRoleSuggestedName(prog.producerName, prog.producerAssignment, currentUser.fullName),
            durationMinutes: prog.durationMinutes || 50,
            ...(/^\d{2}:\d{2}$/.test(prog.broadcastTime || '') ? { startTime: prog.broadcastTime } : {}),
          }
        : {}),
    });
  };
  // How the new episode's structure starts: the program template, a copy of an earlier episode, or blank.
  const [startMode, setStartMode] = useState<'TEMPLATE' | 'COPY' | 'BLANK'>('BLANK');
  const [copyFromId, setCopyFromId] = useState('');
  const [saving, setSaving] = useState(false);
  const draft = useFormDraft(`episode:${currentUser.id}:new`, isAddModalOpen,
    { programId, ...details, startMode, copyFromId }, value => {
      const { programId: prog, startMode: mode, copyFromId: copyFrom, ...rest } = value;
      setProgramId(prog);
      setDetails({ ...rest, directorName: rest.directorName || '' });
      setStartMode(mode); setCopyFromId(copyFrom);
    });
  const programTemplate = programs.find((p) => p.id === programId)?.template;
  const previousEpisodes = episodes
    .filter((e) => e.programId === programId && (e.rundown || []).length > 0)
    .sort((a, b) => (b.broadcastDate || '').localeCompare(a.broadcastDate || ''));

  const endTime = episodeEndTime(details.startTime, Number(details.durationMinutes) || 0);

  const handleOpenAdd = () => {
    const defaultProgram =
      (filterProgramId && filterProgramId !== 'ALL' && filterProgramId) ||
      (selectedProgId !== 'ALL' && selectedProgId) ||
      programs[0]?.id ||
      '';
    // Defaults first; the program's own time and length then take over.
    setDetails({
      title: '', episodeNumber: 1, seasonNumber: 1, broadcastDate: localDateString(), startTime: '21:00', durationMinutes: 50,
      presenterName: currentUser.fullName, producerName: currentUser.fullName, studioName: '', directorName: '', description: '',
    });
    selectProgramForNew(defaultProgram);
    setIsAddModalOpen(true);
  };

  // «حلقة جديدة» from a programme page: open the form straight away, with that programme selected.
  useEffect(() => {
    if (!openNewRequest) return;
    if (canCreate && !isAddModalOpen && !editingEpisode) handleOpenAdd();
    onOpenNewHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openNewRequest]);

  const handleCreateEpisode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const selProg = programs.find((p) => p.id === programId);
    const { title, episodeNumber, seasonNumber, broadcastDate, startTime, durationMinutes, presenterName, producerName, studioName, directorName, description } = details;
    const savedPresenter = selProg?.presenterAssignment ? presenterName.trim() : presenterName || selProg?.presenterName;
    const savedProducer = selProg?.producerAssignment ? producerName.trim() : producerName || selProg?.producerName;
    const savedStudio = selProg?.studioAssignment ? studioName.trim() : studioName || selProg?.studioName;
    const clashes = studioConflictsFor(
      { id: '__new__', studioName: savedStudio, broadcastDate, startTime, endTime, durationMinutes: Number(durationMinutes) || 50 },
      [...episodes, ...bulletinSlotsAround(broadcastDate)]
    );
    if (
      clashes.length > 0 &&
      !(await confirmDialog(
        `تنبيه تعارض استوديو: الموعد يتداخل مع ${clashes
          .map((c) => `«${c.programName} – ${c.title}» (${c.startTime}–${c.endTime})`)
          .join('، ')}. هل تريد الحفظ رغم ذلك؟`
      ))
    ) {
      return;
    }

    const id = newId('ep');
    const source =
      startMode === 'TEMPLATE' && programTemplate
        ? programTemplate
        : startMode === 'COPY' && previousEpisodes.find((e) => e.id === copyFromId)
        ? templateFromEpisode(previousEpisodes.find((e) => e.id === copyFromId))
        : null;
    const structure = source ? structureFromTemplate(source, id, newId, savedPresenter) : { topics: [], rundown: [] };

    setSaving(true);
    try {
    const saved = await onSaveEpisode({
      id,
      programId,
      programName: selProg?.name || '',
      title: title.trim() || `الحلقة ${episodeNumber}`,
      episodeNumber: Number(episodeNumber) || 1,
      seasonNumber: Number(seasonNumber) || 1,
      broadcastDate,
      startTime,
      endTime,
      durationMinutes: Number(durationMinutes) || 50,
      presenterName: savedPresenter,
      producerName: savedProducer,
      studioName: savedStudio,
      directorName,
      description,
      status: 'PLANNING',
      editorialFlagId: details.editorialFlagId,
      topics: structure.topics,
      rundown: structure.rundown,
    });

    if (saved) { draft.clearDraft(); setIsAddModalOpen(false); }
    } finally { setSaving(false); }
  };

  const [sort, toggleSort] = usePersistentSort<EpisodeSortKey>('nrcs_sort_episodes', { key: 'date', dir: 'desc' }, EPISODE_SORT_KEYS);
  useEffect(() => {
    if (!searchQuery.trim()) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void dataStore.searchCollection('episodes', searchQuery, controller.signal).catch(() => undefined);
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [searchQuery]);
  const settings = apiService.getSettings();
  const allEpisodes = Array.from(new Map((episodes || []).map(episode => [episode.id, episode])).values());
  const filteredEpisodes = sortList(allEpisodes.filter((ep) => {
    if (selectedProgId !== 'ALL' && ep.programId !== selectedProgId) return false;
    if (selectedStatus !== 'ALL' && ep.status !== selectedStatus) return false;
    if (searchQuery.trim()) {
      return matchesQuery(searchQuery, ep.title, ep.programName, ep.presenterName, ep.producerName, ep.studioName, String(ep.episodeNumber), storyFlagName(settings, ep.editorialFlagId));
    }
    return true;
  }), sort, episodeSortValue);
  const episodePage = useIncremental(filteredEpisodes, 40, `${selectedProgId}|${selectedStatus}|${searchQuery}|${sort.key}|${sort.dir}`);

  return (
    <div className={isClassic ? 'space-y-6' : 'space-y-4'}>
      {/* Top Header */}
      <div className="workspace-heading">
        <div>
          {isClassic ? (
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
              الحلقات
            </h1>
          ) : (
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
                الحلقات
              </h1>
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-2xs font-bold bg-blue-50 text-blue-700 border border-blue-200/70 tabular-nums">
                {countLabel(filteredEpisodes.length, { ...AR.episode, zero: 'لا حلقات' })}
              </span>
            </div>
          )}
          <p className="text-xs text-slate-600 mt-1">
            إعداد الحلقات ومحاورها ورانداونها وضيوفها.
          </p>
        </div>

        <div className="workspace-actions flex flex-wrap items-center gap-2 self-start sm:self-auto">
        {!isClassic && trashLink}
        {RbacService.canOpenScreen(currentUser, 'programmes-preparation') && (
          <button type="button" onClick={() => navigateTo.emit('/programmes-preparation')} className={isClassic
            ? 'inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-bold text-blue-700 shadow-2xs transition-colors hover:bg-slate-50'
            : 'inline-flex min-h-11 sm:min-h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-bold text-blue-700 shadow-2xs transition-colors hover:bg-slate-50'}>
            <Sparkles size={16} aria-hidden="true" />الإعداد الذكي للبرامج
          </button>
        )}
        <ExportMenu
          items={[
            {
              id: 'schedule',
              label: 'جدول بث الحلقات المعروضة',
              hint: `${countLabel(filteredEpisodes.length, { ...AR.episode, zero: 'لا حلقات' })} حسب البرنامج والحالة والبحث`,
              build: () => episodesScheduleDoc(filteredEpisodes, selectedProgId === 'ALL' ? 'كل البرامج' : programs.find((p) => p.id === selectedProgId)?.name || '', docContext()),
            },
          ]}
        />
        {canCreate && (
        <button
          type="button"
          onClick={handleOpenAdd}
          className={isClassic
            ? 'flex items-center gap-2 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-colors shadow-2xs self-start sm:self-auto'
            : 'inline-flex min-h-11 sm:min-h-10 items-center gap-2 px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-colors shadow-2xs self-start sm:self-auto'}
        >
          <Plus className="w-4 h-4" />
          إعداد حلقة جديدة
        </button>
        )}
        </div>
      </div>

      <EpisodeResumePanel resume={resume} />

      {/* Filter Bar */}
      <div role="group" aria-label="تصفية الحلقات" className={isClassic
        ? 'bg-white p-3.5 sm:p-4 rounded-2xl border border-slate-200/90 shadow-2xs flex flex-col lg:flex-row lg:items-end justify-between gap-3'
        : 'bg-white p-3.5 rounded-2xl border border-slate-200/90 shadow-2xs flex flex-col lg:flex-row lg:items-center gap-3'}>
        <div className={isClassic ? 'relative w-full min-w-0 lg:max-w-80' : 'relative w-full min-w-0 lg:flex-1'}>
          <Search className="w-4 h-4 text-slate-500 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            id="episodes-search-input"
            type="search"
            aria-label="البحث في الحلقات"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="بحث بعنوان الحلقة أو البرنامج..."
            autoComplete="off"
            spellCheck="false"
            className={isClassic
              ? 'w-full min-h-11 pr-10 pl-12 bg-slate-50/70 border border-slate-200 rounded-xl text-sm text-slate-800 placeholder:text-slate-500 focus:bg-white focus-visible:ring-2 focus-visible:ring-blue-500 [&::-webkit-search-cancel-button]:hidden'
              : 'w-full min-h-11 sm:min-h-10 pr-10 pl-12 bg-slate-50/70 border border-slate-200 rounded-xl text-sm text-slate-800 placeholder:text-slate-500 focus:bg-white focus-visible:ring-2 focus-visible:ring-blue-500 [&::-webkit-search-cancel-button]:hidden'}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute left-0 inset-y-0 w-11 inline-flex items-center justify-center rounded-xl text-slate-600 hover:text-slate-900"
              aria-label="مسح البحث"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className={isClassic ? 'grid grid-cols-2 gap-2.5 w-full min-w-0 lg:w-auto' : 'grid grid-cols-1 sm:grid-cols-2 lg:flex lg:items-center gap-2.5 shrink-0'}>
          <div className={isClassic ? 'grid gap-1 text-xs text-slate-600 min-w-0 lg:max-w-64' : 'min-w-0 lg:w-52'}>
            <label htmlFor="episodes-program-filter" className={isClassic ? 'font-semibold' : 'sr-only'}>البرنامج:</label>
            <select
              id="episodes-program-filter"
              value={selectedProgId}
              onChange={(e) => onFilterProgramChange(e.target.value === 'ALL' ? null : e.target.value)}
              className={isClassic
                ? 'min-h-11 min-w-0 w-full px-2.5 border border-slate-200 rounded-xl text-sm bg-white text-slate-800 focus-visible:ring-2 focus-visible:ring-blue-500'
                : 'min-h-11 sm:min-h-10 min-w-0 w-full ps-3 pe-8 border border-slate-200 rounded-xl text-xs font-semibold bg-slate-50/60 hover:bg-white focus:bg-white text-slate-800 focus-visible:ring-2 focus-visible:ring-blue-500 transition-colors'}
            >
              <option value="ALL">جميع البرامج ({programs.length})</option>
              {programs.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div className={isClassic ? 'grid gap-1 text-xs text-slate-600 min-w-0' : 'min-w-0 lg:w-44'}>
            <label htmlFor="episodes-status-filter" className={isClassic ? 'font-semibold' : 'sr-only'}>الحالة:</label>
            <select
              id="episodes-status-filter"
              value={selectedStatus}
              onChange={(e) => setSelectedStatus(e.target.value)}
              className={isClassic
                ? 'min-h-11 min-w-0 w-full px-2.5 border border-slate-200 rounded-xl text-sm bg-white text-slate-800 focus-visible:ring-2 focus-visible:ring-blue-500'
                : 'min-h-11 sm:min-h-10 min-w-0 w-full ps-3 pe-8 border border-slate-200 rounded-xl text-xs font-semibold bg-slate-50/60 hover:bg-white focus:bg-white text-slate-800 focus-visible:ring-2 focus-visible:ring-blue-500 transition-colors'}
            >
              <option value="ALL">جميع الحالات</option>
              {EPISODE_STATUS_INFO.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Episodes Table */}
      <div className={isClassic ? 'bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-2xs' : 'bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-2xs'}>
        <div role="region" aria-label="قائمة الحلقات" className="sm:overflow-x-auto">
          <table role="table" className={isClassic ? 'max-sm:block w-full text-right text-xs' : 'workspace-dense-table max-sm:block w-full text-right text-xs'}>
            <thead role="rowgroup" className="max-sm:block">
              <tr role="row" className={isClassic
                ? 'max-sm:grid max-sm:grid-cols-2 max-sm:[&_button]:min-h-11 bg-slate-50/80 border-b border-slate-200 text-slate-600 font-bold'
                : 'max-sm:grid max-sm:grid-cols-2 max-sm:[&_button]:min-h-11 bg-slate-50/70 border-b border-slate-200/80 text-slate-600 font-bold'}>
                <SortTh className={isClassic ? 'px-3 sm:py-3.5 sm:px-4 sm:min-w-[11rem] lg:min-w-[16rem]' : 'px-3 sm:py-3.5 sm:px-3 sm:min-w-[10rem] lg:min-w-[12rem]'} label="الحلقة" sortKey="title" sort={sort} onSort={toggleSort} />
                <SortTh className={isClassic ? 'py-3.5 px-3 hidden lg:table-cell' : 'py-3.5 px-2 hidden lg:table-cell'} label="الرقم" sortKey="number" sort={sort} onSort={toggleSort} />
                <SortTh className={isClassic ? 'px-3 sm:py-3.5' : 'px-2 sm:py-3.5'} label="موعد البث" sortKey="date" sort={sort} onSort={toggleSort} defaultDir="desc" />
                <SortTh className={isClassic ? 'py-3.5 px-3 hidden xl:table-cell' : 'py-3.5 px-2 hidden xl:table-cell min-w-32'} label="المقدم / المنتج" sortKey="presenter" sort={sort} onSort={toggleSort} />
                <SortTh className={isClassic ? 'py-3.5 px-3 text-center hidden md:table-cell' : 'py-3.5 px-2 text-center hidden md:table-cell'} label="الفقرات" sortKey="segments" sort={sort} onSort={toggleSort} defaultDir="desc" />
                <th className={isClassic ? 'py-3.5 px-3 text-center hidden md:table-cell' : 'py-3.5 px-2 text-center hidden md:table-cell'}>الضيوف</th>
                <SortTh className={isClassic ? 'py-3.5 px-3 hidden sm:table-cell' : 'py-3.5 px-2 hidden sm:table-cell'} label="الحالة" sortKey="status" sort={sort} onSort={toggleSort} />
                <th role="columnheader" scope="col" className={isClassic ? 'max-sm:sr-only sm:py-3.5 sm:px-4 text-center' : 'max-sm:sr-only sm:py-3.5 sm:px-2.5 text-center'}>إجراءات</th>
              </tr>
            </thead>
            <tbody role="rowgroup" className={isClassic ? 'max-sm:block divide-y divide-slate-200 text-slate-800' : 'max-sm:block divide-y divide-slate-100 text-slate-800'}>
              {filteredEpisodes.length === 0 ? (
                <tr role="row" className="max-sm:block">
                  <td role="cell" colSpan={8} className="max-sm:block p-2">
                    <ListEmptyState
                      message={allEpisodes.length ? 'لا توجد حلقات مطابقة لمعايير البحث.' : 'لا توجد حلقات معروضة بعد.'}
                      action={searchQuery || selectedStatus !== 'ALL' || selectedProgId !== 'ALL' ? { label: 'مسح الفلاتر', run: () => {
                        setSearchQuery('');
                        setSelectedStatus('ALL');
                        if (selectedProgId !== 'ALL') onFilterProgramChange(null);
                        document.getElementById('episodes-search-input')?.focus();
                      } } : undefined}
                    />
                  </td>
                </tr>
              ) : (
                episodePage.visible.map((ep) => {
                  const sInfo = episodeStatusInfo(ep.status);
                  const foreignLock = canEditDetails ? apiService.getForeignLock(ep.id, 'episodes') : null;
                  const rundownCount = ep.rundown?.length || 0;
                  const guestsCount = ep.guests?.length || 0;

                  return (
                    <tr role="row" key={ep.id} className={isClassic ? 'max-sm:grid max-sm:gap-2 max-sm:p-3 hover:bg-slate-50/80 transition-colors' : 'max-sm:grid max-sm:gap-2 max-sm:p-3 hover:bg-slate-50/60 transition-colors'}>
                      {/* Title & Program */}
                      <td role="cell" className={isClassic ? 'min-w-0 sm:py-3.5 sm:px-4 [overflow-wrap:anywhere]' : 'min-w-0 sm:py-3.5 sm:px-3 [overflow-wrap:anywhere]'}>
                        <button
                          type="button"
                          onClick={() => onSelectEpisode(ep.id)}
                          className="font-bold text-slate-800 hover:text-blue-600 text-start block leading-snug max-sm:text-sm max-w-full wrap-anywhere focus-visible:outline-2 focus-visible:outline-blue-600"
                        >
                          {ep.title}
                        </button>
                        <div className="flex flex-wrap items-center gap-x-2 mt-0.5 text-2xs text-slate-500">
                          <span className="font-semibold text-blue-700">{ep.programName}</span>
                          {ep.editorialFlagId && <Badge variant="purple" size="sm" className="max-w-full whitespace-normal! wrap-anywhere">{storyFlagName(settings, ep.editorialFlagId)}</Badge>}
                          <span aria-hidden>•</span>
                          <span>{ep.studioName}</span>
                          {/* Narrow screens: the folded columns. */}
                          <span className="lg:hidden tabular-nums">ح {ep.episodeNumber} · م {ep.seasonNumber}</span>
                          <span className="md:hidden">{countLabel(rundownCount, EP_NOUNS.segment)}</span>
                          {!isClassic && <span className="md:hidden">{countLabel(guestsCount, EP_NOUNS.guest)}</span>}
                        </div>
                        <div className="sm:hidden mt-1">
                          <Badge variant={sInfo.variant} size="sm">
                            {sInfo.label}
                          </Badge>
                        </div>
                      </td>

                      {/* Numbers */}
                      <td className={isClassic ? 'py-3.5 px-3 text-slate-600 font-semibold tabular-nums whitespace-nowrap hidden lg:table-cell' : 'py-3.5 px-2 text-slate-600 font-semibold tabular-nums whitespace-nowrap hidden lg:table-cell'}>
                        ح {ep.episodeNumber} · م {ep.seasonNumber}
                      </td>

                      {/* Air date & time */}
                      <td role="cell" className={isClassic ? 'sm:py-3.5 sm:px-3' : 'sm:py-3.5 sm:px-2'}>
                        <div className="max-sm:flex max-sm:flex-wrap max-sm:items-center max-sm:gap-x-2 text-slate-700 tabular-nums">
                          <span aria-hidden="true" className="sm:hidden text-slate-500">البث</span>
                          <span className={isClassic ? 'sm:block' : 'sm:block whitespace-nowrap font-medium text-slate-800'}>{arabicDate(ep.broadcastDate)}</span>
                          {isClassic ? (
                            <span dir="ltr" className="sm:block text-2xs text-slate-500 whitespace-nowrap">
                              {ep.startTime} – {ep.endTime}
                            </span>
                          ) : (
                            <span dir="ltr" style={{ direction: 'ltr' }} className="inline-flex items-center gap-1 font-mono text-2xs text-slate-500 tabular-nums whitespace-nowrap">
                              <span>{ep.startTime}</span>
                              {ep.endTime && <><span>–</span><span>{ep.endTime}</span></>}
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Team */}
                      <td className={isClassic ? 'py-3.5 px-3 text-2xs hidden xl:table-cell' : 'py-3.5 px-2 text-2xs hidden xl:table-cell wrap-anywhere'}>
                        <div>تقديم: <strong className="text-slate-800">{ep.presenterName}</strong></div>
                        <div className="text-slate-500">إنتاج: {ep.producerName}</div>
                      </td>

                      {/* Rundown count */}
                      <td className={isClassic ? 'py-3.5 px-3 text-center hidden md:table-cell' : 'py-3.5 px-2 text-center hidden md:table-cell'}>
                        <span className={isClassic
                          ? 'inline-flex items-center gap-1 whitespace-nowrap font-semibold text-slate-700'
                          : `inline-flex items-center gap-1 whitespace-nowrap px-2 py-0.5 rounded-full text-2xs font-semibold border ${rundownCount > 0 ? 'bg-blue-50/70 text-blue-700 border-blue-200/70' : 'bg-slate-50 text-slate-600 border-slate-200/80'}`}>
                          <ListOrdered className={isClassic ? 'w-3.5 h-3.5 text-slate-500' : `w-3 h-3 ${rundownCount > 0 ? 'text-blue-600' : 'text-slate-500'}`} />
                          {countLabel(rundownCount, EP_NOUNS.segment)}
                        </span>
                      </td>

                      {/* Guests count */}
                      <td className={isClassic ? 'py-3.5 px-3 text-center hidden md:table-cell' : 'py-3.5 px-2 text-center hidden md:table-cell'}>
                        <span className={isClassic
                          ? 'inline-flex items-center gap-1 whitespace-nowrap font-semibold text-slate-700'
                          : 'inline-flex items-center gap-1 whitespace-nowrap px-2 py-0.5 rounded-full text-2xs font-semibold bg-slate-50 text-slate-700 border border-slate-200/80'}>
                          <Users className={isClassic ? 'w-3.5 h-3.5 text-slate-500' : 'w-3 h-3 text-slate-500'} />
                          {countLabel(guestsCount, EP_NOUNS.guest)}
                        </span>
                      </td>

                      {/* Status */}
                      <td className={isClassic ? 'py-3.5 px-3 hidden sm:table-cell' : 'py-3.5 px-2 hidden sm:table-cell'}>
                        <Badge variant={sInfo.variant} size="sm">
                          {sInfo.label}
                        </Badge>
                      </td>

                      {/* Actions */}
                      <td role="cell" className={isClassic ? 'sm:py-3.5 sm:px-4 text-center' : 'sm:py-3.5 sm:px-2.5 text-center'}>
                        <div className={isClassic ? 'flex flex-wrap items-center sm:justify-center gap-1.5' : 'flex flex-wrap items-center sm:justify-center gap-1'}>
                          <button
                            type="button"
                            onClick={() => onSelectEpisode(ep.id)}
                            className={isClassic
                              ? 'min-h-11 sm:min-h-9 whitespace-nowrap px-3 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-bold text-xs transition-colors shadow-2xs flex items-center justify-center gap-1'
                              : 'min-h-11 lg:pointer-fine:min-h-9 whitespace-nowrap px-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-bold text-xs transition-colors shadow-2xs flex items-center justify-center gap-1'}
                          >
                            <span>فتح مساحة العمل</span>
                            <ChevronLeft className="w-3.5 h-3.5" aria-hidden />
                          </button>

                          {resume.available && <button type="button"
                            aria-pressed={resume.reference === ep.id}
                            aria-label={'حفظ مرجع الحلقة للمتابعة: ' + ep.title}
                            title="حفظ مرجع الحلقة للمتابعة"
                            onClick={() => {
                              if (!resume.changeReference(resume.reference === ep.id ? null : ep.id)) {
                                notify({ type: 'warning', message: 'تعذّر حفظ مرجع الحلقة على هذا المتصفح.' });
                              }
                            }}
                            className={isClassic
                              ? 'grid min-h-11 min-w-11 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 aria-pressed:bg-blue-50 aria-pressed:text-blue-800 focus-visible:outline-2'
                              : 'grid min-h-11 min-w-11 lg:pointer-fine:min-h-9 lg:pointer-fine:min-w-9 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 aria-pressed:bg-blue-50 aria-pressed:text-blue-800 focus-visible:outline-2'}>
                            <Pin size={16} aria-hidden="true" />
                          </button>}
                          {canEditDetails && (
                            <button
                              type="button"
                              onClick={() => setEditingEpisode(ep)}
                              disabled={!!foreignLock}
                              aria-label={`تعديل بيانات الحلقة: ${ep.title}`}
                              title={foreignLock ? `قيد التحرير لدى ${foreignLock.userName}` : 'تعديل بيانات الحلقة'}
                              className={isClassic
                                ? 'min-h-11 min-w-11 inline-flex items-center justify-center text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition-colors disabled:opacity-40'
                                : 'min-h-11 min-w-11 lg:pointer-fine:min-h-9 lg:pointer-fine:min-w-9 inline-flex items-center justify-center text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition-colors disabled:opacity-40'}
                            >
                              <Edit2 className="w-4 h-4" />
                            </button>
                          )}

                          {onDeleteEpisode && canDelete && (
                            <button
                              type="button"
                              onClick={async () => {
                                if ((await confirmDialog(`هل أنت متأكد من حذف الحلقة: "${ep.title}"؟`))) {
                                  onDeleteEpisode(ep.id);
                                }
                              }}
                              aria-label={`حذف الحلقة: ${ep.title}`}
                              className={isClassic
                                ? 'min-h-11 min-w-11 inline-flex items-center justify-center text-red-600 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors'
                                : 'min-h-11 min-w-11 lg:pointer-fine:min-h-9 lg:pointer-fine:min-w-9 inline-flex items-center justify-center text-red-600 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors'}
                              title="حذف الحلقة"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <ShowMore
          remaining={episodePage.remaining + (searchQuery.trim()
            ? Number(dataStore.collectionSearchHasMore('episodes', searchQuery))
            : Number(dataStore.collectionHasMore('episodes')))}
          onMore={() => {
            episodePage.showMore();
            if (searchQuery.trim()) void dataStore.loadMoreSearchCollection('episodes', searchQuery);
            else void dataStore.loadMoreCollection('episodes');
          }}
          noun="حلقة"
          className="border-t border-slate-100"
        />
      </div>

      {/* Add Episode Modal */}
      <FormPage
        isOpen={isAddModalOpen}
        draft={draft}
        onClose={() => setIsAddModalOpen(false)}
        title="إعداد وتجهيز حلقة جديدة"
        subtitle="إنشاء حلقة جديدة وتجهيز جدول الرانداون والضيوف"
        maxWidth="2xl"
      >
        <form onSubmit={handleCreateEpisode} className="space-y-4">
          <EpisodeDetailsFields
            values={details}
            onChange={changeDetails}
            programField={
              <div>
                <label htmlFor="episode-program-select" className="block text-xs font-bold text-slate-700 mb-1">البرنامج التابع له *</label>
                <select
                  id="episode-program-select"
                  value={programId}
                  onChange={(e) => selectProgramForNew(e.target.value)}
                  className="w-full min-h-11 px-3 bg-white border border-slate-300 rounded-lg text-xs font-bold text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                >
                  {programs.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            }
          />

          <fieldset className="p-3 rounded-xl border border-slate-200 space-y-2">
            <legend className="px-1 text-xs font-bold text-slate-700">بنية الحلقة</legend>
            <div role="radiogroup" aria-label="بنية الحلقة" className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {[
                { id: 'TEMPLATE' as const, name: 'من قالب البرنامج', hint: programTemplate ? `${countLabel(programTemplate.topics.length, EP_NOUNS.topic)} · ${countLabel(programTemplate.segments.length, EP_NOUNS.segment)}` : 'لا يوجد قالب محفوظ لهذا البرنامج', disabled: !programTemplate?.segments.length },
                { id: 'COPY' as const, name: 'نسخ بنية حلقة سابقة', hint: previousEpisodes.length ? 'المحاور والفقرات والمدد بدون الضيوف والأسئلة' : 'لا حلقات سابقة لها رانداون', disabled: previousEpisodes.length === 0 },
                { id: 'BLANK' as const, name: 'حلقة فارغة', hint: 'تبني المحاور والفقرات بنفسك', disabled: false },
              ].map((o) => (
                <button
                  key={o.id}
                  type="button"
                  role="radio"
                  aria-checked={startMode === o.id}
                  disabled={o.disabled}
                  onClick={() => setStartMode(o.id)}
                  className={`p-2.5 rounded-xl border text-right disabled:opacity-50 ${startMode === o.id ? 'bg-blue-600 border-blue-600 text-white' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'}`}
                >
                  <span className="block text-xs font-bold">{o.name}</span>
                  <span className={`block text-2xs ${startMode === o.id ? 'text-blue-100' : 'text-slate-500'}`}>{o.hint}</span>
                </button>
              ))}
            </div>
            {startMode === 'COPY' && (
              <select aria-label="الحلقة المصدر" value={copyFromId} onChange={(e) => setCopyFromId(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white">
                {previousEpisodes.map((e) => (
                  <option key={e.id} value={e.id}>
                    #{e.episodeNumber} — {e.title} ({arabicDate(e.broadcastDate)})
                  </option>
                ))}
              </select>
            )}
          </fieldset>

          <div className="flex justify-end gap-2 pt-4 border-t border-slate-100">
            <button
              type="button"
              onClick={() => void draft.close(() => setIsAddModalOpen(false))}
              className="min-h-11 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-100 rounded-lg"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-11 px-5 text-xs font-bold bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-60"
            >
              {saving ? 'جارٍ الحفظ على الخادم…' : 'بدء إعداد الحلقة'}
            </button>
          </div>
        </form>
      </FormPage>

      {editingEpisode && (
        <EpisodeDetailsEditor
          key={editingEpisode.id}
          episode={episodes.find((e) => e.id === editingEpisode.id) || editingEpisode}
          episodes={episodes}
          currentUser={currentUser}
          onClose={() => setEditingEpisode(null)}
          onSaveEpisode={onSaveEpisode}
        />
      )}
    </div>
  );
};

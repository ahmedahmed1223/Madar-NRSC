import { editorialDefaults } from '../../shared/editorialDefaults';
import { OgrafRundownSummary, useOgrafNames } from '../bulletins/OgrafRundownSummary';
import { linkedGraphicVideos } from '../bulletins/ografInstanceDraft';
import { assignedWorkOnly } from '../../shared/assignedWork';
import { SizedTable, TableSizeGrip } from '../common/SizedTable';
import { newId } from '../../shared/ids';
import { previewWorkspacePage } from '../../services/documents/printPreview';
import { matchesQuery } from '../../shared/search';
import { storyFlagName } from '../../shared/storyFlags';
import React, { useEffect, useState } from 'react';
import {
  RundownSegment,
  RundownSegmentType,
  Guest,
  NewsItem,
} from '../../types';
import { ArrowUp, ArrowDown, Edit2, Trash2, Plus, ListPlus, Clock, Printer, CheckCircle2, Video, FileText, User as UserIcon, Download, Database, Tv, Search, X } from 'lucide-react';
import { Badge } from '../common/Badge';
import { SegmentModal } from './SegmentModal';
import { DropEvent, SortableItem, SortableList, SortableScope } from '../dnd/Sortable';
import { notify } from '../../services/notify';
import { confirmDialog } from '../../services/dialogs';
import { ExportMenu, docContext } from '../common/ExportMenu';
import { episodeRundownDoc, presenterSheetDoc } from '../../services/documents/builders';
import { autocueDoc, episodePreparationDoc } from '../../services/documents/productionScripts';
import { insertIntoTopic, EpisodeTopic, segmentGuests } from '../../shared/episodePlan';
import { RequestFormPage, RequestDraft } from '../requests/RequestFormPage';
import { RbacService } from '../../services/rbacService';
import { segmentReadiness } from '../../shared/production';
import { segmentSignals } from '../../shared/rundownReadiness';
import { RundownSignals } from './RundownSignals';
import { useLiveData } from '../../hooks/useLiveData';
import { departmentName } from '../../shared/departments';
import { TeleprompterModal } from './TeleprompterModal';
import { apiService } from '../../services/api';
import { minutesLabel, segmentClock } from '../../shared/durations';
import { formatSecondsToTime, plannedRundownTiming, rundownTimingSummary } from '../../shared/rundown';
import { asRunShow } from '../../shared/asrun';

interface RundownTableProps {
  userId: string;
  segments: RundownSegment[];
  plannedDurationMinutes: number;
  onUpdateRundown: (segments: RundownSegment[]) => void;
  timingReview?: React.ReactNode;
  guests: Guest[];
  newsList: NewsItem[];
  defaultPresenter?: string;
  canEdit?: boolean;
  episodeId?: string;
  topics?: EpisodeTopic[];
  focusSegment?: { id: string; key: string; sequence: number };
}

export const RundownTable: React.FC<RundownTableProps> = ({
  userId,
  segments,
  plannedDurationMinutes,
  onUpdateRundown,
  timingReview,
  guests,
  newsList,
  defaultPresenter = '',
  canEdit = true,
  episodeId,
  topics = [],
  focusSegment,
}) => {
  const [requestDraft, setRequestDraft] = useState<RequestDraft | null>(null);
  const canRequest = !!episodeId && RbacService.hasPermission(apiService.getCurrentUser(), 'requests.create');
  const episodeRecord = episodeId ? apiService.getEpisodes().find((e) => e.id === episodeId) : undefined;
  const viewer = apiService.getCurrentUser();
  const station = episodeRecord && (episodeRecord.stationId ?? apiService.getProgramById(episodeRecord.programId)?.stationId);
  const ografNames = useOgrafNames(viewer?.stationId && station === viewer.stationId && viewer.departmentId && RbacService.hasPermission(viewer, 'media.view') &&
    RbacService.canUseModule(viewer, 'media') && !assignedWorkOnly(permission => RbacService.hasPermission(viewer, permission))
    ? JSON.stringify([episodeId, viewer.id, viewer.stationId, viewer.departmentId]) : undefined);
  const settings = apiService.getSettings();
  useLiveData(['requests', 'media', 'guests', 'episodes']);
  const readinessCtx = { requests: apiService.getRequests(), media: apiService.getMedia(), guests: apiService.getGuests(), timeZone: settings.defaultTimezone };
  const [editingSegment, setEditingSegment] = useState<RundownSegment | null>(null);
  const [insertBefore, setInsertBefore] = useState<Pick<RundownSegment, 'id' | 'title' | 'topicId'>>();
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isSyncingDb, setIsSyncingDb] = useState(false);
  const [syncStatusMsg, setSyncStatusMsg] = useState<string | null>(null);
  const [isPrompterOpen, setIsPrompterOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterType, setFilterType] = useState('ALL');
  useEffect(() => {
    if (!focusSegment) return;
    const segment = segments.find(s => s.id === focusSegment.id);
    if (!segment) return;
    setSearchQuery(''); setFilterType('ALL');
    if (canEdit && focusSegment.key !== 'link') { setInsertBefore(undefined); setEditingSegment(segment); setIsAddModalOpen(true); return; }
    const frame = requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(`[data-sortable-item="${CSS.escape(segment.id)}"]`);
      row?.scrollIntoView({ block: 'center' });
      if (focusSegment.key === 'link') row?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusSegment]);

  const plan = plannedRundownTiming(segments, plannedDurationMinutes);
  const planRows = new Map(segments.map((segment, index) => [segment.id, plan.rows[index]]));
  const broadcast = episodeId ? apiService.getOnAir(episodeId) : null;
  const recordedDurations = new Map<string, number>();
  if (broadcast) {
    for (const row of asRunShow(broadcast, { rundown: segments }).rows) {
      if (row.actualSeconds !== null && row.endedAt && Date.parse(row.endedAt) >= Date.parse(row.startedAt)) {
        recordedDurations.set(row.segmentId, (recordedDurations.get(row.segmentId) ?? 0) + row.actualSeconds);
      }
    }
  }

  const displayedSegments = segments.filter((s) => {
    if (filterType !== 'ALL' && s.segmentType !== filterType) return false;
    if (searchQuery.trim() && !matchesQuery(searchQuery, s.title, s.scriptText, s.presenterName, s.guestName, s.notes, storyFlagName(settings, s.editorialFlagId))) return false;
    return true;
  });

  const handleManualDbSync = async () => {
    if (!episodeId) return;
    setIsSyncingDb(true);
    try {
      const ok = await apiService.flushSync();
      if (ok) {
        setSyncStatusMsg('تم الحفظ في قاعدة بيانات SQLite');
      } else {
        setSyncStatusMsg('بانتظار الاتصال بالخادم، ستتم المزامنة تلقائياً');
      }
    } catch {
      setSyncStatusMsg('تم الحفظ محلياً');
    } finally {
      setIsSyncingDb(false);
      setTimeout(() => setSyncStatusMsg(null), 3000);
    }
  };

  /**
   * Moves a segment next to its visible neighbour. Indexes come from the (possibly filtered)
   * displayed list, so they are mapped to the full rundown by id before splicing.
   */
  const moveById = (movedId: string, targetId: string) => {
    const from = segments.findIndex((s) => s.id === movedId);
    const to = segments.findIndex((s) => s.id === targetId);
    if (from === -1 || to === -1 || from === to) return;
    const newSegments = [...segments];
    const [moved] = newSegments.splice(from, 1);
    newSegments.splice(to, 0, moved);
    onUpdateRundown(newSegments);
  };

  const handleMove = (index: number, direction: 'UP' | 'DOWN') => {
    if (!canEdit) return;
    const targetIdx = direction === 'UP' ? index - 1 : index + 1;
    if (targetIdx < 0 || targetIdx >= displayedSegments.length) return;
    moveById(displayedSegments[index].id, displayedSegments[targetIdx].id);
  };

  const handleDelete = async (segmentId: string) => {
    if (!canEdit) return;
    const target = segments.find((s) => s.id === segmentId);
    if (!target) return;
    const ok = await confirmDialog({
      title: 'حذف الفقرة من الرانداون',
      message: `هل تريد حذف الفقرة «${target.title || 'فقرة بلا عنوان'}»؟`,
      confirmLabel: 'حذف',
      cancelLabel: 'إلغاء',
      danger: true,
    });
    if (!ok) return;
    const previous = segments;
    const filtered = segments.filter((s) => s.id !== segmentId);
    onUpdateRundown(filtered);
    notify({
      type: 'info',
      message: `تم حذف الفقرة «${target.title || 'فقرة بلا عنوان'}»`,
      action: { label: 'تراجع', run: () => onUpdateRundown(previous) },
    });
  };

  const handleSaveSegment = (segmentData: Partial<RundownSegment>): void | false => {
    if (!canEdit) return false;
    if (editingSegment) {
      const updated = segments.map((s) =>
        s.id === editingSegment.id ? ({ ...s, ...segmentData } as RundownSegment) : s
      );
      onUpdateRundown(updated);
      setEditingSegment(null);
    } else {
      const newSeg: RundownSegment = {
        ...(segmentData as RundownSegment),
        id: segmentData.id || newId('seg'),
        episodeId: episodeId || segments[0]?.episodeId || 'ep-temp',
        orderIndex: segments.length + 1,
        title: segmentData.title || 'فقرة جديدة',
        segmentType: segmentData.segmentType || 'REPORT',
        startTimeOffset: '00:00:00',
        durationSeconds: segmentData.durationSeconds ?? editorialDefaults(apiService.getSettings(), episodeRecord?.stationId ?? apiService.getCurrentUser().stationId).defaultSegmentDurationSeconds,
        endTimeOffset: '00:03:00',
        presenterName: segmentData.presenterName || defaultPresenter,
        guestId: segmentData.guestId,
        guestName: segmentData.guestName,
        scriptText: segmentData.scriptText || '',
        videoAssetUrl: segmentData.videoAssetUrl,
        newsId: segmentData.newsId,
        newsTitle: segmentData.newsTitle,
        notes: segmentData.notes || '',
        isCompleted: false,
      };
      if (insertBefore) {
        const index = segments.findIndex(segment => segment.id === insertBefore.id);
        if (index < 0 || (episodeId && apiService.getOnAir(episodeId)?.status === 'LIVE')) {
          notify({ type: 'error', message: 'تعذّر الإدراج في الموضع المحدد. بقيت بيانات الفقرة في النموذج.' });
          return false;
        }
        onUpdateRundown([...segments.slice(0, index), newSeg, ...segments.slice(index)]);
      } else onUpdateRundown(insertIntoTopic(segments, newSeg));
    }
  };

  const toggleComplete = (segmentId: string) => {
    if (!canEdit) return;
    const updated = segments.map((s) =>
      s.id === segmentId ? { ...s, isCompleted: !s.isCompleted } : s
    );
    onUpdateRundown(updated);
  };

  /** Drops a segment among the visible ones (filters may hide others); the move can be undone. */
  const dropSegment = ({ id, index }: DropEvent) => {
    if (!canEdit) return;
    const moved = segments.find((x) => x.id === id);
    if (!moved) return;
    const others = displayedSegments.filter((x) => x.id !== id);
    const rest = segments.filter((x) => x.id !== id);
    const before = others[index];
    const after = others[index - 1];
    const at = before ? rest.findIndex((x) => x.id === before.id) : after ? rest.findIndex((x) => x.id === after.id) + 1 : rest.length;
    const previous = segments;
    onUpdateRundown([...rest.slice(0, at), moved, ...rest.slice(at)]);
    notify({ type: 'success', message: `نُقلت «${moved.title}» إلى الموضع ${at + 1}`, action: { label: 'تراجع', run: () => onUpdateRundown(previous) } });
  };

  const typeBadges: Record<RundownSegmentType, { label: string; variant: 'primary' | 'success' | 'danger' | 'purple' | 'info' | 'warning' | 'default' }> = {
    INTRO: { label: 'شارة / مقدمة', variant: 'purple' },
    REPORT: { label: 'تقرير مصور VT', variant: 'primary' },
    LIVE_INTERVIEW: { label: 'حوار مباشر', variant: 'danger' },
    NEWS_ITEM: { label: 'خبر قارئ', variant: 'info' },
    DISCUSSION: { label: 'طاولة حوار', variant: 'warning' },
    BREAK: { label: 'فاصل إعلاني', variant: 'default' },
    OUTRO: { label: 'تتر النهاية', variant: 'purple' },
  };

  const handlePrint = () => previewWorkspacePage('رانداون الحلقة');

  return (
    <div className="space-y-4">
      {/* Rundown Timing Banner */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-6" role="group" aria-label="خطة توقيت الرانداون">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-blue-50 text-blue-600">
              <Clock className="w-5 h-5" />
            </div>
            <div>
              <span className="text-xs text-slate-500 block">مجموع المدد المخططة</span>
              <strong className="text-lg font-bold tabular-nums text-slate-800">
                {plan.knownSeconds ? minutesLabel(plan.knownSeconds) : '—'}
              </strong>
            </div>
          </div>

          <div className="h-8 w-px bg-slate-200 hidden sm:block" />

          <div>
            <span className="text-xs text-slate-500 block">المدة المقررة للحلقة</span>
            <span className="text-sm font-semibold text-slate-700">
              {plan.slotSeconds ? minutesLabel(plan.slotSeconds) : 'غير محددة'}
            </span>
          </div>

          <div className="h-8 w-px bg-slate-200 hidden sm:block" />

          <div>
            {plan.gap ? <Badge variant={plan.gap.state === 'EXACT' ? 'success' : plan.gap.state === 'OVER' ? 'danger' : 'warning'} size="md">
              {plan.gap.text}
            </Badge> : <p className="text-sm font-medium text-amber-800">{rundownTimingSummary(plan)}</p>}
            <p className="mt-1 text-xs text-slate-600">يظهر زمن البث المسجّل عند توفره.</p>
          </div>
        </div>

        {/* Action buttons */}
        <div className="flex items-center flex-wrap gap-2">
          {timingReview}
          {syncStatusMsg && (
            <span className="text-2xs font-bold text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-lg border border-emerald-200">
              {syncStatusMsg}
            </span>
          )}

          {episodeId && (
            <a
              href={apiService.getMosExportUrl(episodeId)}
              download={`episode_${episodeId}_mos.xml`}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 rounded-xl transition-colors border border-slate-200"
              title="تصدير بروتوكول MOS Protocol 2.8.5 لأنظمة أتمتة البث وغرف الأخبار"
            >
              <Download className="w-4 h-4" />
              تصدير MOS (XML)
            </a>
          )}

          {episodeId && canEdit && (
            <button
              type="button"
              onClick={handleManualDbSync}
              disabled={isSyncingDb}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 rounded-xl transition-colors border border-slate-200 disabled:opacity-50"
              title="حفظ ومزامنة فورية مع قاعدة بيانات SQLite"
            >
              <Database className={`w-4 h-4 ${isSyncingDb ? 'animate-spin text-blue-600' : ''}`} />
              {isSyncingDb ? 'جارٍ الحفظ...' : 'حفظ الآن'}
            </button>
          )}


          <button
            type="button"
            onClick={() => setIsPrompterOpen(true)}
            className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 rounded-xl transition-colors border border-slate-200"
            title="فتح شاشة الملقن التفاعلية للمذيع ومخرج الاستوديو"
          >
            <Tv className="w-4 h-4 text-slate-500" />
            <span>شاشة الملقن</span>
          </button>

          {episodeRecord ? (
            <ExportMenu
              items={[
                { id: 'rundown', label: 'رانداون الحلقة', hint: 'للمخرج والكنترول', build: () => episodeRundownDoc(episodeRecord, docContext()) },
                { id: 'presenter', label: 'ورقة المذيع', hint: 'المقدمة ونصوص الفقرات والأسئلة', build: () => presenterSheetDoc(episodeRecord, docContext()) },
                { id: 'preparation', label: 'نص إعداد الحلقة', build: () => episodePreparationDoc(episodeRecord, docContext()) },
                { id: 'autocue', label: 'نص الأوتوكيو', build: () => autocueDoc(episodeRecord.title, segments, docContext()) },
              ]}
            />
          ) : (
            <button
              type="button"
              onClick={handlePrint}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors"
              title="طباعة نسخة ورقية لاستوديو البث وغرفة المخرج"
            >
              <Printer className="w-4 h-4" />
              طباعة الرانداون
            </button>
          )}
          {canEdit && (
            <button
              type="button"
              onClick={() => {
                setInsertBefore(undefined);
                setEditingSegment(null);
                setIsAddModalOpen(true);
              }}
              className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-xl transition-colors shadow-xs"
            >
              <Plus className="w-4 h-4" />
              إضافة فقرة
            </button>
          )}
        </div>
      </div>

      {/* Segments Quick Search & Filter Bar */}
      {segments.length > 0 && (
        <div className="bg-white px-4 py-2.5 rounded-xl border border-slate-200 shadow-2xs flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 text-xs">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute start-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <input
              type="search"
              aria-label="البحث في فقرات الحلقة"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="بحث في عنوان الفقرة، السكريبت، المذيع أو الضيف..."
              className="min-h-[44px] w-full ps-8 pe-12 py-1.5 border border-slate-300 rounded-lg text-xs focus:ring-2 focus:ring-blue-500 [&::-webkit-search-cancel-button]:hidden"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="مسح بحث فقرات الحلقة"
                title="مسح بحث فقرات الحلقة"
                className="absolute end-0 top-1/2 grid min-h-[44px] min-w-[44px] -translate-y-1/2 place-items-center text-slate-600 hover:text-slate-900"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <span className="text-slate-500 font-medium">نوع الفقرة:</span>
            <select
              aria-label="نوع الفقرة"
              value={filterType}
              onChange={(e) => setFilterType(e.target.value)}
              className="px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs bg-white focus:ring-2 focus:ring-blue-500 font-medium"
            >
              <option value="ALL">جميع الفقرات ({segments.length})</option>
              <option value="INTRO">شارة / مقدمة</option>
              <option value="REPORT">تقرير مصور VT</option>
              <option value="LIVE_INTERVIEW">حوار مباشر</option>
              <option value="NEWS_ITEM">خبر قارئ</option>
              <option value="DISCUSSION">طاولة حوار</option>
              <option value="BREAK">فاصل إعلاني</option>
              <option value="OUTRO">تتر النهاية</option>
            </select>

            {(searchQuery || filterType !== 'ALL') && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setFilterType('ALL');
                }}
                className="text-2xs text-rose-600 hover:bg-rose-50 px-2 py-1 rounded-lg transition-colors font-bold"
              >
                إلغاء التصفية
              </button>
            )}

            <div className="text-2xs font-mono text-slate-500 bg-slate-100 px-2 py-1 rounded-lg">
              {displayedSegments.length} من {segments.length}
            </div>
          </div>
        </div>
      )}

      {/* Rundown Table */}
      <SortableScope onDrop={dropSegment} disabled={!canEdit}>
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <SizedTable preference="episode-rundown" className="workspace-dense-table w-full text-right text-xs">
            <thead>
              <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-600 font-bold">
                <th className="py-3 px-2.5 w-12 text-center">#</th>
                <th className="py-3 px-2.5 w-10 text-center">تمت</th>
                <th className="py-3 px-3 min-w-[12rem]" aria-label="الفقرة">الفقرة<TableSizeGrip axis="column" id="title" label="الفقرة" min={144} /></th>
                <th className="py-3 px-2.5" aria-label="النوع">النوع<TableSizeGrip axis="column" id="kind" label="النوع" /></th>
                <th className="py-3 px-2.5 font-mono text-center" aria-label="البداية">البداية<TableSizeGrip axis="column" id="start" label="البداية" /></th>
                <th className="py-3 px-2.5 font-mono text-center" aria-label="المدة المخططة">المدة المخططة<TableSizeGrip axis="column" id="duration" label="المدة" /></th>
                <th className="py-3 px-2.5 font-mono text-center hidden 2xl:table-cell" aria-label="النهاية">النهاية<TableSizeGrip axis="column" id="end" label="النهاية" /></th>
                <th className="py-3 px-2.5 min-w-[7.5rem]" aria-label="المذيع / الضيف">المذيع / الضيف<TableSizeGrip axis="column" id="presenter" label="المذيع / الضيف" min={104} /></th>
                <th className="py-3 px-2.5 min-w-[7rem]" aria-label="ملاحظات ومواد">ملاحظات ومواد<TableSizeGrip axis="column" id="media" label="ملاحظات ومواد" min={104} /></th>
                <th className="py-3 px-2.5" aria-label="الجاهزية">الجاهزية<TableSizeGrip axis="column" id="ready" label="الجاهزية" /></th>
                {canEdit && <th className="py-3 px-2.5 text-center w-28" aria-label="إجراءات">إجراءات<TableSizeGrip axis="column" id="actions" label="إجراءات" min={120} /></th>}
              </tr>
            </thead>
            <SortableList id="rundown" as="tbody" className="divide-y divide-slate-100 text-slate-800">
              {segments.length === 0 ? (
                <tr>
                  <td colSpan={canEdit ? 11 : 10} className="py-12 text-center text-slate-500">
                    لا توجد فقرات في جدول الرانداون بعد. انقر على "إضافة فقرة" لبدء تنظيم الحلقة.
                  </td>
                </tr>
              ) : displayedSegments.length === 0 ? (
                <tr>
                  <td colSpan={canEdit ? 11 : 10} className="py-10 text-center text-slate-500">
                    لا توجد فقرات تطابق بحثك أو التصفية الحالية.
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setFilterType('ALL');
                      }}
                      className="text-blue-700 hover:underline font-bold ms-2"
                    >
                      إعادة عرض جميع الفقرات
                    </button>
                  </td>
                </tr>
              ) : (
                displayedSegments.map((seg, idx) => {
                  const badgeInfo = typeBadges[seg.segmentType] || { label: seg.segmentType, variant: 'default' };
                  const planned = planRows.get(seg.id)!;
                  const recorded = recordedDurations.get(seg.id);
                  const checks = segmentReadiness(seg, episodeRecord, readinessCtx);

                  return (
                    <SortableItem
                      as="tr"
                      id={seg.id}
                      container="rundown"
                      label={seg.title}
                      tabIndex={focusSegment?.key === 'link' && focusSegment.id === seg.id ? -1 : undefined}
                      key={seg.id}
                      className={`hover:bg-slate-50/70 transition-colors ${
                        seg.isCompleted ? 'bg-emerald-50/30 line-through opacity-70' : ''
                      }`}
                    >
                      {({ handle }) => (
                      <>
                      {/* Order */}
                      <td className="py-3.5 px-2 text-center font-bold text-slate-500">
                        <span className="inline-flex items-center gap-0.5">
                          {canEdit && handle}
                          {idx + 1}
                        </span>
                      </td>

                      {/* Completed toggle */}
                      <td className="py-3.5 px-2.5 text-center">
                        <button
                          type="button"
                          onClick={() => toggleComplete(seg.id)}
                          aria-pressed={!!seg.isCompleted}
                          aria-label={`${seg.isCompleted ? 'أُذيعت' : 'تحديد كمُذاعة'}: ${seg.title}`}
                          className={`min-h-9 min-w-9 inline-flex items-center justify-center rounded-md transition-colors ${
                            seg.isCompleted ? 'text-emerald-700' : 'text-slate-400 hover:text-slate-600'
                          }`}
                          title={seg.isCompleted ? 'أُذيعت الفقرة' : 'تحديد الفقرة كمُذاعة'}
                        >
                          <CheckCircle2 className="w-4 h-4" />
                        </button>
                      </td>

                      {/* Title & Script excerpt */}
                      <td className="py-3.5 px-3">
                        {seg.topicId && topics.some((t) => t.id === seg.topicId) && (
                          <div className="text-2xs font-semibold text-slate-500">
                            محور {topics.findIndex((t) => t.id === seg.topicId) + 1}: {topics.find((t) => t.id === seg.topicId)?.title}
                          </div>
                        )}
                        <div className="font-bold text-slate-800 text-sm [overflow-wrap:anywhere]">{seg.title}</div>
                        <OgrafRundownSummary source={seg} duration={seg.durationSeconds} {...ografNames}
                          getVideos={() => linkedGraphicVideos(readinessCtx.media, seg.mediaIds || [])} />
                        {seg.editorialFlagId && <Badge variant="purple" size="sm" className="max-w-full whitespace-normal! wrap-anywhere">{storyFlagName(settings, seg.editorialFlagId)}</Badge>}
                        <TableSizeGrip axis="row" id={seg.id} label={seg.title} />
                        {seg.newsId && RbacService.hasPermission(apiService.getCurrentUser(), 'news.view') && apiService.getNewsCorrections().some(r => r.newsId === seg.newsId) && <a href={`/news/${encodeURIComponent(seg.newsId)}`} className="inline-flex min-h-11 items-center text-xs text-rose-700 underline">تصحيح مسجل</a>}
                        {seg.scriptText && (
                          <p className="text-2xs text-slate-500 line-clamp-1 mt-0.5" title={seg.scriptText}>
                            {seg.scriptText}
                          </p>
                        )}
                      </td>

                      {/* Type Badge */}
                      <td className="py-3.5 px-2.5">
                        <Badge variant={badgeInfo.variant} size="sm">
                          {badgeInfo.label}
                        </Badge>
                      </td>

                      <td className="py-3.5 px-2.5 text-center font-mono text-slate-600 font-semibold bg-slate-50/50">
                        {planned.startSeconds === null ? '—' : formatSecondsToTime(planned.startSeconds)}
                      </td>
                      <td className="py-3.5 px-2.5 text-center font-bold text-blue-700 bg-blue-50/30">
                        <span className="tabular-nums">{planned.durationSeconds === null ? 'غير محددة' : segmentClock(planned.durationSeconds)}</span>
                        {recorded !== undefined && <span className="block whitespace-nowrap text-2xs font-medium text-slate-700">البث المسجّل {segmentClock(recorded)}</span>}
                      </td>
                      <td className="py-3.5 px-2.5 text-center font-mono text-slate-600 font-semibold bg-slate-50/50 hidden 2xl:table-cell">
                        {planned.endSeconds === null ? '—' : formatSecondsToTime(planned.endSeconds)}
                      </td>

                      {/* Presenter / Guest */}
                      <td className="py-3.5 px-2.5">
                        <div className="space-y-0.5">
                          {seg.presenterName && (
                            <div className="flex items-center gap-1 text-slate-700 font-medium">
                              <UserIcon className="w-3 h-3 text-slate-500" />
                              <span>{seg.presenterName}</span>
                            </div>
                          )}
                          {segmentGuests(seg).map((g) => (
                            <div key={g.guestId} className="flex items-start gap-1 text-slate-700">
                              <span className="w-1.5 h-1.5 mt-1.5 shrink-0 rounded-full bg-slate-400" aria-hidden />
                              <span>{g.role === 'MAIN' ? 'الضيف' : g.role === 'CALLER' ? 'مداخلة' : 'معقّب'}: {g.guestName}</span>
                            </div>
                          ))}
                        </div>
                      </td>

                      {/* Notes & Linked News/Video */}
                      <td className="py-3.5 px-2.5 max-w-[10rem]">
                        <div className="space-y-1">
                          {seg.videoAssetUrl && (
                            <div className="flex items-center gap-1 text-2xs text-red-600">
                              <Video className="w-3 h-3 shrink-0" />
                              <span>فيديو مرفق</span>
                            </div>
                          )}
                          {seg.newsTitle && (
                            <div className="flex items-center gap-1 text-2xs text-blue-600">
                              <FileText className="w-3 h-3 shrink-0" />
                              <span className="min-w-0 line-clamp-2" title={seg.newsTitle}>
                                {seg.newsTitle}
                              </span>
                            </div>
                          )}
                          {seg.notes && (
                            <span className="text-2xs text-slate-500 block">{seg.notes}</span>
                          )}
                        </div>
                      </td>

                      {/* Readiness per department */}
                      <td className="py-3.5 px-2.5">
                        <div className="flex flex-wrap gap-1 max-w-[180px]">
                          <RundownSignals signals={segmentSignals(seg, checks, readinessCtx)} />
                          {checks.filter(item => !['text', 'video', 'guest', 'req:graphics', 'req:montage'].includes(item.key)).map((item) => (
                            <span
                              key={item.key}
                              title={`${departmentName(item.departmentId)}: ${item.detail}`}
                              className={`whitespace-nowrap text-2xs font-bold px-1.5 py-0.5 rounded-md border ${
                                item.state === 'ready'
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : item.state === 'pending'
                                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                                  : 'bg-rose-50 text-rose-700 border-rose-200'
                              }`}
                            >
                              {item.state === 'ready' ? '✓' : item.state === 'pending' ? '…' : '✗'} {item.label}
                            </span>
                          ))}
                          {canRequest && seg.segmentType !== 'BREAK' && (
                            <button
                              type="button"
                              onClick={() =>
                                setRequestDraft({
                                  title: '',
                                  link: { kind: 'segment', episodeId, segmentId: seg.id, title: `${episodeRecord?.title || 'حلقة'} — ${seg.title}` },
                                  sourceMediaIds: (seg.mediaIds || []).filter(id => readinessCtx.media.some(asset => asset.id === id && (asset.mediaType === 'AUDIO' || asset.mediaType === 'VIDEO'))),
                                })
                              }
                              className="text-2xs font-bold px-1.5 py-0.5 rounded-md border border-dashed border-violet-300 text-violet-700 hover:bg-violet-50"
                              title="طلب مونتاج أو جرافيك أو استديو لهذه الفقرة"
                            >
                              + طلب
                            </button>
                          )}
                        </div>
                      </td>

                      {/* Action buttons */}
                      {canEdit && (
                        <td className="py-3.5 px-2.5 text-center">
                          <div className="flex items-center justify-center gap-0">
                            <button
                              type="button"
                              onClick={() => handleMove(idx, 'UP')}
                              disabled={idx === 0}
                              className="p-1.5 text-slate-500 hover:text-slate-700 hover:bg-slate-100 rounded-md disabled:opacity-30 disabled:hover:bg-transparent"
                              aria-label={'تحريك الفقرة لأعلى: ' + seg.title}
                              title="تحريك لأعلى"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMove(idx, 'DOWN')}
                              disabled={idx === displayedSegments.length - 1}
                              className="p-1.5 text-slate-500 hover:text-slate-700 hover:bg-slate-100 rounded-md disabled:opacity-30 disabled:hover:bg-transparent"
                              aria-label={'تحريك الفقرة لأسفل: ' + seg.title}
                              title="تحريك لأسفل"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                            <button type="button" disabled={broadcast?.status === 'LIVE'}
                              onClick={() => { setEditingSegment(null); setInsertBefore(seg); setIsAddModalOpen(true); }}
                              className="grid size-11 shrink-0 place-items-center rounded-md text-blue-700 hover:bg-blue-50 disabled:opacity-40 pointer-fine:size-8"
                              aria-label={'إدراج فقرة قبل: ' + seg.title} title="إدراج فقرة قبلها">
                              <ListPlus size={16} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setInsertBefore(undefined);
                                setEditingSegment(seg);
                                setIsAddModalOpen(true);
                              }}
                              className="p-1.5 text-blue-700 hover:bg-blue-50 rounded-md"
                              aria-label={'تعديل الفقرة: ' + seg.title}
                              title="تعديل الفقرة"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDelete(seg.id)}
                              className="p-1.5 text-red-600 hover:bg-red-50 rounded-md"
                              aria-label={'حذف الفقرة: ' + seg.title}
                              title="حذف الفقرة"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      )}
                      </>
                      )}
                    </SortableItem>
                  );
                })
              )}
            </SortableList>
          </SizedTable>
        </div>
      </div>
      </SortableScope>

      {/* Add / Edit Segment Modal */}
      <RequestFormPage isOpen={!!requestDraft} onClose={() => setRequestDraft(null)} draft={requestDraft || undefined} onCreated={(t) => { setSyncStatusMsg(t); setTimeout(() => setSyncStatusMsg(null), 4000); }} />

      <SegmentModal
        isOpen={isAddModalOpen}
        onClose={() => {
          setIsAddModalOpen(false);
          setEditingSegment(null);
          setInsertBefore(undefined);
        }}
        onSave={handleSaveSegment}
        segment={editingSegment}
        insertBeforeTitle={insertBefore?.title}
        defaultTopicId={insertBefore?.topicId}
        rundown={segments}
        plannedDurationMinutes={plannedDurationMinutes}
        guests={guests}
        newsList={newsList}
        defaultPresenter={defaultPresenter}
        episodeId={episodeId}
        topics={topics}
        focusField={focusSegment?.key === 'text' ? 'segment-script-textarea' : focusSegment?.key === 'video' ? 'segment-video-input' : undefined}
      />

      {/* Broadcast Teleprompter Modal */}
      <TeleprompterModal
        userId={userId}
        isOpen={isPrompterOpen}
        onClose={() => setIsPrompterOpen(false)}
        segments={segments}
        episodeTitle={episodeRecord?.title || 'شاشة الملقن للفقرات'}
        episodeId={episodeId}
      />

    </div>
  );
};

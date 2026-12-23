import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { EyeOff, ListPlus, Pencil, Play, RefreshCw, Timer, TimerReset, Trash2 } from 'lucide-react';
import { Modal } from '../common/Modal';
import { CgUrgentEditor } from './CgUrgentEditor';
import { ApiError, apiFetch } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { bridgePath, cgCommand, cgPagePath, type CgItem, type CgPage, type CgPanelProps, useCgCommand, useCgQuery } from './cgApi';
import { CgError, CgFields, CgIconButton, CgPager, CgReorderButtons, CgTitle, cgButton, cgInput, cgPanel, cgPrimary, cgRemove, cgRow } from './CgControls';
import { CgUrgentPlayback, type CgUrgentLive, type CgUrgentPlaybackState } from './CgUrgentPlayback';
import { CgUrgentRowTiming, CgUrgentTiming } from './CgUrgentTiming';
import { verifyManualUrgent } from './cgUrgentTimer';
import { airReadingIsFresh, type CgUrgentAir } from './CgUrgentOnAir';
import { cgPartialDeletion, confirmCgDeletion, readCgSelectionPages, useCgRowSelection } from './CgBulkSelection';
import { SelectionCheckbox } from '../common/SelectionCheckbox';
import { RowHighlightToggle, useRowHighlight } from '../common/RowHighlightToggle';
import { apiService } from '../../services/api';
import { CgUrgentManual, type UrgentManualMode } from './CgUrgentManual';

type Edit = { id?: string; beforeId?: string; beforeTitle?: string; revision: number; values: Record<string, string>; enabled: boolean; liveReview?: string };
const selectionLimit = 40;
const statusFilters = [
  ['ALL', 'كل الحالات'], ['ENABLED', 'مفعّلة'], ['DISABLED', 'معطّلة'], ['LIVE', 'على الهواء'], ['SELECTED', 'المحدد'],
] as const;
type StatusFilter = (typeof statusFilters)[number][0];
type RowSort = 'sequence' | 'title-asc' | 'title-desc';
const enabledUrgent = (item: CgItem) => item.enabled !== false && item.state !== 'disabled';
const states: Record<string, string> = { on_air: 'على الهواء', disabled: 'معطّل', selected: 'محدّد في الجسر', ready: 'جاهز', approved: 'معتمد', saved: 'محفوظ' };

export function CgUrgents({ station, canEdit, canAir, onConnection, linked = false }: CgPanelProps & { linked?: boolean }) {
  const [highlightRows, setHighlightRows] = useRowHighlight(apiService.getCurrentUser().id, 'urgent');
  const [page, setPage] = useState(0);
  const [term, setTerm] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<StatusFilter>('ALL');
  const [sort, setSort] = useState<RowSort>('sequence');
  const [edit, setEdit] = useState<Edit | null>(null);
  const editTrigger = useRef<HTMLButtonElement>(null);
  const inlineEdit = edit && !edit.liveReview ? edit : undefined;
  const [rowTiming, setRowTiming] = useState<{ item: CgItem; revision: number } | null>(null);
  const [selectionActions, setSelectionActions] = useState<HTMLDivElement | null>(null);
  const [manualItem, setManualItem] = useState<{ item: CgItem; mode: UrgentManualMode; liveReview?: string } | null>(null);
  const manual = useCgQuery<{ live?: CgUrgentLive }>(bridgePath(station.id, '/urgent/manual'), 5000, undefined, 'urgent');
  const onAir = useCgQuery<CgUrgentAir>(bridgePath(station.id, '/urgent/on-air'), 2500, undefined, 'urgent');
  const playback = useCgQuery<CgUrgentPlaybackState>(bridgePath(station.id, '/urgent/playback'), 5000, undefined, 'urgent');
  // A successful manual read can be empty even when a monitored layer is on air.
  const checkedAt = onAir.checkedAt;
  const connectionError = onAir.error || manual.error || playback.error;
  useEffect(() => {
    if (checkedAt || connectionError) onConnection?.({ url: bridgePath(station.id, '/urgent/on-air'), checkedAt, error: connectionError });
  }, [station.id, checkedAt, connectionError, onConnection]);
  const board = useCgQuery<CgPage>(bridgePath(station.id, cgPagePath('/urgent', page, search)), edit || rowTiming ? 0 : 10000, undefined, 'urgent');
  const revision = board.data?.revision;
  // Both operations act on the same IDs. Invalidate the entire selection when
  // a fresh revision arrives; never silently retain just the eligible subset.
  const selection = useCgRowSelection<string>(revision == null ? undefined : JSON.stringify([revision, search]));
  const selected = selection.selected;
  const [selectionRows, setSelectionRows] = useState<ReadonlyMap<string, CgItem>>(() => new Map());
  const setSelection = (ids: string[], items: CgItem[] = []) => {
    const current = new Map(selectionRows);
    for (const row of [...(board.data?.items ?? []), ...items]) {
      if (row.id) current.set(row.id, row);
    }
    const retained = new Map(ids.flatMap(id => {
      const row = current.get(id);
      return row ? [[id, row] as const] : [];
    }));
    setSelectionRows(retained);
    selection.setSelected(ids);
  };
  const command = useCgCommand();
  const airCommand = useCgCommand();
  const editable = canEdit && board.data?.revision != null;
  const boardReady = Boolean(board.data && !board.error && (board.data.collectionTotal ?? board.data.total) > 0);
  const editFields = board.data?.fields ?? [];
  const [lastShow, setLastShow] = useState<{ review: string; headline: string }>();
  const currentLive = manual.data?.live;
  const liveItem = currentLive && board.data?.items.find(item => item.id === currentLive.itemId);
  // A row title is only a hint on older bridges. Do not infer a target for
  // controls from a title, a filtered result or a partial page.
  const marked = !board.error && !search && board.data && board.data.page === 0 && board.data.pageCount === 1
    && board.data.items.length === (board.data.collectionTotal ?? board.data.total)
    ? board.data.items.filter(item => item.state === 'on_air') : [];
  const knownAir = !manual.error && !manual.pending && !playback.error && !playback.pending;
  const refreshAir = useCallback(() => Promise.all([manual.refresh(), playback.refresh(), onAir.refresh()]),
    [manual.refresh, playback.refresh, onAir.refresh]);
  const hideable = !linked && knownAir && !playback.data?.run && canAir ? currentLive : undefined;
  const canReplace = (review: string | undefined) => !review || (knownAir && currentLive?.review === review && !playback.data?.run);
  const aired = (item: CgItem) => (!board.error && item.state === 'on_air') ||
    (!!item.id && knownAir && !playback.data?.run && currentLive?.itemId === item.id);
  const matchesFilter = (item: CgItem) => {
    if (filter === 'ENABLED') return enabledUrgent(item);
    if (filter === 'DISABLED') return !enabledUrgent(item);
    if (filter === 'LIVE') return aired(item);
    if (filter === 'SELECTED') return !!item.id && selected.includes(item.id);
    return true;
  };
  const rows = (board.data?.items ?? []).map((item, index) => ({
    item, index, rank: item.position ?? (!search ? (board.data?.page ?? 0) * 20 + index + 1 : undefined),
  })).filter(({ item }) => (inlineEdit?.id && item.id === inlineEdit.id) || matchesFilter(item));
  if (sort !== 'sequence') rows.sort((a, b) => (sort === 'title-asc' ? 1 : -1) * a.item.title.localeCompare(b.item.title, 'ar') || a.index - b.index);
  const anchorVisible = Boolean(inlineEdit?.beforeId && rows.some(({ item }) => item.id === inlineEdit.beforeId));
  const selectableIds = rows.flatMap(({ item }) => item.id && !aired(item) ? [item.id] : []);
  const visibleCount = rows.filter(({ item }) => !!item.id && selected.includes(item.id)).length;
  const selectedOnPage = selectableIds.filter(id => selected.includes(id)).length;
  const allOnPage = selectableIds.length > 0 && selectedOnPage === selectableIds.length;
  const uncertainAir = Boolean(onAir.error || onAir.pending) ||
    (linked && (!airReadingIsFresh(onAir.data, onAir.data?.bridgeNowMs && onAir.checkedAt
      ? onAir.data.bridgeNowMs + (Date.now() - onAir.checkedAt) : Date.now()) || Boolean(onAir.data?.tracked && !currentLive?.itemId)));
  const selectionBusy = Boolean(edit || rowTiming || command.busy || airCommand.busy || manualItem);
  const deleteDisabled = Boolean(selectionBusy || board.error || !knownAir || playback.data?.run || uncertainAir);
  const selectedRows = selected.map(id => board.data?.items.find(item => item.id === id) ?? selectionRows.get(id));
  const containsOnAir = selectedRows.some(item => !item || aired(item));
  const playbackSelectionError = selected.length > selectionLimit
    ? 'اختر 40 عاجلًا كحد أقصى لكل دورة.'
    : selectedRows.some(item => !item || !enabledUrgent(item))
      ? 'بعض العواجل المحددة غير صالحة للدورة. ألغِ تحديد العواجل المعطّلة.'
      : undefined;
  const selectAllVisibleResults = () => command.run(async () => {
    if (revision == null || board.error || !knownAir || filter === 'SELECTED') return;
    const observed: CgItem[] = [];
    try {
      const ids = await readCgSelectionPages(revision, async index => {
        const snapshot = await apiFetch<CgPage>(bridgePath(station.id, cgPagePath('/urgent', index, search)), { cache: 'no-store' });
        return { ...snapshot, rows: snapshot.items };
      }, items => items.flatMap(item => {
        if (!item.id || !matchesFilter(item) || aired(item)) return [];
        observed.push(item);
        return [item.id];
      }));
      setSelection(ids, observed);
    } catch (error) { await board.refresh(); throw error; }
  });

  const hide = (target: CgUrgentLive) => airCommand.run(async () => {
    if (!hideable || hideable.review !== target.review || command.busy) return;
    if (!await confirmDialog({ title: 'إخفاء العاجل المعروض؟',
      message: 'سيُزال العرض الفردي الحالي من الطبقة ' + target.layer + '.', confirmLabel: 'تأكيد الإخفاء', danger: true })) return;
    try {
      const [current] = await Promise.all([
        apiFetch<CgUrgentPlaybackState>(bridgePath(station.id, '/urgent/playback'), { cache: 'no-store' }),
        verifyManualUrgent(station.id, target),
      ]);
      if (current.run) throw new Error('بدأت دورة عواجل. راجع حالة العرض قبل إجراء آخر.');
      await cgCommand(station.id, '/urgent/manual', { action: 'hide', review: target.review });
    } finally {
      await Promise.all([manual.refresh(), playback.refresh(), board.refresh()]);
    }
  });

  function openEdit(item?: CgItem, liveReview?: string, trigger?: HTMLButtonElement, before?: CgItem) {
    if (edit || board.data?.revision == null) return;
    editTrigger.current = trigger ?? null;
    command.clearError();
    setEdit({ id: item?.id, beforeId: before?.id, beforeTitle: before?.title, revision: board.data.revision, values: Object.fromEntries(editFields.map(field => [field.name, item?.values?.[field.name] ?? ''])), enabled: item?.enabled !== false, liveReview });
  }
  const write = (body: { action: string; revision: number; id?: string; row?: object; timing?: object }, after?: () => void) => command.run(async () => {
    if (!editable || board.error || body.revision !== board.data?.revision) return;
    try {
      const saved = await cgCommand<{ id: string; revision: number }>(station.id, '/urgent', body);
      if (body.action === 'insert' && (!saved?.id || saved.id === body.id || !Number.isInteger(saved.revision) || saved.revision <= body.revision)) {
        throw new Error('تعذّر تأكيد موضع العاجل. راجع الجدول قبل إعادة المحاولة.');
      }
      after?.();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'urgent_stale') {
        throw new Error('تغيّر جدول العواجل قبل تنفيذ الإجراء. يُعاد تحميل الجدول؛ راجع الترتيب الجديد.');
      }
      throw error;
    } finally {
      await board.refresh();
    }
  });
  const [deleteNotice, setDeleteNotice] = useState('');
  const removeSaved = (ids: string[]) => command.run(async () => {
    if (!editable || deleteDisabled || revision == null || !ids.length) return;
    const title = 'حذف من العواجل المحفوظة؟';
    if (!await confirmCgDeletion(title, station.name, ids.length, 'الحذف من جدول العواجل المحفوظة.')) return;
    setDeleteNotice('');
    let version = revision;
    let confirmed = 0;
    try {
      for (const id of ids) {
        const [manualState, playState, observed] = await Promise.all([
          apiFetch<{ live?: CgUrgentLive }>(bridgePath(station.id, '/urgent/manual'), { cache: 'no-store' }),
          apiFetch<CgUrgentPlaybackState>(bridgePath(station.id, '/urgent/playback'), { cache: 'no-store' }),
          linked ? apiFetch<CgUrgentAir>(bridgePath(station.id, '/urgent/on-air'), { cache: 'no-store' }) : undefined,
        ]);
        if (manualState.live?.itemId === id || playState.run || linked &&
          (!airReadingIsFresh(observed) || Boolean(observed?.tracked && !manualState.live?.itemId))) {
          throw new Error('تغيّرت حالة الهواء. راجع الجدول مجددًا.');
        }
        const result = await cgCommand<{ id: string; revision: number }>(station.id, '/urgent', { action: 'remove', revision: version, id });
        if (result.id !== id || !Number.isInteger(result.revision) || result.revision <= version) throw new Error('لم يؤكد الجسر نسخة الجدول الجديدة.');
        version = result.revision;
        confirmed++;
      }
      setDeleteNotice('تم حذف ' + confirmed + ' من العواجل المحفوظة.');
      setPage(0);
    } catch (error) {
      throw cgPartialDeletion(error, confirmed, ids.length);
    } finally {
      setSelection([]);
      await Promise.all([board.refresh(), refreshAir()]);
    }
  });
  const closeEdit = () => {
    setEdit(null);
    command.clearError();
    const trigger = editTrigger.current;
    if (trigger) requestAnimationFrame(() => trigger.focus());
  };
  const saveEdit = (draft: Edit) => {
    if (!canReplace(draft.liveReview)) return;
    if (draft.beforeId && (!board.data?.canInsert || !anchorVisible)) return;
    void write({ action: draft.id ? 'update' : draft.beforeId ? 'insert' : 'add', revision: draft.revision, id: draft.id ?? draft.beforeId,
      row: { values: draft.values, enabled: draft.enabled } }, () => {
      closeEdit();
      if (draft.liveReview && liveItem?.id === draft.id && liveItem) {
        setManualItem({ item: liveItem, mode: 'replace', liveReview: draft.liveReview });
      }
    });
  };
  const editorRow = (draft: Edit) => <tr role="row" className="block @3xl:table-row">
    <td role="cell" colSpan={4} className="block px-2 py-2 @3xl:table-cell">
      <CgUrgentEditor title={draft.id ? 'تعديل العاجل' : draft.beforeId ? 'إدراج عاجل قبل «' + draft.beforeTitle + '»' : 'إضافة عاجل إلى الجدول'} fields={editFields}
        values={draft.values} enabled={draft.enabled} busy={command.busy}
        blocked={!editable || Boolean(board.error) || Boolean(draft.beforeId && (!anchorVisible || !board.data?.canInsert))}
        stale={draft.revision !== board.data?.revision} error={command.error || board.error}
        onValues={values => setEdit({ ...draft, values })} onEnabled={enabled => setEdit({ ...draft, enabled })}
        onSave={() => saveEdit(draft)} onCancel={closeEdit} />
    </td>
  </tr>;
  return <div className="min-w-0 space-y-3">
    <CgUrgentPlayback linked={linked} onAir={onAir} refresh={refreshAir} station={station} canEdit={canEdit} canAir={canAir} selected={selected} boardReady={boardReady} selectionActions={selectionActions}
      markedTitle={marked.length === 1 && !currentLive ? marked[0].title : undefined}
      selectionError={playbackSelectionError} selectionBusy={selectionBusy} boardError={board.error}
      refreshSelection={() => Promise.all([board.refresh(), manual.refresh(), playback.refresh(), onAir.refresh()])}
      manual={manual} playback={playback} hiding={airCommand.busy} onHideLive={target => void hide(target)} liveTitle={board.error ? undefined : liveItem?.title} confirmedTitle={lastShow && lastShow.review === currentLive?.review ? lastShow.headline : undefined}
      onEditLive={!linked && liveItem && currentLive && liveItem.enabled !== false && editable && !edit && !command.busy && !board.error && editFields.length > 0
        ? () => openEdit(liveItem, currentLive.review) : undefined}
      onStarted={ids => setSelection(selected.filter(id => !ids.includes(id)))} />
    <CgError error={airCommand.error} />
    <section className={cgPanel + ' @container'}>
      <CgTitle title="العواجل المحفوظة" note={board.data && board.data.total + ' في القائمة'}>
        <RowHighlightToggle enabled={highlightRows} onChange={setHighlightRows} label="تمييز حالات العواجل" />
        <CgIconButton icon={RefreshCw} label="تحديث الجدول" onClick={() => void board.refresh()} />
        {editable && <button type="button" className={cgPrimary} disabled={!!edit || !editFields.length || command.busy || Boolean(board.error)} onClick={event => openEdit(undefined, undefined, event.currentTarget)}>إضافة عاجل</button>}
      </CgTitle>
      {deleteNotice && <p role="status">{deleteNotice}</p>}
      <div className="grid gap-2 border-y border-slate-200 bg-slate-50 p-2 @4xl:grid-cols-[minmax(0,1fr)_auto] @4xl:items-end">
        <form className="flex min-w-0 gap-2" onSubmit={event => { event.preventDefault(); if (term.trim() !== search) setSelection([]); setSearch(term.trim()); setPage(0); }}>
          <input aria-label="بحث العواجل" type="search" className={cgInput + ' max-w-sm'} placeholder="ابحث عن عنوان أو نص عاجل"
            maxLength={120} disabled={!!inlineEdit || command.busy} value={term} onChange={event => setTerm(event.target.value)} />
          <button className={cgButton} disabled={!!inlineEdit || command.busy}>بحث</button>
        </form>
        <div className="grid min-w-0 grid-cols-2 items-end gap-2 @2xl:grid-cols-[minmax(0,11rem)_minmax(0,11rem)_auto]">
          <label className="grid min-w-0 gap-1 text-xs font-semibold">حالة الصف في هذه الصفحة
            <select className={cgInput} disabled={!!inlineEdit || command.busy} value={filter} onChange={event => setFilter(event.target.value as StatusFilter)}>
              {statusFilters.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="grid min-w-0 gap-1 text-xs font-semibold">ترتيب عرض هذه الصفحة
            <select className={cgInput} disabled={!!inlineEdit} value={sort} onChange={event => setSort(event.target.value as RowSort)}>
              <option value="sequence">ترتيب البث</option>
              <option value="title-asc">العنوان تصاعديًا</option>
              <option value="title-desc">العنوان تنازليًا</option>
            </select>
          </label>
          {(term || search || filter !== 'ALL' || sort !== 'sequence') && <button type="button" className={cgButton + ' col-span-2 justify-self-start @2xl:col-span-1'} disabled={!!inlineEdit} onClick={() => {
            setSelection([]); setTerm(''); setSearch(''); setPage(0); setFilter('ALL'); setSort('sequence');
          }}>إعادة ضبط الفلاتر</button>}
        </div>
        <p className="text-xs text-slate-700 @4xl:col-span-2">البحث في كامل الجدول. الفلاتر وترتيب العرض للصفحة الحالية. استخدم السهمين لتغيير ترتيب البث.</p>
        {board.data && <p role="status" className="text-xs font-semibold tabular-nums text-slate-800 @4xl:col-span-2">
          {rows.length} من {board.data.items.length} في هذه الصفحة · {board.data.total} عبر كل صفحات نتائج البحث
        </p>}
      </div>
      <CgError error={board.error && (board.data ? 'تعذّر تحديث الجدول. تظهر آخر نسخة متاحة. ' : '') + board.error} />
      {!edit && <CgError error={command.error} />}
      {board.pending && <p role="status">جارٍ تحميل العواجل…</p>}
      {board.data && !rows.length && <p className="rounded-lg border border-dashed border-slate-300 p-3 text-sm text-slate-700">
        {board.data.items.length ? 'لا عواجل تطابق الحالة في هذه الصفحة.' : search ? 'لم يجد الجسر عواجل تطابق البحث.' : 'لا توجد عواجل في الجدول.'}
      </p>}
      {editable && <div role="group" aria-label="إجراءات المحدد من العواجل" className="space-y-2 rounded-lg border border-slate-200 bg-white p-2">
        <div className={cgRow + ' justify-between'}>
          <div className={cgRow}>
            <SelectionCheckbox label="تحديد الصفحة" showLabel checked={allOnPage} mixed={selectedOnPage > 0 && !allOnPage}
              disabled={selectionBusy || !!board.error || !knownAir || !selectableIds.length}
              onChange={checked => setSelection(checked ? [...new Set([...selected, ...selectableIds])] : selected.filter(id => !selectableIds.includes(id)))} />
            {board.data && board.data.pageCount > 1 && filter !== 'SELECTED' && <button type="button" className={cgButton}
              disabled={selectionBusy || !!board.error || !knownAir} onClick={() => void selectAllVisibleResults()}>تحديد كل النتائج</button>}
            <span role="status" className="text-xs font-semibold tabular-nums text-slate-700">
              {selected.length ? selected.length + ' محدد' : 'لم يُحدّد شيء'}
              {selected.length > visibleCount && ' · ' + (selected.length - visibleCount) + ' خارج العرض الحالي'}
            </span>
            {!!selected.length && <button type="button" className={cgButton} disabled={selectionBusy}
              onClick={() => setSelection([])}>مسح التحديد</button>}
          </div>
          <div className={cgRow}>
            <div ref={setSelectionActions} className="contents" />
            <button type="button" className={cgRemove + ' inline-flex items-center gap-1.5'}
              disabled={deleteDisabled || containsOnAir || !selected.length}
              aria-describedby={selected.length && (deleteDisabled || containsOnAir) ? 'cg-urgent-delete-help' : undefined}
              onClick={() => void removeSaved([...selected])}>
              <Trash2 size={16} aria-hidden="true" /> حذف المحدد{selected.length ? ' (' + selected.length + ')' : ''}
            </button>
          </div>
        </div>
        {!!selected.length && (deleteDisabled || containsOnAir) && <p id="cg-urgent-delete-help" className="text-xs text-slate-600">
          {playback.data?.run ? 'يتاح الحذف بعد انتهاء دورة العواجل.' : !knownAir || uncertainAir ? 'بانتظار التحقق من حالة الهواء قبل الحذف.'
            : containsOnAir ? 'ألغِ تحديد العواجل المعروضة على الهواء قبل الحذف.' : 'الحذف غير متاح حتى انتهاء الإجراء الحالي أو تحديث الجدول.'}
        </p>}
      </div>}
      {(rows.length > 0 || inlineEdit) && <table role="table" aria-label="جدول العواجل" className="block w-full text-start @3xl:table @3xl:table-fixed">
        <thead role="rowgroup" className="sr-only @3xl:not-sr-only @3xl:table-header-group">
          <tr role="row" className="border-b border-slate-200 bg-slate-50 text-xs text-slate-700">
            <th role="columnheader" scope="col" className="w-16 px-2 py-2 text-start">الترتيب</th>
            <th role="columnheader" scope="col" className="px-2 py-2 text-start">خبر العاجل</th>
            <th role="columnheader" scope="col" className="w-28 px-2 py-2 text-start">الحالة</th>
            <th role="columnheader" scope="col" className="w-[19rem] px-2 py-2 text-start">الإجراءات</th>
          </tr>
        </thead>
        <tbody role="rowgroup" className="block @3xl:table-row-group">
        {inlineEdit && !inlineEdit.id && (!inlineEdit.beforeId || !anchorVisible) && editorRow(inlineEdit)}
        {rows.map(({ item, index, rank }) => {
        const id = item.id;
        const total = board.data?.collectionTotal ?? (!search ? board.data?.total : undefined);
        const disabled = command.busy || Boolean(board.error);
        const chosen = !!id && selected.includes(id);
        const onAir = aired(item);
        const ready = !board.error && enabledUrgent(item) && (item.state === 'ready' || item.state === 'approved');
        const tone = highlightRows && onAir ? ' bg-red-50 hover:bg-red-100'
          : chosen ? ' bg-blue-50 hover:bg-blue-100'
            : highlightRows && ready ? ' bg-emerald-50 hover:bg-emerald-100' : '';
        const canHideRow = !!hideable && hideable.itemId === id;
        const selectable = !!id && enabledUrgent(item);
        return <Fragment key={id ?? index}>
          {inlineEdit && id && inlineEdit.beforeId === id && editorRow(inlineEdit)}
          <tr role="row" className={'grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1 border-t border-slate-200 px-2 py-2 @3xl:table-row' + tone}>
            <td role="cell" className="flex items-center gap-1 @3xl:table-cell @3xl:p-2 @3xl:align-top">
              <div className="flex items-center gap-1">
                {id && editable && <SelectionCheckbox label={'اختيار ' + item.title} checked={chosen}
                  disabled={selectionBusy || !!board.error || (!chosen && (onAir || !knownAir))}
                  onChange={checked => setSelection(checked ? [...selected, id] : selected.filter(value => value !== id))} />}
                {rank !== undefined && <span className="font-mono text-xs tabular-nums text-slate-700" title="ترتيب البث">
                  <span className="sr-only">ترتيب البث </span>{rank}
                </span>}
              </div>
            </td>
            <td role="cell" className="min-w-0 self-center @3xl:table-cell @3xl:p-2 @3xl:align-top">
              <h3 dir="auto" className="font-bold text-slate-900 [overflow-wrap:anywhere]">{item.title}</h3>
            {editFields.length > 0 && item.values && <dl className="mt-1 grid gap-x-3 gap-y-1 text-xs text-slate-700 sm:grid-cols-2">
              {editFields.map(field => <div className="min-w-0 break-words" key={field.name}><dt className="inline font-semibold">{field.label} · </dt><dd className="inline" dir="auto">{item.values?.[field.name] || '—'}</dd></div>)}
            </dl>}
            </td>
            <td role="cell" className="col-start-2 @3xl:table-cell @3xl:p-2 @3xl:align-top">
              <span className={'inline-block rounded-md px-2 py-0.5 text-xs font-semibold ' + (onAir ? 'bg-red-100 text-red-900' : 'bg-slate-100 text-slate-700')}>
                {onAir ? 'على الهواء' : !enabledUrgent(item) ? 'معطّل'
                  : item.state === 'on_air' || (board.error && (item.state === 'ready' || item.state === 'approved')) ? 'بانتظار التحقق'
                    : states[item.state] ?? item.state}
              </span>
              {chosen && <span className="mt-1 block text-xs font-semibold text-blue-800">محدّد</span>}
            </td>
            <td role="cell" className="col-span-2 min-w-0 @3xl:table-cell @3xl:p-2 @3xl:align-top">
          {id && <div role="group" aria-label={'إجراءات ' + item.title} className="flex min-w-0 flex-wrap items-center gap-1">
            <CgIconButton icon={Play} label={'عرض الآن: ' + item.title} tooltip="عرض الآن" tone="signal" disabled={!canEdit || disabled || !selectable}
              onClick={event => { event.currentTarget.focus(); setManualItem({ item, mode: 'direct' }); }} />
            <CgIconButton icon={Timer} label={'عرض بمؤقّت: ' + item.title} tooltip="عرض بمؤقّت" tone="signal" disabled={!canEdit || disabled || !selectable}
              onClick={event => { event.currentTarget.focus(); setManualItem({ item, mode: 'timed' }); }} />
            {canHideRow && <CgIconButton icon={EyeOff} label={'إخفاء العاجل المعروض ' + item.title} tooltip="إخفاء العاجل المعروض"
              tone="danger" disabled={airCommand.busy || command.busy} onClick={() => void hide(hideable)} />}
            {editable && <>
              <CgIconButton icon={Pencil} label={'تحرير ' + item.title} tooltip="تحرير العاجل" disabled={disabled || !!edit || !editFields.length}
                aria-expanded={inlineEdit?.id === id} onClick={event => openEdit(item, undefined, event.currentTarget)} />
              {board.data?.canInsert && <CgIconButton icon={ListPlus} label={'إدراج عاجل قبل ' + item.title}
                tooltip="إدراج قبله في ترتيب البث" disabled={disabled || !!edit || !editFields.length}
                aria-expanded={inlineEdit?.beforeId === id} onClick={event => openEdit(undefined, undefined, event.currentTarget, item)} />}
              <CgReorderButtons label={item.title} canUp={rank !== undefined && rank > 1}
                canDown={rank !== undefined && total !== undefined && rank < total} disabled={disabled || !!inlineEdit}
                onMove={action => {
                  if (board.data?.revision != null) void write({ action, revision: board.data.revision, id });
                }} />
              <CgIconButton icon={TimerReset} label="توقيت العاجل" disabled={disabled || !!inlineEdit} onClick={() => {
                if (board.data?.revision != null) { command.clearError(); setRowTiming({ item, revision: board.data.revision }); }
              }} />
              <CgIconButton icon={Trash2} label="إزالة العاجل" tone="danger" disabled={deleteDisabled || onAir}
                onClick={() => void removeSaved([id])} />
            </>}
          </div>}
            </td>
          </tr>
          {inlineEdit && id && inlineEdit.id === id && editorRow(inlineEdit)}
        </Fragment>;
      })}
        </tbody>
      </table>}
      {board.data && <CgPager page={board.data.page} count={board.data.pageCount} disabled={!!inlineEdit} onPage={setPage} />}
    </section>
    <CgUrgentTiming station={station} canAir={canAir} />
    {rowTiming && <CgUrgentRowTiming title={rowTiming.item.title} initial={rowTiming.item.timing} busy={command.busy} error={command.error}
      stale={rowTiming.revision !== board.data?.revision} onClose={() => setRowTiming(null)}
      onSave={timing => void write({ action: 'timing', id: rowTiming.item.id, revision: rowTiming.revision, timing }, () => setRowTiming(null))} />}
    <Modal isOpen={!!edit?.liveReview} onClose={() => { if (!command.busy) closeEdit(); }} title="تعديل العاجل المعروض">
      {edit?.liveReview && <form className="space-y-3" onSubmit={event => { event.preventDefault(); saveEdit(edit); }}>
        {edit.liveReview && <p className="text-sm text-slate-700">سيُحفظ التعديل في الجدول. يتطلب استبدال الرسم المعروض مراجعة وتأكيدًا جديدين.</p>}
        <CgFields fields={editFields} values={edit.values} onChange={values => setEdit({ ...edit, values })} />
        <CgError error={command.error} />
        {edit.revision !== board.data?.revision && <p role="status">تغيّر إصدار الجدول. انسخ التعديلات اللازمة ثم افتح العنصر مجددًا.</p>}
        {!canReplace(edit.liveReview) && <p role="status">تغيّر العرض اليدوي أو تعذّر التحقق منه. حدّث حالة العرض قبل المتابعة.</p>}
        <button className={cgPrimary} disabled={command.busy || !canReplace(edit.liveReview) || edit.revision !== board.data?.revision}>حفظ ومراجعة الاستبدال</button>
      </form>}
    </Modal>
    {manualItem?.item.id && <CgUrgentManual stationId={station.id} stationName={station.name} itemId={manualItem.item.id} title={manualItem.liveReview ? undefined : manualItem.item.title}
      onConfirmed={(review, headline) => setLastShow({ review, headline })} mode={manualItem.mode} replacementAvailable={canReplace(manualItem.liveReview)} canAir={canAir && knownAir && !airCommand.busy} onClose={() => setManualItem(null)} refresh={async () => {
        await Promise.all([board.refresh(), refreshAir()]);
      }} />}
  </div>;
}

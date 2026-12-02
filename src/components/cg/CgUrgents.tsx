import { useCallback, useState } from 'react';
import { EyeOff, Pencil, Play, Timer, Trash2 } from 'lucide-react';
import { Modal } from '../common/Modal';
import { ApiError, apiFetch } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { bridgePath, cgCommand, cgPagePath, type CgItem, type CgPage, type CgPanelProps, useCgCommand, useCgQuery } from './cgApi';
import { CgError, CgFields, CgPager, CgReorderButtons, CgTitle, cgAir, cgButton, cgInput, cgPanel, cgPrimary, cgRemove, cgRow } from './CgControls';
import { CgUrgentPlayback, type CgUrgentLive, type CgUrgentPlaybackState } from './CgUrgentPlayback';
import { CgUrgentRowTiming, CgUrgentTiming } from './CgUrgentTiming';
import { verifyManualUrgent } from './cgUrgentTimer';
import { airReadingIsFresh, type CgUrgentAir } from './CgUrgentOnAir';

type Edit = { id?: string; revision: number; values: Record<string, string>; enabled: boolean; liveReview?: string };
type ManualPreview = {
  review: string; values: Record<string, string>; layer: number; autoHideSeconds: number; replacesGraphic: boolean;
  stopsRun: boolean; stopsBulletin: boolean; graphicName?: string;
};
interface ManualStatus {
  preview?: ManualPreview;
  live?: { itemId: string; layer: number; review: string };
  durations?: number[];
  canRehearse?: boolean;
  rehearsalStarted?: boolean;
  sceneConfirmed?: boolean;
  autoHideFailed?: boolean;
}
type ManualReview = { itemId: string; duration: number; rehearsal: boolean; plan: ManualPreview };
const selectionLimit = 40;
const statusFilters = [
  ['ALL', 'كل الحالات'], ['ENABLED', 'مفعّلة'], ['DISABLED', 'معطّلة'], ['LIVE', 'على الهواء'], ['SELECTED', 'المحدد للتشغيل'],
] as const;
type StatusFilter = (typeof statusFilters)[number][0];
type RowSort = 'sequence' | 'title-asc' | 'title-desc';
const enabledUrgent = (item: CgItem) => item.enabled !== false && item.state !== 'disabled';
const states: Record<string, string> = { on_air: 'على الهواء', disabled: 'معطّل', selected: 'محدّد', ready: 'جاهز', saved: 'محفوظ' };

export function CgUrgents({ station, canEdit, canAir, onConnection, linked = false }: CgPanelProps & { linked?: boolean }) {
  const [page, setPage] = useState(0);
  const [term, setTerm] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<StatusFilter>('ALL');
  const [sort, setSort] = useState<RowSort>('sequence');
  const [edit, setEdit] = useState<Edit | null>(null);
  const [rowTiming, setRowTiming] = useState<{ item: CgItem; revision: number } | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [manualItem, setManualItem] = useState<{ item: CgItem; liveReview?: string } | null>(null);
  const manual = useCgQuery<{ live?: CgUrgentLive }>(bridgePath(station.id, '/urgent/manual'), 3000, linked ? undefined : onConnection);
  const onAir = useCgQuery<CgUrgentAir>(bridgePath(station.id, '/urgent/on-air'), 2500, linked ? onConnection : undefined);
  const playback = useCgQuery<CgUrgentPlaybackState>(bridgePath(station.id, '/urgent/playback'), 4000);
  const board = useCgQuery<CgPage>(bridgePath(station.id, cgPagePath('/urgent', page, search)), edit || rowTiming ? 0 : 5000);
  const command = useCgCommand();
  const airCommand = useCgCommand();
  const editable = canEdit && board.data?.revision != null;
  const boardReady = Boolean(board.data && !board.error && (board.data.collectionTotal ?? board.data.total) > 0);
  const editFields = board.data?.fields ?? [];
  const currentLive = manual.data?.live;
  const liveItem = currentLive && board.data?.items.find(item => item.id === currentLive.itemId);
  const knownAir = !manual.error && !manual.pending && !playback.error && !playback.pending;
  const refreshAir = useCallback(() => Promise.all([manual.refresh(), playback.refresh(), onAir.refresh()]),
    [manual.refresh, playback.refresh, onAir.refresh]);
  const hideable = !linked && knownAir && !playback.data?.run && canAir ? currentLive : undefined;
  const canReplace = (review: string | undefined) => !review || (knownAir && currentLive?.review === review && !playback.data?.run);
  const rows = (board.data?.items ?? []).map((item, index) => ({
    item, index, rank: item.position ?? (!search ? (board.data?.page ?? 0) * 20 + index + 1 : undefined),
  })).filter(({ item }) => {
    if (filter === 'ENABLED') return enabledUrgent(item);
    if (filter === 'DISABLED') return !enabledUrgent(item);
    if (filter === 'LIVE') return item.state === 'on_air' || (knownAir && !!item.id && currentLive?.itemId === item.id);
    if (filter === 'SELECTED') return !!item.id && selected.includes(item.id);
    return true;
  });
  if (sort !== 'sequence') rows.sort((a, b) => (sort === 'title-asc' ? 1 : -1) * a.item.title.localeCompare(b.item.title, 'ar') || a.index - b.index);
  const availableIds = rows.flatMap(({ item }) => item.id && enabledUrgent(item) ? [item.id] : []);
  const allVisibleSelected = availableIds.length > 0 && availableIds.every(id => selected.includes(id));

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

  function openEdit(item?: CgItem, liveReview?: string) {
    if (board.data?.revision == null) return;
    command.clearError();
    setEdit({ id: item?.id, revision: board.data.revision, values: Object.fromEntries(editFields.map(field => [field.name, item?.values?.[field.name] ?? ''])), enabled: item?.enabled !== false, liveReview });
  }
  const write = (body: { action: string; revision: number; id?: string; row?: object; timing?: object }, after?: () => void) => command.run(async () => {
    if (!editable || board.error || body.revision !== board.data?.revision) return;
    try {
      await cgCommand(station.id, '/urgent', body);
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
  return <div className="min-w-0 space-y-3">
    <CgUrgentPlayback linked={linked} onAir={onAir} refresh={refreshAir} station={station} canEdit={canEdit} canAir={canAir} selected={selected} boardReady={boardReady}
      manual={manual} playback={playback} hiding={airCommand.busy} onHideLive={target => void hide(target)} liveTitle={board.error ? undefined : liveItem?.title}
      onEditLive={!linked && liveItem && currentLive && liveItem.enabled !== false && editable && !command.busy && !board.error && editFields.length > 0
        ? () => openEdit(liveItem, currentLive.review) : undefined}
      onStarted={ids => setSelected(current => current.filter(id => !ids.includes(id)))} />
    <CgError error={airCommand.error} />
    <section className={cgPanel}>
      <CgTitle title="إدارة العواجل" note={board.data && board.data.total + ' في القائمة'}>
        <button type="button" className={cgButton} onClick={() => void board.refresh()}>تحديث الجدول</button>
        {editable && <button type="button" className={cgPrimary} disabled={!editFields.length || command.busy || Boolean(board.error)} onClick={() => openEdit()}>إضافة عاجل</button>}
      </CgTitle>
      <div className="grid gap-3 border-y border-slate-200 bg-slate-50 px-3 py-3">
        <form className="flex min-w-0 gap-2" onSubmit={event => { event.preventDefault(); setSearch(term.trim()); setPage(0); }}>
          <input aria-label="بحث العواجل" type="search" className={cgInput + ' max-w-sm'} placeholder="ابحث عن عنوان أو نص عاجل"
            maxLength={120} value={term} onChange={event => setTerm(event.target.value)} />
          <button className={cgButton}>بحث</button>
        </form>
        <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,14rem)_minmax(0,14rem)_auto] sm:items-end">
          <label className="grid min-w-0 gap-1 text-xs font-semibold">حالة الصف في هذه الصفحة
            <select className={cgInput} value={filter} onChange={event => setFilter(event.target.value as StatusFilter)}>
              {statusFilters.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="grid min-w-0 gap-1 text-xs font-semibold">ترتيب عرض هذه الصفحة
            <select className={cgInput} value={sort} onChange={event => setSort(event.target.value as RowSort)}>
              <option value="sequence">ترتيب البث</option>
              <option value="title-asc">العنوان تصاعديًا</option>
              <option value="title-desc">العنوان تنازليًا</option>
            </select>
          </label>
          {(term || search || filter !== 'ALL' || sort !== 'sequence') && <button type="button" className={cgButton + ' justify-self-start'} onClick={() => {
            setTerm(''); setSearch(''); setPage(0); setFilter('ALL'); setSort('sequence');
          }}>إعادة ضبط الفلاتر</button>}
        </div>
        <p className="text-xs text-slate-700">البحث يشمل جدول الجسر كاملًا. الحالة وترتيب العرض يخصّان هذه الصفحة، والأسهم تغيّر ترتيب البث.</p>
        {board.data && <p role="status" className="text-xs font-semibold tabular-nums text-slate-800">
          {rows.length} من {board.data.items.length} في هذه الصفحة · {board.data.total} عبر كل صفحات نتائج البحث
        </p>}
      </div>
      <CgError error={board.error && (board.data ? 'تعذّر تحديث الجدول. تظهر آخر نسخة متاحة. ' : '') + board.error} />
      {!edit && <CgError error={command.error} />}
      {board.pending && <p role="status">جارٍ تحميل العواجل…</p>}
      {board.data && !rows.length && <p className="rounded-lg border border-dashed border-slate-300 p-3 text-sm text-slate-700">
        {board.data.items.length ? 'لا عواجل تطابق الحالة في هذه الصفحة.' : search ? 'لم يجد الجسر عواجل تطابق البحث.' : 'لا توجد عواجل في الجدول.'}
      </p>}
      {canEdit && (availableIds.length > 0 || selected.length > 0) && <div className={cgRow + ' border-t border-slate-200 pt-3'}>
        <p className="text-sm text-slate-600" role="status">المحدد للتشغيل: {selected.length} من {selectionLimit}</p>
        {availableIds.length > 0 && <button type="button" className={cgButton} disabled={Boolean(board.error) || (!allVisibleSelected && selected.length >= selectionLimit)}
          onClick={() => setSelected(current => allVisibleSelected ? current.filter(id => !availableIds.includes(id))
            : [...new Set([...current, ...availableIds])].slice(0, selectionLimit))}>
          {allVisibleSelected ? 'إلغاء تحديد النتائج الظاهرة' : 'تحديد النتائج الظاهرة'}
        </button>}
        {selected.length > 0 && <button type="button" className={cgButton} onClick={() => setSelected([])}>مسح التحديد</button>}
      </div>}
      {rows.map(({ item, index, rank }) => {
        const id = item.id;
        const total = board.data?.collectionTotal ?? (!search ? board.data?.total : undefined);
        const disabled = command.busy || Boolean(board.error);
        const chosen = !!id && selected.includes(id);
        const onAir = !!id && knownAir && currentLive?.itemId === id;
        const canHideRow = !!hideable && hideable.itemId === id;
        const selectable = id && availableIds.includes(id);
        return <article key={id ?? index} className={'grid min-w-0 gap-2 border-t border-slate-200 px-2 py-3 xl:grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)]' + (chosen ? ' bg-blue-50/60' : '')}>
          <div className="min-w-0">
            <div className={cgRow}>
              {id && canEdit && <label className="inline-flex min-h-11 items-center gap-2">
                <input type="checkbox" className="size-4 accent-blue-700" aria-label={'اختيار ' + item.title} checked={selected.includes(id)}
                  disabled={disabled || (!selected.includes(id) && (!selectable || selected.length >= selectionLimit))}
                  onChange={() => setSelected(current => current.includes(id) ? current.filter(value => value !== id)
                    : current.length < selectionLimit ? [...current, id] : current)} />
              </label>}
              {rank !== undefined && <span className="font-mono text-sm tabular-nums text-slate-700" title="ترتيب البث">
                <span className="sr-only">ترتيب البث </span>{rank}
              </span>}
              {!onAir && <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold">{states[item.state] ?? item.state}</span>}
              {onAir && <span className="rounded-md bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-900">المعروض المرصود</span>}
            </div>
            <h3 dir="auto" className="break-words font-bold">{item.title}</h3>
            {editFields.length > 0 && item.values && <dl className="mt-2 grid gap-x-3 gap-y-1 text-xs sm:grid-cols-2">
              {editFields.map(field => <div className="min-w-0 break-words" key={field.name}><dt className="inline font-semibold">{field.label} · </dt><dd className="inline" dir="auto">{item.values?.[field.name] || '—'}</dd></div>)}
            </dl>}
          </div>
          {id && <div role="group" aria-label={'إجراءات ' + item.title} className={cgRow + ' min-w-0 self-start'}>
            {canHideRow ? <button type="button" className={cgAir + ' inline-flex items-center gap-2'}
              title="إخفاء العرض الفردي الحالي" aria-label={'إخفاء العاجل المعروض ' + item.title}
              disabled={airCommand.busy || command.busy} onClick={() => void hide(hideable)}>
              <EyeOff size={16} aria-hidden="true" />إخفاء العاجل
            </button> : <button type="button" className={cgButton + ' inline-flex items-center gap-2'} title="معاينة العرض"
              disabled={!canEdit || disabled || !selectable} onClick={() => setManualItem({ item })}>
              <Play size={16} aria-hidden="true" />معاينة العرض
            </button>}
            {editable && <>
              <button type="button" className={cgButton + ' inline-flex items-center gap-2'} disabled={disabled || !editFields.length}
                aria-label={'تحرير ' + item.title} onClick={() => openEdit(item)}><Pencil size={16} aria-hidden="true" />تحرير</button>
              <CgReorderButtons label={item.title} canUp={rank !== undefined && rank > 1}
                canDown={rank !== undefined && total !== undefined && rank < total} disabled={disabled}
                onMove={action => {
                  if (board.data?.revision != null) void write({ action, revision: board.data.revision, id });
                }} />
              <details className="min-w-0">
                <summary className={cgButton + ' inline-flex cursor-pointer items-center'}>إجراءات الصف</summary>
                <div className={cgRow + ' mt-2'}>
                  <button type="button" className={cgButton} disabled={disabled} onClick={() => {
                    if (board.data?.revision != null) { command.clearError(); setRowTiming({ item, revision: board.data.revision }); }
                  }}><Timer size={16} className="me-1 inline" aria-hidden="true" />توقيت العاجل</button>
                  <button type="button" className={cgRemove} disabled={disabled} onClick={async () => {
                    const revision = board.data?.revision;
                    if (revision != null && await confirmDialog('إزالة العاجل «' + item.title + '»؟')) {
                      await write({ action: 'remove', revision, id }, () => setSelected(values => values.filter(value => value !== id)));
                    }
                  }}><Trash2 size={16} className="me-1 inline" aria-hidden="true" />إزالة العاجل</button>
                </div>
              </details>
            </>}
          </div>}
        </article>;
      })}
      {board.data && <CgPager page={board.data.page} count={board.data.pageCount} onPage={setPage} />}
    </section>
    <CgUrgentTiming station={station} canAir={canAir} />
    {rowTiming && <CgUrgentRowTiming title={rowTiming.item.title} initial={rowTiming.item.timing} busy={command.busy} error={command.error}
      stale={rowTiming.revision !== board.data?.revision} onClose={() => setRowTiming(null)}
      onSave={timing => void write({ action: 'timing', id: rowTiming.item.id, revision: rowTiming.revision, timing }, () => setRowTiming(null))} />}
    <Modal isOpen={Boolean(edit)} onClose={() => { if (!command.busy) setEdit(null); }} title={edit?.liveReview ? 'تعديل العاجل المعروض' : edit?.id ? 'تعديل العاجل' : 'إضافة عاجل'}>
      {edit && <form className="space-y-3" onSubmit={event => {
        event.preventDefault();
        if (!canReplace(edit.liveReview)) return;
        void write({ action: edit.id ? 'update' : 'add', revision: edit.revision, id: edit.id, row: { values: edit.values, enabled: edit.enabled } }, () => {
          setEdit(null);
          if (edit.liveReview && liveItem?.id === edit.id && liveItem) setManualItem({ item: liveItem, liveReview: edit.liveReview });
        });
      }}>
        {edit.liveReview && <p className="text-sm text-slate-700">سيُحفظ التعديل في الجدول. يتطلب استبدال الرسم المعروض مراجعة وتأكيدًا جديدين.</p>}
        <CgFields fields={editFields} values={edit.values} onChange={values => setEdit({ ...edit, values })} />
        {!edit.liveReview && <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={edit.enabled} onChange={event => setEdit({ ...edit, enabled: event.target.checked })} />تفعيل العاجل</label>}
        <CgError error={command.error} />
        {edit.revision !== board.data?.revision && <p role="status">تغيّر إصدار الجدول. انسخ التعديلات اللازمة ثم افتح العنصر مجددًا.</p>}
        {!canReplace(edit.liveReview) && <p role="status">تغيّر العرض اليدوي أو تعذّر التحقق منه. حدّث حالة العرض قبل المتابعة.</p>}
        <button className={cgPrimary} disabled={command.busy || !canReplace(edit.liveReview) || edit.revision !== board.data?.revision}>{edit.liveReview ? 'حفظ ومراجعة الاستبدال' : 'حفظ العاجل'}</button>
      </form>}
    </Modal>
    {manualItem?.item.id && <CgUrgentManual stationId={station.id} itemId={manualItem.item.id} title={manualItem.liveReview ? undefined : manualItem.item.title}
      replaceLive={Boolean(manualItem.liveReview)} replacementAvailable={canReplace(manualItem.liveReview)} canAir={canAir && knownAir && !airCommand.busy && (!linked || !onAir.error && airReadingIsFresh(onAir.data))} onClose={() => setManualItem(null)} refresh={async () => {
        await Promise.all([board.refresh(), refreshAir()]);
      }} />}
  </div>;
}

function CgUrgentManual({ stationId, itemId, title, replaceLive, replacementAvailable, canAir, onClose, refresh }: {
  stationId: string; itemId: string; title?: string; replaceLive: boolean; replacementAvailable: boolean; canAir: boolean; onClose: () => void; refresh: () => Promise<void>;
}) {
  const [duration, setDuration] = useState(0);
  const [options, setOptions] = useState<ManualStatus | null>(null);
  const [review, setReview] = useState<ManualReview | null>(null);
  const [notice, setNotice] = useState('');
  const command = useCgCommand();
  const loadOptions = () => command.run(async () => {
    const data = await cgCommand<ManualStatus>(stationId, '/urgent/manual', { action: 'options', itemId });
    setOptions(data);
    setDuration(data.durations?.[0] ?? 0);
  });
  const requestReview = (rehearsal: boolean) => command.run(async () => {
    setNotice('');
    const data = await cgCommand<ManualStatus>(stationId, '/urgent/manual', {
      action: rehearsal ? 'rehearse-preview' : 'preview', itemId, autoHideSeconds: rehearsal ? null : duration,
    });
    if (!data.preview) throw new Error('الجسر لم يعد معاينة صالحة للعرض.');
    setReview({ itemId, duration, rehearsal, plan: data.preview });
  });
  const confirm = (plan: ManualReview) => command.run(async () => {
    setReview(null);
    try {
      const result = await cgCommand<ManualStatus>(stationId, '/urgent/manual', {
        action: plan.rehearsal ? 'rehearse' : 'show', itemId: plan.itemId, autoHideSeconds: plan.rehearsal ? null : plan.duration, review: plan.plan.review,
      });
      if (result.rehearsalStarted && plan.rehearsal) setNotice('بدأت البروفة.');
      else if (result.sceneConfirmed === true) setNotice(result.autoHideFailed
        ? 'أكد الجسر العرض، وتعذّر تفعيل الإخفاء التلقائي.' : 'أكد الجسر عرض العاجل.');
      else if (result.autoHideFailed) setNotice('العرض غير مؤكّد، ولم يُجدول الإخفاء التلقائي. تحقّق من حالة الطبقة.');
      else if (result.sceneConfirmed === false) setNotice('نتيجة العرض غير مؤكدة. تحقّق من حالة الطبقة.');
    } finally {
      await refresh();
    }
  });
  return <Modal isOpen onClose={() => { if (!command.busy) onClose(); }} title={replaceLive ? 'مراجعة استبدال الرسم المعروض' : 'معاينة عرض العاجل'} subtitle={title}>
    <div className="space-y-3 text-sm">
      {notice && <p role="status">{notice}</p>}
      {replaceLive && !notice && <p>حُفظ النص في الجدول. أكّد العرض فقط عندما تكون جاهزًا لاستبدال الرسم على الهواء.</p>}
      {replaceLive && !replacementAvailable && !notice && <p role="status">تغيّر العرض اليدوي أو تعذّر التحقق منه. أغلق النافذة وأعد قراءة حالة العرض.</p>}
      {!options && <button type="button" className={cgButton} disabled={command.busy || !replacementAvailable} onClick={() => void loadOptions()}>تحميل خيارات العرض</button>}
      {options && <>
        <label className="grid gap-1">الإخفاء التلقائي<select className={cgInput} value={duration} disabled={command.busy} onChange={event => { setDuration(Number(event.target.value)); setReview(null); }}>
          <option value={0}>إخفاء يدوي</option>{options.durations?.filter(Boolean).map(value => <option key={value} value={value}>{value} ثانية</option>)}
        </select></label>
        <div className={cgRow}>
          <button type="button" className={cgPrimary} disabled={command.busy || !replacementAvailable} onClick={() => void requestReview(false)}>مراجعة العرض</button>
          {!replaceLive && options.canRehearse && <button type="button" className={cgButton} disabled={command.busy} onClick={() => void requestReview(true)}>مراجعة البروفة</button>}
        </div>
      </>}
      {review && <div className="space-y-2 border-t border-slate-200 pt-3">
        <p>الطبقة {review.plan.layer} · {review.duration ? review.duration + ' ثانية' : 'إخفاء يدوي'}</p>
        {Object.values(review.plan.values).map((value, index) => <p key={index} dir="auto">{value}</p>)}
        {review.plan.replacesGraphic && <p className="text-amber-800">سيستبدل المشهد {review.plan.graphicName || 'القائم'}.</p>}
        {review.plan.stopsRun && <p className="text-amber-800">سيوقف دورة العواجل الجارية.</p>}
        {review.plan.stopsBulletin && <p className="text-amber-800">سيوقف الموجز الجاري.</p>}
        <button type="button" className={cgAir} disabled={!canAir || command.busy || !replacementAvailable} onClick={() => void confirm(review)}>{review.rehearsal ? 'تنفيذ البروفة' : replaceLive ? 'تأكيد استبدال الرسم على الهواء' : 'تأكيد العرض على الهواء'}</button>
      </div>}
      <CgError error={command.error} />
    </div>
  </Modal>;
}

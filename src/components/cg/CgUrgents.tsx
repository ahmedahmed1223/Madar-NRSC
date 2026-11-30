import { useState } from 'react';
import { Pencil, Play, Timer, Trash2 } from 'lucide-react';
import { Modal } from '../common/Modal';
import { confirmDialog } from '../../services/dialogs';
import { bridgePath, cgCommand, cgPagePath, type CgItem, type CgPage, type CgPanelProps, useCgCommand, useCgQuery } from './cgApi';
import { CgError, CgFields, CgPager, CgReorderButtons, CgTitle, cgAir, cgButton, cgInput, cgPanel, cgPrimary, cgRemove, cgRow } from './CgControls';
import { CgUrgentPlayback, type CgUrgentLive } from './CgUrgentPlayback';
import { CgUrgentRowTiming, CgUrgentTiming } from './CgUrgentTiming';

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
const states: Record<string, string> = { on_air: 'على الهواء', disabled: 'معطّل', selected: 'محدّد', ready: 'جاهز', saved: 'محفوظ' };

export function CgUrgents({ station, canEdit, canAir, onConnection }: CgPanelProps) {
  const [page, setPage] = useState(0);
  const [term, setTerm] = useState('');
  const [search, setSearch] = useState('');
  const [edit, setEdit] = useState<Edit | null>(null);
  const [rowTiming, setRowTiming] = useState<{ item: CgItem; revision: number } | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [manualItem, setManualItem] = useState<{ item: CgItem; liveReview?: string } | null>(null);
  const manual = useCgQuery<{ live?: CgUrgentLive }>(bridgePath(station.id, '/urgent/manual'), 3000, onConnection);
  const board = useCgQuery<CgPage>(bridgePath(station.id, cgPagePath('/urgent', page, search)), edit || rowTiming ? 0 : 5000);
  const command = useCgCommand();
  const editable = canEdit && board.data?.revision != null;
  const boardReady = Boolean(board.data && !board.error && (board.data.collectionTotal ?? board.data.total) > 0);
  const availableIds = board.data?.items.flatMap(item => item.id && item.enabled !== false && item.state !== 'disabled' ? [item.id] : []) ?? [];
  const allVisibleSelected = availableIds.length > 0 && availableIds.every(id => selected.includes(id));
  const editFields = board.data?.fields ?? [];
  const currentLive = manual.data?.live;
  const liveItem = currentLive && board.data?.items.find(item => item.id === currentLive.itemId);
  const canReplace = (review: string | undefined) => !review || (!manual.error && currentLive?.review === review);

  function openEdit(item?: CgItem, liveReview?: string) {
    if (board.data?.revision == null) return;
    command.clearError();
    setEdit({ id: item?.id, revision: board.data.revision, values: item?.values ?? {}, enabled: item?.enabled !== false, liveReview });
  }
  const write = (body: object, after?: () => void) => command.run(async () => {
    try {
      await cgCommand(station.id, '/urgent', body);
      after?.();
    } finally {
      await board.refresh();
    }
  });
  return <div className="min-w-0 space-y-3">
    <CgUrgentPlayback station={station} canEdit={canEdit} canAir={canAir} selected={selected} boardReady={boardReady}
      manual={manual} liveTitle={board.error ? undefined : liveItem?.title}
      onEditLive={liveItem && currentLive && liveItem.enabled !== false && editable && !command.busy && !board.error && editFields.length > 0
        ? () => openEdit(liveItem, currentLive.review) : undefined}
      onStarted={ids => setSelected(current => current.filter(id => !ids.includes(id)))} />
    <section className={cgPanel}>
      <CgTitle title="إدارة العواجل" note={board.data && board.data.total + ' في القائمة'}>
        <button type="button" className={cgButton} onClick={() => void board.refresh()}>تحديث الجدول</button>
        {editable && <button type="button" className={cgPrimary} disabled={!editFields.length || command.busy || Boolean(board.error)} onClick={() => openEdit()}>إضافة عاجل</button>}
      </CgTitle>
      <form className={cgRow} onSubmit={event => { event.preventDefault(); setSearch(term); setPage(0); }}>
        <input aria-label="بحث العواجل" type="search" className={cgInput + ' sm:max-w-sm'} value={term} onChange={event => setTerm(event.target.value)} />
        <button className={cgButton}>بحث</button>
      </form>
      <CgError error={board.error && (board.data ? 'تعذّر تحديث الجدول. تظهر آخر نسخة متاحة. ' : '') + board.error} />
      {!edit && <CgError error={command.error} />}
      {board.pending && <p role="status">جارٍ تحميل العواجل…</p>}
      {board.data?.items.length === 0 && <p>لا توجد عواجل في الجدول.</p>}
      {canEdit && (availableIds.length > 0 || selected.length > 0) && <div className={cgRow + ' border-t border-slate-200 pt-3'}>
        <p className="text-sm text-slate-600" role="status">المحدد للتشغيل: {selected.length} من {selectionLimit}</p>
        {availableIds.length > 0 && <button type="button" className={cgButton} disabled={Boolean(board.error) || (!allVisibleSelected && selected.length >= selectionLimit)}
          onClick={() => setSelected(current => allVisibleSelected ? current.filter(id => !availableIds.includes(id))
            : [...new Set([...current, ...availableIds])].slice(0, selectionLimit))}>
          {allVisibleSelected ? 'إلغاء تحديد الصفحة' : 'تحديد عناصر الصفحة'}
        </button>}
        {selected.length > 0 && <button type="button" className={cgButton} onClick={() => setSelected([])}>مسح التحديد</button>}
      </div>}
      {board.data?.items.map((item, index) => {
        const id = item.id;
        const rank = item.position ?? board.data!.page * 20 + index + 1;
        const total = board.data!.collectionTotal ?? (!search ? board.data!.total : undefined);
        const disabled = command.busy || Boolean(board.error);
        const chosen = !!id && selected.includes(id);
        const onAir = !!id && currentLive?.itemId === id;
        const selectable = id && availableIds.includes(id);
        return <article key={id ?? index} className={'grid min-w-0 gap-2 border-t border-slate-200 px-2 py-3 xl:grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)]' + (chosen ? ' bg-blue-50/60' : '')}>
          <div className="min-w-0">
            <div className={cgRow}>
              {id && canEdit && <label className="inline-flex min-h-11 items-center gap-2">
                <input type="checkbox" className="size-4 accent-blue-700" aria-label={'اختيار ' + item.title} checked={selected.includes(id)}
                  disabled={disabled || (!selected.includes(id) && (!selectable || selected.length >= selectionLimit))}
                  onChange={() => setSelected(current => current.includes(id) ? current.filter(value => value !== id)
                    : current.length < selectionLimit ? [...current, id] : current)} />
                <span className="tabular-nums">{rank}</span>
              </label>}
              <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold">{states[item.state] ?? item.state}</span>
              {onAir && <span className="rounded-md bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-900">المعروض المرصود</span>}
            </div>
            <h3 dir="auto" className="break-words font-bold">{item.title}</h3>
            {editFields.length > 0 && item.values && <dl className="mt-2 grid gap-x-3 gap-y-1 text-xs sm:grid-cols-2">
              {editFields.map(field => <div className="min-w-0 break-words" key={field.name}><dt className="inline font-semibold">{field.label} · </dt><dd className="inline" dir="auto">{item.values?.[field.name] || '—'}</dd></div>)}
            </dl>}
          </div>
          {id && <div role="group" aria-label={'إجراءات ' + item.title} className={cgRow + ' min-w-0 self-start'}>
            <button type="button" className={cgButton + ' inline-flex items-center gap-2'} title="معاينة العرض"
              disabled={!canEdit || disabled || !selectable} onClick={() => setManualItem({ item })}>
              <Play size={16} aria-hidden="true" /> معاينة العرض
            </button>
            {editable && <>
              <details className="min-w-0">
                <summary className={cgButton + ' inline-flex cursor-pointer items-center'}>إجراءات الصف</summary>
                <div className={cgRow + ' mt-2'}>
              <button type="button" className={cgButton + ' inline-flex items-center gap-2'} disabled={disabled}
                onClick={() => openEdit(item)}><Pencil size={16} aria-hidden="true" /> تعديل</button>
              <CgReorderButtons label={'العاجل ' + rank} canUp={rank > 1} canDown={total === undefined || rank < total} disabled={disabled}
                onMove={action => void write({ action, revision: board.data!.revision, id })} />
              <button type="button" className={cgButton} disabled={disabled} onClick={() => {
                if (board.data?.revision != null) { command.clearError(); setRowTiming({ item, revision: board.data.revision }); }
              }}><Timer size={16} className="me-1 inline" aria-hidden="true" />توقيت العاجل</button>
              <button type="button" className={cgRemove} disabled={disabled} onClick={async () => {
                if (await confirmDialog('إزالة العاجل «' + item.title + '»؟')) await write({ action: 'remove', revision: board.data!.revision, id },
                  () => setSelected(values => values.filter(value => value !== id)));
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
      replaceLive={Boolean(manualItem.liveReview)} replacementAvailable={canReplace(manualItem.liveReview)} canAir={canAir} onClose={() => setManualItem(null)} refresh={async () => {
        await Promise.all([board.refresh(), manual.refresh()]);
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
      if (result.autoHideFailed) setNotice('أكد الجسر العرض، وتعذّر تفعيل الإخفاء التلقائي.');
      else if (result.sceneConfirmed === false) setNotice('نتيجة العرض غير مؤكدة. تحقّق من حالة الطبقة.');
      else if (result.sceneConfirmed === true || result.rehearsalStarted) setNotice(plan.rehearsal ? 'بدأت البروفة.' : 'أكد الجسر عرض العاجل.');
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

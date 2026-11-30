import { useState } from 'react';
import { apiFetch } from '../../services/http';
import { Modal } from '../common/Modal';
import { confirmDialog } from '../../services/dialogs';
import { bridgePath, cgCommand, cgPagePath, type CgItem, type CgPage, type CgPanelProps, useCgCommand, useCgQuery } from './cgApi';
import { CgError, CgFields, CgPager, CgReview, CgTitle, cgAir, cgButton, cgInput, cgPanel, cgPrimary, cgRow } from './CgControls';
import { CgUrgentExitTimer, CgUrgentRowTiming, CgUrgentTiming } from './CgUrgentTiming';

type Edit = { id?: string; revision: number; values: Record<string, string>; enabled: boolean };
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
interface Playback {
  run?: { id: string; state: string; step: number; stepCount: number; current?: string; next?: string };
  preview?: { review: string; totalSeconds: number; itemCount: number; stepCount: number; layer: number; replacesGraphic?: boolean; graphicName?: string; headlines?: string[]; notes?: string[] };
}
type ManualReview = { itemId: string; duration: number; rehearsal: boolean; plan: ManualPreview };
const states: Record<string, string> = { on_air: 'على الهواء', disabled: 'معطّل', selected: 'محدّد', ready: 'جاهز', saved: 'محفوظ' };

export function CgUrgents({ station, canEdit, canAir }: CgPanelProps) {
  const [page, setPage] = useState(0);
  const [term, setTerm] = useState('');
  const [search, setSearch] = useState('');
  const [edit, setEdit] = useState<Edit | null>(null);
  const [rowTiming, setRowTiming] = useState<{ item: CgItem; revision: number } | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [manualItem, setManualItem] = useState<CgItem | null>(null);
  const board = useCgQuery<CgPage>(bridgePath(station.id, cgPagePath('/urgent', page, search)), edit || rowTiming ? 0 : 5000);
  const command = useCgCommand();
  const editable = canEdit && board.data?.revision != null;
  const editFields = board.data?.fields ?? [];

  function openEdit(item?: CgItem) {
    if (board.data?.revision == null) return;
    command.clearError();
    setEdit({ id: item?.id, revision: board.data.revision, values: item?.values ?? {}, enabled: item?.enabled !== false });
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
    <CgUrgentPlayback station={station} canEdit={canEdit} canAir={canAir} selected={selected} />
    <section className={cgPanel}>
      <CgTitle title="إدارة العواجل" note={board.data && board.data.total + ' في القائمة'}>
        <button type="button" className={cgButton} onClick={() => void board.refresh()}>تحديث الجدول</button>
        {editable && <button type="button" className={cgPrimary} disabled={!editFields.length} onClick={() => openEdit()}>إضافة عاجل</button>}
      </CgTitle>
      <form className={cgRow} onSubmit={event => { event.preventDefault(); setSearch(term); setPage(0); }}>
        <input aria-label="بحث العواجل" type="search" className={cgInput + ' sm:max-w-sm'} value={term} onChange={event => setTerm(event.target.value)} />
        <button className={cgButton}>بحث</button>
      </form>
      <CgError error={board.error && (board.data ? 'تعذّر تحديث الجدول. تظهر آخر نسخة متاحة. ' : '') + board.error} />
      {!edit && <CgError error={command.error} />}
      {board.pending && <p role="status">جارٍ تحميل العواجل…</p>}
      {board.data?.items.length === 0 && <p>لا توجد عواجل في الجدول.</p>}
      {board.data?.items.map((item, index) => {
        const id = item.id;
        return <article key={id ?? index} className="grid min-w-0 gap-2 border-t border-slate-200 py-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <div className="min-w-0">
            <div className={cgRow}>
              {id && <label className="inline-flex min-h-11 items-center gap-2"><input type="checkbox" aria-label={'اختيار ' + item.title} checked={selected.includes(id)}
                onChange={() => setSelected(selected.includes(id) ? selected.filter(value => value !== id) : [...selected, id])} />{item.position ?? board.data!.page * 20 + index + 1}</label>}
              <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold">{states[item.state] ?? item.state}</span>
            </div>
            <h3 dir="auto" className="break-words font-bold">{item.title}</h3>
            {editFields.length > 0 && item.values && <dl className="mt-2 grid gap-x-3 gap-y-1 text-xs sm:grid-cols-2">
              {editFields.map(field => <div className="min-w-0 break-words" key={field.name}><dt className="inline font-semibold">{field.label} · </dt><dd className="inline" dir="auto">{item.values?.[field.name] || '—'}</dd></div>)}
            </dl>}
          </div>
          {id && <div className={cgRow + ' self-start'}>
            <button type="button" className={cgButton} disabled={!canEdit || Boolean(board.error) || item.enabled === false} onClick={() => setManualItem(item)}>معاينة العرض</button>
            {editable && <>
              <button type="button" className={cgButton} disabled={command.busy} onClick={() => openEdit(item)}>تعديل</button>
              <label className="text-sm">
                <span className="sr-only">إجراءات {item.title}</span>
                <select className={cgInput} value="" disabled={command.busy || Boolean(board.error)} onChange={async event => {
                  const action = event.target.value;
                  if (action === 'timing' && board.data?.revision != null) { command.clearError(); setRowTiming({ item, revision: board.data.revision }); return; }
                  if (!action || (action === 'remove' && !await confirmDialog('إزالة العاجل «' + item.title + '»؟'))) return;
                  await write({ action, revision: board.data?.revision, id }, () => {
                    if (action === 'remove') setSelected(values => values.filter(value => value !== id));
                  });
                }}>
                  <option value="">إجراءات</option><option value="timing">توقيت العاجل</option><option value="up">نقل للأعلى</option><option value="down">نقل للأسفل</option><option value="remove">إزالة العاجل</option>
                </select>
              </label>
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
    <Modal isOpen={Boolean(edit)} onClose={() => { if (!command.busy) setEdit(null); }} title={edit?.id ? 'تعديل العاجل' : 'إضافة عاجل'}>
      {edit && <form className="space-y-3" onSubmit={event => {
        event.preventDefault();
        void write({ action: edit.id ? 'update' : 'add', revision: edit.revision, id: edit.id, row: { values: edit.values, enabled: edit.enabled } }, () => setEdit(null));
      }}>
        <CgFields fields={editFields} values={edit.values} onChange={values => setEdit({ ...edit, values })} />
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={edit.enabled} onChange={event => setEdit({ ...edit, enabled: event.target.checked })} />تفعيل العاجل</label>
        <CgError error={command.error} />
        {edit.revision !== board.data?.revision && <p role="status">تغيّر إصدار الجدول. انسخ التعديلات اللازمة ثم افتح العنصر مجددًا.</p>}
        <button className={cgPrimary} disabled={command.busy || edit.revision !== board.data?.revision}>حفظ العاجل</button>
      </form>}
    </Modal>
    {manualItem?.id && <CgUrgentManual stationId={station.id} itemId={manualItem.id} title={manualItem.title} canAir={canAir} onClose={() => setManualItem(null)} refresh={board.refresh} />}
  </div>;
}

function CgUrgentPlayback({ station, canAir, canEdit, selected }: CgPanelProps & { selected: string[] }) {
  const playback = useCgQuery<Playback>(bridgePath(station.id, '/urgent/playback'), 4000);
  const manual = useCgQuery<ManualStatus>(bridgePath(station.id, '/urgent/manual'), 4000);
  const command = useCgCommand();
  const [timerOpen, setTimerOpen] = useState(false);
  const [review, setReview] = useState<{ plan: NonNullable<Playback['preview']>; ids: string[] } | null>(null);
  const run = playback.data?.run;
  const live = manual.data?.live;
  const refresh = () => Promise.all([playback.refresh(), manual.refresh()]);
  const send = (path: string, body: object) => command.run(async () => {
    setReview(null);
    try {
      await cgCommand(station.id, path, body);
    } finally {
      await refresh();
    }
  });
  const preview = (ids: string[]) => command.run(async () => {
    const data = await cgCommand<Playback>(station.id, '/urgent/playback', { action: ids.length ? 'preview-selected' : 'preview', selectedIds: ids });
    if (data.preview) setReview({ plan: data.preview, ids });
  });
  return <section className={cgPanel}>
    <CgTitle title="تشغيل العواجل" note={playback.pending || manual.pending ? 'جارٍ تحميل حالة العرض…' : run ? [run.state === 'stop_unconfirmed' ? 'الإيقاف غير مؤكد' : run.state === 'paused' ? 'متوقف مؤقتًا' : 'قيد العرض', run.current, run.next && 'التالي ' + run.next].filter(Boolean).join(' · ') : live ? 'عاجل معروض على الطبقة ' + live.layer : playback.error || manual.error ? 'تعذّر التحقق من حالة العرض' : 'لا يوجد تشغيل حالي'} />
    <CgError error={playback.error || manual.error} />
    {!review && <CgError error={command.error} />}
    <div className={cgRow}>
      <button type="button" className={cgButton} disabled={!canEdit || command.busy} onClick={() => void preview([])}>معاينة المجموعة</button>
      {selected.length > 0 && <button type="button" className={cgButton} disabled={!canEdit || command.busy} onClick={() => void preview([...selected])}>معاينة المحدد ({selected.length})</button>}
      {run && <>
        {run.state !== 'stop_unconfirmed' && <>
          <button type="button" className={cgButton} disabled={!canAir || command.busy || Boolean(playback.error)} onClick={() => void send('/urgent/playback', { action: run.state === 'paused' ? 'resume' : 'pause', runId: run.id })}>{run.state === 'paused' ? 'استئناف' : 'إيقاف مؤقت'}</button>
          <button type="button" className={cgButton} disabled={!canAir || command.busy || Boolean(playback.error) || run.step + 1 >= run.stepCount} onClick={() => void send('/urgent/playback', { action: 'skip', runId: run.id, step: run.step })}>تخطّي</button>
        </>}
        <button type="button" className={cgAir} disabled={!canAir || command.busy || Boolean(playback.error)} onClick={async () => {
          if (await confirmDialog('إيقاف دورة العواجل الجارية؟')) void send('/urgent/playback', { action: 'stop', runId: run.id });
        }}>{run.state === 'stop_unconfirmed' ? 'إعادة محاولة الإيقاف' : 'إيقاف الدورة'}</button>
      </>}
      {live && <button type="button" className={cgAir} disabled={!canAir || command.busy || Boolean(manual.error)} onClick={async () => {
        if (await confirmDialog('إخفاء العاجل المعروض؟')) void send('/urgent/manual', { action: 'hide', review: live.review });
      }}>إخفاء العاجل</button>}
    </div>
    {canEdit && live && !manual.error && <button type="button" className={cgButton} onClick={() => setTimerOpen(true)}>مؤقت خروج العاجل</button>}
    {timerOpen && live && <CgUrgentExitTimer key={live.itemId} stationId={station.id} layer={live.layer} canAir={canAir} onClose={() => setTimerOpen(false)} refresh={manual.refresh} />}
    <CgReview title="مراجعة تشغيل العواجل" open={Boolean(review)} onClose={() => setReview(null)} busy={command.busy} disabled={!canAir || Boolean(playback.error)} confirm="بدء العرض" error={command.error} onConfirm={() => {
      if (!review || !canAir) return;
      void send('/urgent/playback', { action: review.ids.length ? 'start-selected' : 'start', selectedIds: review.ids, review: review.plan.review });
    }}>
      {review && <>
        <p>{review.plan.itemCount} عاجل · {review.plan.stepCount} خطوة · {review.plan.totalSeconds} ثانية · الطبقة {review.plan.layer}</p>
        {review.plan.replacesGraphic && <p className="text-amber-800">سيستبدل المشهد القائم {review.plan.graphicName}.</p>}
        <ol className="list-inside list-decimal">{review.plan.headlines?.map((headline, index) => <li key={index} dir="auto">{headline}</li>)}</ol>
        {review.plan.notes?.map((note, index) => <p key={index}>{note}</p>)}
        {!canAir && <p>العرض المباشر غير متاح لصلاحياتك أو لهذه المحطة.</p>}
      </>}
    </CgReview>
  </section>;
}

function CgUrgentManual({ stationId, itemId, title, canAir, onClose, refresh }: {
  stationId: string; itemId: string; title: string; canAir: boolean; onClose: () => void; refresh: () => Promise<boolean>;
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
    if (data.preview) setReview({ itemId, duration, rehearsal, plan: data.preview });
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
      await Promise.allSettled([refresh(), apiFetch(bridgePath(stationId, '/urgent/manual'), { cache: 'no-store' })]);
    }
  });
  return <Modal isOpen onClose={() => { if (!command.busy) onClose(); }} title="معاينة عرض العاجل" subtitle={title}>
    <div className="space-y-3 text-sm">
      {notice && <p role="status">{notice}</p>}
      {!options && <button type="button" className={cgButton} disabled={command.busy} onClick={() => void loadOptions()}>تحميل خيارات العرض</button>}
      {options && <>
        <label className="grid gap-1">الإخفاء التلقائي<select className={cgInput} value={duration} disabled={command.busy} onChange={event => { setDuration(Number(event.target.value)); setReview(null); }}>
          <option value={0}>إخفاء يدوي</option>{options.durations?.filter(Boolean).map(value => <option key={value} value={value}>{value} ثانية</option>)}
        </select></label>
        <div className={cgRow}>
          <button type="button" className={cgPrimary} disabled={command.busy} onClick={() => void requestReview(false)}>مراجعة العرض</button>
          {options.canRehearse && <button type="button" className={cgButton} disabled={command.busy} onClick={() => void requestReview(true)}>مراجعة البروفة</button>}
        </div>
      </>}
      {review && <div className="space-y-2 border-t border-slate-200 pt-3">
        <p>الطبقة {review.plan.layer} · {review.duration ? review.duration + ' ثانية' : 'إخفاء يدوي'}</p>
        {Object.values(review.plan.values).map((value, index) => <p key={index} dir="auto">{value}</p>)}
        {review.plan.replacesGraphic && <p className="text-amber-800">سيستبدل المشهد {review.plan.graphicName || 'القائم'}.</p>}
        {review.plan.stopsRun && <p className="text-amber-800">سيوقف دورة العواجل الجارية.</p>}
        {review.plan.stopsBulletin && <p className="text-amber-800">سيوقف الموجز الجاري.</p>}
        <button type="button" className={cgAir} disabled={!canAir || command.busy} onClick={() => void confirm(review)}>{review.rehearsal ? 'تنفيذ البروفة' : 'تأكيد العرض على الهواء'}</button>
      </div>}
      <CgError error={command.error} />
    </div>
  </Modal>;
}

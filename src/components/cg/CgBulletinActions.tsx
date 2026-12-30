import { useContext, useState } from 'react';
import { CalendarDays, ClipboardPaste, Image, Square, Timer } from 'lucide-react';
import { CgBulletinPhotoPreview } from './CgBulletinPhotoPreview';
import { Modal } from '../common/Modal';
import { confirmDialog } from '../../services/dialogs';
import { bridgePath, cgCommand, type CgField, useCgCommand, useCgQuery } from './cgApi';
import { CgDestination, CgDestinationContext, CgError, CgIconButton, CgPager, CgReview, cgAir, cgButton, cgInput, cgPrimary, cgRow } from './CgControls';
import type { Bulletin, BulletinRow } from './CgBulletins';

interface Playback {
  canStart: boolean; busy: boolean; run?: { id: string; state: string; row?: number; rowCount?: number; current?: string; next?: string }; review?: string;
  layer?: number; replacing?: boolean; pausesTicker?: boolean; canQueueAfterUrgent?: boolean;
}
interface Preview {
  revision: number; stamp: string; rows: (BulletinRow & { number: number; imageFields?: string[] })[];
  page: number; pageCount: number; plannedCount: number; fields: CgField[];
}
interface ActionReview {
  review: string; name: string; rowCount: number; pendingCount?: number; urgentLayer?: number;
}
type Operation = 'delete' | 'queue';
const bulletinStates: Record<string, string> = {
  playing: 'قيد العرض', scene_unconfirmed: 'العرض غير مؤكّد', fields_blocked: 'تحديث الحقول متوقف', stop_unconfirmed: 'الإيقاف غير مؤكّد',
};
const options = { delete: 'حذف الموجز', queue: 'جدولة بعد العاجل' };
const paths = { delete: '/bulletins/management', queue: '/bulletins/after-urgent' };

export function CgBulletinActions({ stationId, bulletin, canAir, canEdit, refresh, onDeleted }: {
  stationId: string; bulletin: Bulletin; canAir: boolean; canEdit: boolean; refresh: () => Promise<boolean>; onDeleted: () => void;
}) {
  const current = useCgQuery<Playback>(bridgePath(stationId, '/bulletins/' + encodeURIComponent(bulletin.id) + '/playback'), 5000);
  const [previewOpen, setPreviewOpen] = useState(false);
  const destination = useContext(CgDestinationContext);
  const [schedule, setSchedule] = useState(false);
  const [paste, setPaste] = useState(false);
  const [timing, setTiming] = useState(false);
  const [review, setReview] = useState<{ operation: Operation; plan: ActionReview } | null>(null);
  const command = useCgCommand();
  const readBack = () => Promise.all([current.refresh(), refresh()]);
  const stop = () => command.run(async () => {
    if (!current.data?.run || !await confirmDialog('إيقاف تشغيل الموجز الحالي في محطة ' + destination + '؟')) return;
    try { await cgCommand(stationId, '/bulletins/playback', { action: 'stop', id: bulletin.id, runId: current.data.run.id }); }
    finally { await readBack(); }
  });
  const reviewAction = (operation: Operation) => command.run(async () => {
    const { id, revision } = bulletin;
    const plan = await cgCommand<ActionReview>(stationId, paths[operation] + '/review', { id, revision, ...(operation === 'queue' ? {} : { operation }) });
    if (plan.review) setReview({ operation, plan });
  });
  const run = current.error ? undefined : current.data?.run;
  return <div className="space-y-2">
    <section aria-label="حالة عرض الموجز المحدد" role="status" className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
      <h3 className="font-bold">حالة عرض الموجز المحدد</h3>
      <p>{current.pending ? 'جارٍ تحميل الحالة…' : current.error ? 'تعذّر التحقق من العرض'
        : run ? bulletinStates[run.state] || 'حالة العرض غير معروفة' : 'لا يوجد عرض جارٍ لهذا الموجز'}</p>
      {run && <dl className="grid gap-2 sm:grid-cols-2">
        <div className="min-w-0">
          <dt className="font-semibold">{run.row && run.rowCount ? 'الصف ' + run.row + ' من ' + run.rowCount : 'الصف الحالي'}</dt>
          <dd dir="auto" className="break-words">{run.current || 'لم يبلغ الجسر عن نص الصف الحالي.'}</dd>
        </div>
        <div className="min-w-0">
          <dt className="font-semibold">الصف التالي</dt>
          <dd dir="auto" className="break-words">{run.next || 'لا يوجد صف تالٍ معلن.'}</dd>
        </div>
      </dl>}
    </section>
    <div className={cgRow}>
      {canAir && <CgDestination />}
      <CgIconButton icon={Image} label="معاينة الموجز" onClick={() => setPreviewOpen(true)} />
      <CgIconButton icon={CalendarDays} label="المواعيد" onClick={() => setSchedule(true)} />
      {canEdit && !bulletin.onAir && <>
        <CgIconButton icon={ClipboardPaste} label="لصق صفوف" onClick={() => setPaste(true)} />
        {bulletin.timing && <CgIconButton icon={Timer} label="توقيت الموجز" onClick={() => setTiming(true)} />}
      </>}
      {canAir && current.data?.run && <CgIconButton icon={Square} label="إيقاف الموجز" tone="danger"
        disabled={command.busy || Boolean(current.error)} onClick={() => void stop()} />}
      {canAir && current.data?.canQueueAfterUrgent && <button type="button" className={cgButton} disabled={command.busy || Boolean(current.error)} onClick={() => void reviewAction('queue')}>جدولة بعد العاجل</button>}
      {canEdit && canAir && !bulletin.onAir && <button type="button" className={cgButton + ' text-rose-800'} disabled={command.busy} onClick={() => void reviewAction('delete')}>{options.delete}</button>}
    </div>
    <CgError error={current.error || (!review ? command.error : '')} />
    {previewOpen && <CgBulletinPreview stationId={stationId} bulletin={bulletin} canStart={canAir && Boolean(current.data?.canStart) && !current.error} refresh={readBack} onClose={() => setPreviewOpen(false)} />}
    {schedule && <CgBulletinSchedule stationId={stationId} bulletin={bulletin} canAir={canAir} onClose={() => setSchedule(false)} />}
    {paste && <CgBulletinPaste stationId={stationId} bulletin={bulletin} onClose={() => setPaste(false)} refresh={refresh} />}
    {timing && <CgBulletinTiming stationId={stationId} bulletin={bulletin} onClose={() => setTiming(false)} refresh={refresh} />}
    <CgReview title={review ? options[review.operation] : ''} open={Boolean(review)} onClose={() => setReview(null)} busy={command.busy} confirm="تأكيد الإجراء" error={command.error} onConfirm={() => {
      if (!review) return;
      void command.run(async () => {
        const { operation, plan } = review;
        setReview(null);
        try {
          await cgCommand(stationId, paths[operation] + '/confirm', { review: plan.review });
          if (operation === 'delete') onDeleted();
        } finally { await readBack(); }
      });
    }}>
      {review && <><CgDestination /><p>{review.plan.name} · {review.plan.rowCount} صف</p>
        {review.plan.pendingCount ? <p>المواعيد المرتبطة: {review.plan.pendingCount}</p> : null}
        {review.operation === 'queue' && <p>يُعرض الموجز بعد إخفاء العاجل عن الطبقة {review.plan.urgentLayer}.</p>}
      </>}
    </CgReview>
  </div>;
}

function CgBulletinPreview({ stationId, bulletin, canStart, refresh, onClose }: {
  stationId: string; bulletin: Bulletin; canStart: boolean; refresh: () => Promise<unknown>; onClose: () => void;
}) {
  const [page, setPage] = useState(0);
  const [stamp, setStamp] = useState<string>();
  const [photo, setPhoto] = useState<{ rowId: string; field: string }>();
  const parameters = new URLSearchParams({ id: bulletin.id, revision: String(bulletin.revision), page: String(page) });
  if (stamp) parameters.set('stamp', stamp);
  const preview = useCgQuery<Preview>(bridgePath(stationId, '/bulletins/preview?' + parameters));
  const [review, setReview] = useState<{ data: Playback; stamp: string; revision: number } | null>(null);
  const command = useCgCommand();
  const confirm = () => command.run(async () => {
    if (!review?.data.review) return;
    setReview(null);
    try {
      await cgCommand(stationId, '/bulletins/playback', { action: 'start', id: bulletin.id, revision: review.revision, stamp: review.stamp, review: review.data.review });
      onClose();
    } finally { await refresh(); }
  });
  return <Modal isOpen onClose={() => { if (!command.busy) onClose(); }} title="معاينة الموجز" subtitle={bulletin.name} maxWidth="4xl">
    <div className="space-y-3">
      <CgError error={preview.error || command.error} />
      {preview.pending && <p role="status">جارٍ تحميل معاينة الموجز…</p>}
      {preview.data && <>
        <p className="text-sm">{preview.data.plannedCount} صف ضمن العرض · النسخة {preview.data.revision}</p>
        {preview.data.rows.map(row => <article key={row.id} className="grid gap-1 border-t border-slate-200 py-2">
          <strong className="text-sm">الصف {row.number}{row.skipped && ' · مستبعد من العرض'}</strong>
          {preview.data?.fields.filter(field => field.kind !== 'media').map(field => <p key={field.name} dir="auto" className="break-words">{row.values[field.name]}</p>)}
          {row.imageFields?.map(field => {
            const selected = photo?.rowId === row.id && photo.field === field;
            const label = preview.data?.fields.find(item => item.name === field)?.label ?? 'الصورة';
            return <div className="space-y-2" key={field}>
              <button type="button" className={cgButton + ' inline-flex items-center gap-2'} aria-expanded={selected}
                onClick={() => setPhoto(selected ? undefined : { rowId: row.id, field })}>
                <Image size={16} aria-hidden="true" />{selected ? 'إخفاء ' : 'معاينة '}{label}
              </button>
              {selected && preview.data && <CgBulletinPhotoPreview key={preview.data.stamp} stationId={stationId} label={label + ' للصف ' + row.number}
                photo={{ id: bulletin.id, revision: preview.data.revision, stamp: preview.data.stamp, rowId: row.id, field }} />}
            </div>;
          })}
        </article>)}
        <CgPager page={preview.data.page} count={preview.data.pageCount} onPage={next => { setPhoto(undefined); setStamp(preview.data?.stamp); setPage(next); }} />
        {canStart && !review && <button type="button" className={cgButton} disabled={command.busy || Boolean(preview.error)} onClick={() => void command.run(async () => {
          const { revision, stamp: snapshot } = preview.data!;
          const data = await cgCommand<Playback>(stationId, '/bulletins/playback', { action: 'review', id: bulletin.id, revision, stamp: snapshot });
          if (data.review) setReview({ data, stamp: snapshot, revision });
        })}>مراجعة بدء العرض</button>}
        {review && <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
          <p>الطبقة {review.data.layer}{review.data.replacing && ' · سيستبدل المشهد الحالي'}{review.data.pausesTicker && ' · سيوقف شريط الأخبار مؤقتًا'}</p>
          <CgDestination />
          <button type="button" className={cgAir} disabled={!canStart || command.busy || Boolean(preview.error)} onClick={() => void confirm()}>تأكيد بدء العرض</button>
        </div>}
      </>}
    </div>
  </Modal>;
}

interface ScheduleResult { canSchedule: boolean; page: number; pageCount: number; items: { id: string; scheduledAtMs: number; status: string; canCancel: boolean; reason?: string }[] }
const scheduleLabels: Record<string, string> = { pending: 'مجدول', completed: 'تم العرض', cancelled: 'أُلغي', failed: 'تعذّر العرض', running: 'قيد العرض' };

function CgBulletinSchedule({ stationId, bulletin, canAir, onClose }: { stationId: string; bulletin: Bulletin; canAir: boolean; onClose: () => void }) {
  const [page, setPage] = useState(0);
  const schedule = useCgQuery<ScheduleResult>(bridgePath(stationId, '/bulletins/' + encodeURIComponent(bulletin.id) + '/schedule?page=' + page));
  const command = useCgCommand();
  const change = (body: object) => command.run(async () => {
    try { await cgCommand(stationId, '/bulletins/schedule', { id: bulletin.id, revision: bulletin.revision, page, ...body }); }
    finally { await schedule.refresh(); }
  });
  const destination = useContext(CgDestinationContext);
  return <Modal isOpen onClose={() => { if (!command.busy) onClose(); }} title="المواعيد" subtitle={bulletin.name}>
    <CgDestination />
    <div className="space-y-3">
      <CgError error={command.error || schedule.error} />
      {schedule.pending && <p role="status">جارٍ تحميل المواعيد…</p>}
      {schedule.data?.items.length === 0 && <p>لا توجد مواعيد لهذا الموجز.</p>}
      {schedule.data?.items.map(item => <div key={item.id} className={cgRow + ' justify-between border-b border-slate-200 pb-2'}>
        <span>{new Date(item.scheduledAtMs).toLocaleString('ar')} · {scheduleLabels[item.status] ?? item.status}</span>
        {item.reason && <p className="text-sm">{item.reason}</p>}
        {canAir && item.canCancel && <button type="button" className={cgButton} disabled={command.busy || Boolean(schedule.error)} onClick={async () => {
          if (await confirmDialog('إلغاء موعد هذا الموجز في محطة ' + destination + '؟')) void change({ action: 'cancel', scheduleId: item.id });
        }}>إلغاء الموعد</button>}
      </div>)}
      {schedule.data && <CgPager page={schedule.data.page} count={schedule.data.pageCount} onPage={setPage} />}
      {canAir && schedule.data?.canSchedule && <form className="space-y-2 border-t border-slate-200 pt-3" onSubmit={event => {
        event.preventDefault();
        const value = new FormData(event.currentTarget).get('when');
        const scheduledAtMs = new Date(String(value)).getTime();
        if (scheduledAtMs > Date.now()) void change({ action: 'add', scheduledAtMs });
      }}>
        <label className="grid gap-1">موعد العرض بتوقيت هذا الجهاز<input className={cgInput} type="datetime-local" name="when" required /></label>
        <button className={cgPrimary} disabled={command.busy || Boolean(schedule.error)}>حفظ الموعد</button>
      </form>}
    </div>
  </Modal>;
}

function CgBulletinTiming({ stationId, bulletin, onClose, refresh }: { stationId: string; bulletin: Bulletin; onClose: () => void; refresh: () => Promise<boolean> }) {
  const command = useCgCommand();
  const timing = bulletin.timing!;
  return <Modal isOpen onClose={() => { if (!command.busy) onClose(); }} title="توقيت الموجز">
    <form className="space-y-3" onSubmit={event => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      void command.run(async () => {
        try {
          await cgCommand(stationId, '/bulletins/editor', { action: 'timing', id: bulletin.id, revision: bulletin.revision, timing: {
            delayFrames: Number(values.get('delayFrames')), introExtraFrames: Number(values.get('introExtraFrames')),
            lastRowFrames: Number(values.get('lastRowFrames')), syncToLoop: values.has('syncToLoop'),
          } });
          onClose();
        } finally { await refresh(); }
      });
    }}>
      {([['delayFrames', 'تأخير العرض'], ['introExtraFrames', 'الوقت الإضافي للمقدمة'], ['lastRowFrames', 'مدة الصف الأخير']] as const).map(([key, label]) =>
        <label key={key} className="grid gap-1">{label} بالإطارات<input className={cgInput} type="number" required min={0} name={key} defaultValue={timing[key]} /></label>)}
      <label className="flex min-h-11 items-center gap-2"><input type="checkbox" name="syncToLoop" defaultChecked={timing.syncToLoop} />مطابقة زمن المشهد</label>
      <CgError error={command.error} />
      <button className={cgPrimary} disabled={command.busy}>حفظ التوقيت</button>
    </form>
  </Modal>;
}

function CgBulletinPaste({ stationId, bulletin, onClose, refresh }: { stationId: string; bulletin: Bulletin; onClose: () => void; refresh: () => Promise<boolean> }) {
  const [text, setText] = useState('');
  const [format, setFormat] = useState('table');
  const [preview, setPreview] = useState<{ review: string; rows: Record<string, string>[]; skippedLines: number[] }>();
  const command = useCgCommand();
  const apply = () => command.run(async () => {
    const model = { id: bulletin.id, revision: bulletin.revision, text, format };
    if (!preview) {
      const result = await cgCommand<{ preview?: typeof preview }>(stationId, '/bulletins/paste', { ...model, action: 'preview' });
      if (result.preview) setPreview(result.preview);
      return;
    }
    try {
      await cgCommand(stationId, '/bulletins/paste', { ...model, action: 'commit', review: preview.review });
      onClose();
    } finally { await refresh(); }
  });
  return <Modal isOpen onClose={() => { if (!command.busy) onClose(); }} title="لصق صفوف الموجز">
    <form className="space-y-3" onSubmit={event => { event.preventDefault(); void apply(); }}>
      <label className="grid gap-1">تنسيق البيانات<select className={cgInput} value={format} onChange={event => { setFormat(event.target.value); setPreview(undefined); }}>
        <option value="table">جدول من Excel</option>{bulletin.headlinePaste && <option value="headlines">عناوين ونصوص</option>}
      </select></label>
      <label className="grid gap-1">الصفوف<textarea className={cgInput} rows={5} value={text} required onChange={event => { setText(event.target.value); setPreview(undefined); }} /></label>
      {preview && <div className="space-y-2 border-t border-slate-200 pt-2">
        <p>{preview.rows.length} صف للّصق · {preview.skippedLines.length} سطر مستبعد</p>
        <ol className="list-inside list-decimal">{preview.rows.map((row, index) => <li key={index}>{Object.values(row).join(' · ')}</li>)}</ol>
      </div>}
      <CgError error={command.error} />
      <button className={cgPrimary} disabled={command.busy || Boolean(preview && !preview.rows.length)}>{preview ? 'تأكيد اللصق' : 'معاينة اللصق'}</button>
    </form>
  </Modal>;
}

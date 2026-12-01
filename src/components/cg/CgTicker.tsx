import { useState } from 'react';
import { ListChecks, Pencil, Timer, Trash2 } from 'lucide-react';
import { Modal } from '../common/Modal';
import { confirmDialog } from '../../services/dialogs';
import { bridgePath, cgCommand, cgPagePath, type CgPage, type CgPanelProps, useCgCommand, useCgQuery } from './cgApi';
import { CgError, CgPager, CgReorderButtons, CgTitle, cgAir, cgButton, cgInput, cgPanel, cgPrimary, cgRemove, cgRow } from './CgControls';
import { CgTickerTools } from './CgTickerTools';

export interface Draft {
  items: string[]; revision: string; canManage: boolean; canRemove: boolean; canClear: boolean;
  scheduledAt?: string; sharedDraftKey?: string; rowKeys?: string[]; maxItems?: number;
  paused?: { items: string[]; offset: number; page: number; pageCount: number; total: number };
}
export interface TickerState {
  state: string; draft?: Draft; owner?: string; maxItemLength?: number;
  lock?: { revision?: string; canRequest: boolean; canForce: boolean; response?: string; requester?: string };
  conflict?: { review: string; items: string[] }; canRestore: boolean; canPullSheet: boolean;
}
type Edit = { index?: number; text: string; revision: string; review?: string };
type Move = { revision: string; index: number; position: string; text: string };
type Publication = { revision: string; items: string[]; conflict?: TickerState['conflict']; scheduledAt?: string };
const draftState: Record<string, string> = { open: 'مسودة متاحة للتسليم', locked: 'المسودة قيد التحرير', shared: 'مسودة مشتركة', available: 'لا توجد مسودة نشطة' };

export function CgTicker({ station, canEdit, canAir, onConnection }: CgPanelProps) {
  const [publishedPage, setPublishedPage] = useState(0);
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [pausedPage, setPausedPage] = useState(0);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [move, setMove] = useState<Move | null>(null);
  const [schedule, setSchedule] = useState(false);
  const [review, setReview] = useState<Publication | null>(null);
  const ticker = useCgQuery<TickerState>(bridgePath(station.id, '/ticker?pausedPage=' + pausedPage), edit || move || review ? 0 : 5000, onConnection);
  const published = useCgQuery<CgPage>(bridgePath(station.id, cgPagePath('/ticker/published', publishedPage, search)));
  const command = useCgCommand();
  const data = ticker.data;
  const draft = data?.draft;
  const manageable = Boolean(canEdit && draft && draft.canManage !== false);
  const editable = Boolean(canEdit && draft && (draft.canManage !== false || !draft.scheduledAt));
  const actionsDisabled = command.busy || Boolean(ticker.error || edit || move);
  const destination = move && move.position !== '' ? Number(move.position) - 1 : -1;
  const canMove = !!move && !!draft && manageable && !ticker.error && draft.revision === move.revision &&
    Number.isInteger(destination) && destination >= 0 && destination < draft.items.length && destination !== move.index;
  const readBack = () => Promise.all([ticker.refresh(), published.refresh()]);
  const perform = (body: object, done?: () => void) => command.run(async () => {
    try {
      await cgCommand<TickerState>(station.id, '/ticker', body);
      done?.();
    } finally { await ticker.refresh(); }
  });
  const publish = (action: 'publish' | 'append' | 'replace') => command.run(async () => {
    if (!review || !canAir || draft?.revision !== review.revision) return;
    let complete = false;
    try {
      await cgCommand(station.id, '/ticker', { action, revision: review.revision, review: review.conflict?.review });
      complete = true;
      setReview(null);
    } catch (error) {
      if (action === 'publish' && error instanceof Error && 'code' in error && error.code === 'ticker_conflict') {
        const latest = await cgCommand<TickerState>(station.id, '/ticker', { action: 'review_conflict', revision: review.revision });
        if (latest.conflict) { setReview({ ...review, conflict: latest.conflict }); return; }
      }
      setReview(null);
      throw error;
    } finally {
      if (complete || action === 'publish' || review.conflict) await readBack();
    }
  });
  const startReview = () => {
    if (!draft) return;
    setReview({ revision: draft.revision, items: draft.items, scheduledAt: draft.scheduledAt, conflict: data?.conflict });
  };
  return <div className="space-y-3">
    <section className={cgPanel}>
      <CgTitle title="مسودة الشريط" note={draft ? [draft.items.length + ' عنوان', draftState[data?.state ?? ''], draft.scheduledAt && 'مجدولة ' + new Date(draft.scheduledAt).toLocaleString('ar')].filter(Boolean).join(' · ') : data && [draftState[data.state], data.owner].filter(Boolean).join(' · ')}>
        <button type="button" className={cgButton} onClick={() => void ticker.refresh()}>تحديث المسودة</button>
        {canEdit && !draft && data && (data.state === 'available' || data.state === 'open') && <>
          <button type="button" className={cgPrimary} disabled={command.busy} onClick={() => void perform({ action: 'start' })}>{data.state === 'open' ? 'تسلّم المسودة' : 'بدء مسودة خاصة'}</button>
          <button type="button" className={cgButton} disabled={command.busy} onClick={() => void perform({ action: 'start_shared' })}>{data.state === 'open' ? 'تسلّم ومشاركة المسودة' : 'بدء مسودة مشتركة'}</button>
        </>}
        {draft && editable && <button type="button" className={cgPrimary} disabled={command.busy || Boolean(ticker.error) || (draft.maxItems !== undefined && draft.items.length >= draft.maxItems)} onClick={() => setEdit({ text: '', revision: draft.revision, review: draft.sharedDraftKey })}>إضافة خبر</button>}
      </CgTitle>
      <CgError error={ticker.error || (!edit && !review ? command.error : '')} />
      {ticker.pending && <p role="status">جارٍ تحميل مسودة الشريط…</p>}
      {canEdit && data?.lock && <div className={cgRow + ' rounded-lg bg-amber-50 p-2 text-sm'}>
        {data.lock.canRequest && <button type="button" className={cgButton} disabled={command.busy} onClick={() => void perform({ action: 'request_lock', revision: data.lock?.revision })}>طلب تسليم المسودة</button>}
        {data.lock.canForce && <button type="button" className={cgButton} disabled={command.busy} onClick={async () => {
          if (await confirmDialog('تحرير قفل المسودة؟')) void perform({ action: 'force_release', revision: data.lock?.revision });
        }}>تحرير القفل</button>}
        {data.lock.response && <>
          <p>طلب تسليم من {data.lock.requester}</p>
          <button type="button" className={cgButton} disabled={command.busy} onClick={() => void perform({ action: 'approve_lock', review: data.lock?.response })}>تسليم المسودة</button>
          <button type="button" className={cgButton} disabled={command.busy} onClick={() => void perform({ action: 'deny_lock', review: data.lock?.response })}>متابعة التحرير</button>
        </>}
      </div>}
      {draft && <>
        {draft.items.length === 0 && <p className="text-sm text-slate-600">المسودة خالية من الأخبار.</p>}
        <ol className="divide-y divide-slate-200">{draft.items.map((item, index) => <li key={draft.rowKeys?.[index] ?? index} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <p className="min-w-0 flex-1 break-words"><span className="me-2 font-mono text-xs">{index + 1}</span><bdi>{item}</bdi></p>
          {editable && <button type="button" className={cgButton} disabled={command.busy || Boolean(ticker.error) || Boolean(draft.sharedDraftKey && !draft.rowKeys?.[index])} aria-label={'تعديل الخبر ' + (index + 1)} onClick={() => setEdit({ text: item, revision: draft.revision, index, review: draft.rowKeys?.[index] ?? draft.sharedDraftKey })}><Pencil size={16} className="me-1 inline" aria-hidden="true" />تعديل</button>}
          {manageable && <div className={cgRow} role="group" aria-label={'إجراءات الخبر ' + (index + 1)}>
            <CgReorderButtons label={'الخبر ' + (index + 1)} canUp={index > 0} canDown={index + 1 < draft.items.length} disabled={actionsDisabled}
              onMove={action => void perform({ action, index, revision: draft.revision })} />
            <button type="button" className={cgButton} disabled={actionsDisabled || draft.items.length < 2}
              onClick={() => { command.clearError(); setMove({ index, position: String(index + 1), text: item, revision: draft.revision }); }}>نقل إلى موضع</button>
            <button type="button" className={cgButton} disabled={actionsDisabled}
              onClick={() => void perform({ action: 'pause', index, revision: draft.revision })}>إيقاف الخبر مؤقتًا</button>
            {draft.canRemove && <button type="button" className={cgRemove} disabled={actionsDisabled} onClick={async () => {
              if (await confirmDialog('إزالة هذا العنوان من المسودة؟')) void perform({ action: 'remove', index, revision: draft.revision });
            }}><Trash2 size={16} className="me-1 inline" aria-hidden="true" />إزالة</button>}
          </div>}
        </li>)}</ol>
        {draft.paused?.total ? <details className="space-y-2 border-t border-slate-200 pt-2">
          <summary className="cursor-pointer font-semibold">الأخبار الموقوفة مؤقتًا ({draft.paused.total})</summary>
          {draft.paused.items.map((item, index) => <div key={index} className={cgRow + ' justify-between'}>
            <p dir="auto" className="min-w-0 break-words">{item}</p>
            {manageable && <button className={cgButton} type="button" disabled={command.busy} onClick={() => void perform({ action: 'resume', revision: draft.revision, index: draft.paused!.offset + index, text: item, pausedPage })}>استعادة</button>}
          </div>)}
          <CgPager page={draft.paused.page} count={draft.paused.pageCount} onPage={setPausedPage} />
        </details> : null}
        {manageable && <div className={cgRow + ' border-t border-slate-200 pt-3'}>
          <button className={cgButton} type="button" disabled={command.busy || Boolean(ticker.error)} onClick={() => setSchedule(true)}><Timer size={16} className="me-1 inline" aria-hidden="true" />جدولة النشر</button>
          <button className={cgAir} type="button" disabled={command.busy || Boolean(ticker.error)} onClick={startReview}><ListChecks size={16} className="me-1 inline" aria-hidden="true" />مراجعة النشر</button>
          {([
            { action: 'share', label: 'مشاركة المسودة', ask: 'مشاركة المسودة مع المحررين؟' },
            { action: 'handover', label: 'تسليم المسودة', ask: 'تسليم المسودة وإتاحة استلامها لمحرر آخر؟' },
            ...(draft.canClear ? [{ action: 'clear', label: 'إفراغ المسودة', ask: 'إزالة كل العناوين من المسودة؟' }] : []),
            { action: 'discard', label: 'حذف المسودة', ask: 'حذف مسودة الشريط؟' },
          ]).map(option => <button key={option.action} type="button"
            className={option.action === 'clear' || option.action === 'discard' ? cgRemove : cgButton}
            disabled={actionsDisabled} onClick={async () => {
              if (await confirmDialog(option.ask)) void perform({ action: option.action, revision: draft.revision });
            }}>{option.label}</button>)}
        </div>}
        {manageable && data && <CgTickerTools stationId={station.id} draft={draft} canAir={canAir} canRestore={data.canRestore} canPullSheet={data.canPullSheet} onSaved={readBack} />}
      </>}
    </section>
    <section className={cgPanel}>
      <CgTitle title="الشريط المنشور" note={published.data && published.data.total + ' خبرًا'}>
        <button type="button" className={cgButton} onClick={() => void published.refresh()}>تحديث المنشور</button>
      </CgTitle>
      <form className={cgRow} onSubmit={event => { event.preventDefault(); setSearch(term); setPublishedPage(0); }}>
        <input className={cgInput + ' sm:max-w-sm'} aria-label="بحث الشريط المنشور" value={term} type="search" onChange={event => setTerm(event.target.value)} />
        <button className={cgButton}>بحث</button>
      </form>
      <CgError error={published.error} />
      {published.pending && <p role="status">جارٍ تحميل الشريط المنشور…</p>}
      {published.data?.items.length === 0 && <p>لا توجد أخبار منشورة.</p>}
      <ol className="list-inside list-decimal divide-y divide-slate-200" start={publishedPage * 20 + 1}>{published.data?.items.map((item, index) => <li className="break-words py-2" key={item.id ?? index}><bdi>{item.title}</bdi></li>)}</ol>
      {published.data && <CgPager page={published.data.page} count={published.data.pageCount} onPage={setPublishedPage} />}
    </section>
    <Modal isOpen={Boolean(move)} title="نقل خبر في ترتيب الشريط" onClose={() => { if (!command.busy) setMove(null); }}>
      {move && draft && <form className="space-y-3" onSubmit={event => {
        event.preventDefault();
        if (canMove) void perform({ action: 'move', revision: move.revision, index: move.index, destination }, () => setMove(null));
      }}>
        <p dir="auto" className="break-words text-slate-700">{move.text}</p>
        <label className="grid gap-1">الموضع الجديد
          <input type="number" min={1} max={draft.items.length} step={1} required className={cgInput} value={move.position}
            disabled={command.busy} onChange={event => setMove({ ...move, position: event.target.value })} />
        </label>
        <CgError error={command.error || (draft.revision !== move.revision ? 'تغيّرت نسخة المسودة. أغلق النافذة ثم اختر الخبر مجددًا.' : undefined)} />
        <div className={cgRow}>
          <button type="submit" className={cgPrimary} disabled={!canMove || command.busy}>نقل الخبر</button>
          <button type="button" className={cgButton} disabled={command.busy} onClick={() => setMove(null)}>إلغاء</button>
        </div>
      </form>}
    </Modal>
    <Modal isOpen={Boolean(edit)} onClose={() => { if (!command.busy) setEdit(null); }} title={edit?.index === undefined ? 'إضافة خبر للشريط' : 'تعديل خبر الشريط'}>
      {edit && <form className="space-y-3" onSubmit={event => {
        event.preventDefault();
        void perform({ action: edit.index === undefined ? 'add' : 'update', text: edit.text.trim(), revision: edit.revision, index: edit.index, review: edit.review }, () => setEdit(null));
      }}>
        <label className="grid gap-1">نص الخبر<textarea className={cgInput} dir="auto" rows={4} required maxLength={data?.maxItemLength} value={edit.text} onChange={event => setEdit({ ...edit, text: event.target.value })} /></label>
        <CgError error={command.error} />
        {draft?.revision !== edit.revision && <p role="alert">تغيّرت نسخة المسودة. راجع آخر نسخة قبل الحفظ.</p>}
        <button className={cgPrimary} disabled={command.busy || draft?.revision !== edit.revision || !edit.text.trim()}>حفظ الخبر</button>
      </form>}
    </Modal>
    <Modal isOpen={schedule} onClose={() => { if (!command.busy) setSchedule(false); }} title="جدولة نشر الشريط">
      {draft && <form className="space-y-3" onSubmit={event => {
        event.preventDefault();
        const when = new Date(String(new FormData(event.currentTarget).get('when'))).getTime();
        if (canAir && when > Date.now()) void perform({ action: 'schedule', revision: draft.revision, publishAtMs: when }, () => setSchedule(false));
      }}>
        <p className="text-sm">يُستخدم محتوى المسودة المحفوظ عند حلول موعد النشر.</p>
        <label className="grid gap-1">الموعد بتوقيت هذا الجهاز<input className={cgInput} type="datetime-local" name="when" required /></label>
        <CgError error={command.error} />
        <div className={cgRow}>
          <button className={cgPrimary} disabled={!canAir || command.busy}>حفظ الموعد</button>
          {draft.scheduledAt && <button type="button" className={cgButton} disabled={!canAir || command.busy} onClick={async () => {
            if (await confirmDialog('إلغاء موعد نشر الشريط؟')) void perform({ action: 'unschedule', revision: draft.revision }, () => setSchedule(false));
          }}>إلغاء الموعد الحالي</button>}
        </div>
      </form>}
    </Modal>
    <Modal isOpen={Boolean(review)} onClose={() => { if (!command.busy) setReview(null); }} title="مراجعة نشر الشريط" maxWidth="4xl">
      {review && <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          {review.conflict && <CgHeadlineList title="الشريط المنشور الآن" items={review.conflict.items} />}
          <CgHeadlineList title="مسودة الشريط" items={review.items} />
        </div>
        {review.conflict && <p className="rounded-lg bg-amber-50 p-3 text-sm">تغيّر الشريط المنشور أثناء التحرير. اختر إلحاق المسودة بالمحتوى الحالي أو استبداله.</p>}
        {!review.items.length && <p className="rounded-lg bg-amber-50 p-3 text-sm">نشر هذه المسودة سيُفرغ الشريط.</p>}
        {review.scheduledAt && <p className="text-sm">قد يُلغى موعد النشر الحالي عند النشر الآن.</p>}
        <div className={cgRow}>
          {review.conflict ? <>
            <button type="button" className={cgButton} disabled={!canAir || command.busy || draft?.revision !== review.revision} onClick={() => void publish('append')}>إلحاق بالمنشور</button>
            <button type="button" className={cgAir} disabled={!canAir || command.busy || draft?.revision !== review.revision} onClick={() => void publish('replace')}>استبدال المنشور</button>
          </> : <button type="button" className={cgAir} disabled={!canAir || command.busy || draft?.revision !== review.revision} onClick={() => void publish('publish')}>نشر الشريط الآن</button>}
        </div>
      </div>}
    </Modal>
  </div>;
}

export function CgHeadlineList({ title, items }: { title: string; items: string[] }) {
  return <div className="min-w-0 rounded-lg border border-slate-200 p-3"><h3 className="font-bold">{title}</h3>
    <ol className="list-inside list-decimal">{items.map((item, index) => <li className="break-words py-1" key={index}><bdi>{item}</bdi></li>)}</ol>
    {!items.length && <p className="text-sm text-slate-600">لا توجد عناوين.</p>}
  </div>;
}

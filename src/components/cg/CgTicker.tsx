import { Fragment, useState } from 'react';
import { ListChecks, ListOrdered, ListPlus, Pause, Pencil, RefreshCw, Timer, Trash2, Undo2 } from 'lucide-react';
import { Modal } from '../common/Modal';
import { confirmDialog } from '../../services/dialogs';
import { normalizeArabic } from '../../shared/search';
import { bridgePath, cgCommand, cgPagePath, type CgPage, type CgPanelProps, useCgCommand, useCgQuery } from './cgApi';
import { CgDestination, CgEditorForm, CgError, CgIconButton, CgPager, CgReorderButtons, CgTextField, CgTitle, cgAir, cgButton, cgInput, cgPanel, cgPrimary, cgRemove, cgRow } from './CgControls';
import { CgTickerTools } from './CgTickerTools';
import { CgBulkSelection, cgPartialDeletion, confirmCgDeletion, updateCgSelection, useCgRowSelection } from './CgBulkSelection';
import { SelectionCheckbox } from '../common/SelectionCheckbox';

export interface Draft {
  items: string[]; revision: string; canManage?: boolean | null; canRemove: boolean; canClear: boolean;
  scheduledAt?: string; sharedDraftKey?: string | null; rowKeys?: string[] | null; maxItems?: number;
  canInsert?: boolean;
  paused?: { items: string[]; offset: number; page: number; pageCount: number; total: number };
}
export interface TickerState {
  state: string; draft?: Draft; owner?: string; maxItemLength?: number;
  lock?: { revision?: string; canRequest: boolean; canForce: boolean; response?: string; requester?: string; waiting?: boolean; expiresAt?: string; preservesAtDeadline?: boolean } | null;
  conflict?: { review: string; items: string[] }; canRestore: boolean; canPullSheet: boolean;
}
type Edit = { index?: number; beforeIndex?: number; text: string; revision: string; review?: string };
type Move = { revision: string; index: number; position: string; text: string };
type Publication = { revision: string; items: string[]; conflict?: TickerState['conflict']; scheduledAt?: string };
const draftState: Record<string, string> = { open: 'مسودة متاحة للتسليم', locked: 'المسودة قيد التحرير', shared: 'مسودة مشتركة', available: 'لا توجد مسودة نشطة' };
const draftPageSize = 20;

export function CgTicker({ station, canEdit, canAir, onConnection }: CgPanelProps) {
  const [publishedPage, setPublishedPage] = useState(0);
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [pausedPage, setPausedPage] = useState(1);
  const [draftSearch, setDraftSearch] = useState('');
  const [draftPage, setDraftPage] = useState(0);
  const [reverseDraft, setReverseDraft] = useState(false);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [move, setMove] = useState<Move | null>(null);
  const [scheduleRevision, setScheduleRevision] = useState<string | null>(null);
  const [review, setReview] = useState<Publication | null>(null);
  const ticker = useCgQuery<TickerState>(bridgePath(station.id, '/ticker?pausedPage=' + pausedPage), edit || move || review ? 0 : 5000, onConnection);
  const published = useCgQuery<CgPage>(bridgePath(station.id, cgPagePath('/ticker/published', publishedPage, search)));
  const command = useCgCommand();
  const data = ticker.data;
  const draft = data?.draft;

  const [deleteNotice, setDeleteNotice] = useState('');
  const lockDeadline = Date.parse(data?.lock?.expiresAt ?? '');
  const deadlineText = Number.isFinite(lockDeadline)
    ? new Date(lockDeadline).toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : undefined;
  // Cinegy only sets canManage for shared drafts. A private editing snapshot
  // is returned to its owner alone; other users receive locked without a draft.
  const privateOwner = data?.state === 'editing' && draft?.canManage == null &&
    draft?.sharedDraftKey == null && !data.owner && !!draft?.revision?.trim();
  const manageable = canEdit && (draft?.canManage === true || privateOwner);
  const editable = manageable || Boolean(canEdit && draft?.sharedDraftKey && !draft.scheduledAt);
  const canRequestLock = canEdit && data?.state === 'locked' && !draft && data.lock?.canRequest === true &&
    !data.lock.waiting && !!data.lock.revision?.trim();
  const canPublish = manageable && canAir && !ticker.error;
  const canSchedule = canPublish && draft?.revision === scheduleRevision && !command.busy;
  const draftNeedle = normalizeArabic(draftSearch).trim();
  const selection = useCgRowSelection<number>(draft ? JSON.stringify([draft.revision, draftNeedle]) : undefined);
  const indices = selection.selected;
  const draftRows = (draft?.items ?? []).map((item, index) => ({ item, index }))
    .filter(({ item }) => normalizeArabic(item).includes(draftNeedle));
  if (reverseDraft) draftRows.reverse();
  const draftPageCount = Math.max(1, Math.ceil(draftRows.length / draftPageSize));
  const visibleDraftPage = Math.min(draftPage, draftPageCount - 1);
  const pageRows = draftRows.slice(visibleDraftPage * draftPageSize, (visibleDraftPage + 1) * draftPageSize);
  const draftFull = draft?.maxItems !== undefined && draft.items.length >= draft.maxItems;
  const actionsDisabled = command.busy || Boolean(ticker.error || edit || move);
  const destination = move && move.position !== '' ? Number(move.position) - 1 : -1;
  const canMove = !!move && !!draft && manageable && !ticker.error && draft.revision === move.revision &&
    Number.isInteger(destination) && destination >= 0 && destination < draft.items.length && destination !== move.index;
  const readBack = () => Promise.all([ticker.refresh(), published.refresh()]);
  const perform = (body: { action: string } & Record<string, unknown>, done?: () => void) => command.run(async () => {
    try {
      const saved = await cgCommand<TickerState>(station.id, '/ticker', body);
      if (body.action === 'insert' && (!draft || !saved?.draft?.revision || saved.draft.revision === body.revision || saved.draft.items.length !== draft.items.length + 1)) {
        throw new Error('تعذّر تأكيد موضع الخبر. راجع المسودة قبل إعادة المحاولة.');
      }
      done?.();
    } finally { await ticker.refresh(); }
  });
  const removeDraftItems = (wholeDraft = false) => command.run(async () => {
    const all = wholeDraft || Boolean(draft?.canClear && indices.length === draft.items.length);
    if (!draft || !manageable || draft.scheduledAt || actionsDisabled || (all ? !draft.canClear : !draft.canRemove)) return;
    const targets = [...indices].sort((a, b) => b - a);
    const count = all ? draft.items.length : targets.length;
    if (!count || !await confirmCgDeletion('حذف أخبار من مسودة الشريط؟', station.name, count,
      draft.sharedDraftKey ? 'المسودة المشتركة.' : 'المسودة الخاصة.')) return;
    setDeleteNotice('');
    let confirmed = 0;
    try {
      if (all) {
        await cgCommand(station.id, '/ticker', { action: 'clear', revision: draft.revision });
        confirmed = count;
      } else {
        let revision = draft.revision;
        for (const index of targets) {
          const result = await cgCommand<TickerState>(station.id, '/ticker', { action: 'remove', revision, index });
          confirmed++;
          if (!result.draft?.revision && confirmed < count) throw new Error('تعذّر التحقق من نسخة المسودة.');
          revision = result.draft?.revision ?? '';
        }
      }
      setDeleteNotice('تم حذف ' + confirmed + ' من أخبار المسودة.');
    } catch (error) {
      throw cgPartialDeletion(error, confirmed, count);
    } finally { selection.setSelected([]); await ticker.refresh(); }
  });
  const publish = (action: 'publish' | 'append' | 'replace') => command.run(async () => {
    if (!review || !canPublish || draft?.revision !== review.revision) return;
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
    if (!draft || !canPublish) return;
    setReview({ revision: draft.revision, items: draft.items, scheduledAt: draft.scheduledAt, conflict: data?.conflict });
  };
  const closeEditor = () => { setEdit(null); command.clearError(); };
  const canSave = !!edit && editable && !ticker.error && !command.busy &&
    draft?.revision === edit.revision && !!edit.text.trim() &&
    (edit.beforeIndex === undefined || Boolean(draft.canInsert && !draftFull && edit.beforeIndex < draft.items.length));
  const editor = edit && <CgEditorForm title={edit.beforeIndex !== undefined ? 'إدراج خبر قبل العنوان ' + (edit.beforeIndex + 1) : edit.index === undefined ? 'إضافة خبر للشريط' : 'تعديل خبر الشريط'}
    onSubmit={event => {
      event.preventDefault();
      if (canSave) void perform({ action: edit.beforeIndex !== undefined ? 'insert' : edit.index === undefined ? 'add' : 'update', text: edit.text.trim(),
        revision: edit.revision, index: edit.index ?? edit.beforeIndex, review: edit.review }, closeEditor);
    }}>
    <CgTextField label="نص الخبر" multiline rows={4} required counter disabled={command.busy}
      maxLength={data?.maxItemLength} value={edit.text} onChange={text => setEdit({ ...edit, text })} />
    <CgError error={command.error} />
    {draft?.revision !== edit.revision && <p role="alert">تغيّرت نسخة المسودة. انسخ النص ثم افتح آخر نسخة قبل الحفظ.</p>}
    <div className={cgRow}>
      <button type="submit" className={cgPrimary} disabled={!canSave}>حفظ الخبر</button>
      <button type="button" className={cgButton} disabled={command.busy} onClick={closeEditor}>إلغاء</button>
    </div>
  </CgEditorForm>;
  return <div className="grid min-w-0 items-start gap-3 @4xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
    <section className={cgPanel}>
      <CgTitle title="مسودة الشريط" note={draft ? [draft.items.length + ' عنوان', draft.sharedDraftKey ? 'مسودة مشتركة' : 'مسودة خاصة', draft.scheduledAt && 'مجدولة ' + new Date(draft.scheduledAt).toLocaleString('ar')].filter(Boolean).join(' · ') : data && [draftState[data.state], data.owner].filter(Boolean).join(' · ')}>
        <CgIconButton icon={RefreshCw} label="تحديث المسودة" onClick={() => void ticker.refresh()} />
        {canEdit && !draft && data && (data.state === 'available' || data.state === 'open') && <>
          <button type="button" className={cgPrimary} disabled={actionsDisabled} onClick={() => void perform({ action: 'start' })}>{data.state === 'open' ? 'تسلّم المسودة' : 'بدء مسودة خاصة'}</button>
          <button type="button" className={cgButton} disabled={actionsDisabled} onClick={() => void perform({ action: 'start_shared' })}>{data.state === 'open' ? 'تسلّم ومشاركة المسودة' : 'بدء مسودة مشتركة'}</button>
        </>}
        {draft && editable && <button type="button" className={cgPrimary} disabled={actionsDisabled || draftFull} onClick={() => { command.clearError(); setEdit({ text: '', revision: draft.revision, review: draft.sharedDraftKey ?? undefined }); }}>إضافة خبر</button>}
      </CgTitle>
      <CgError error={ticker.error || (!edit && !review ? command.error : '')} />
      {canEdit && !draft && data?.state === 'open' && <p className="text-sm text-slate-600">
        اختر «تسلّم المسودة» للتحرير بمفردك أو «تسلّم ومشاركة المسودة» للتحرير مع زملائك. ستبقى العناوين الحالية في الحالتين.
      </p>}
      {draftFull && editable && <p role="status" className="text-sm text-slate-600">بلغت المسودة الحد الأقصى للأخبار ({draft?.maxItems}). أزل خبرًا قبل الإضافة.</p>}
      {ticker.pending && <p role="status">جارٍ تحميل مسودة الشريط…</p>}
      {draft?.sharedDraftKey && <p role="status" className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
        {data.owner && <>المشرف على المسودة المشتركة <bdi>{data.owner}</bdi>. </>}
        {editable ? 'يمكن للمحرّرين إضافة الأخبار وتعديلها. يتولّى المشرف إدارة المسودة والنشر وفق صلاحياته.'
          : canEdit ? 'يمكنك مراجعة المسودة المجدولة. يتولّى مشرفها التحرير وإدارة النشر.' : 'صلاحيات حسابك تتيح قراءة المسودة المشتركة.'}
      </p>}
      {data?.state === 'locked' && !draft && <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
        {data.lock?.waiting ? <>طلب تسليم المسودة بانتظار رد المحرّر{deadlineText && <> حتى <bdi>{deadlineText}</bdi></>}. عند تأكيد الجسر إتاحة المسودة سيظهر زر «تسلّم المسودة».</>
          : !canEdit ? 'صلاحيات حسابك في مدار أو الجسر تتيح عرض الشريط فقط.'
          : canRequestLock ? 'اطلب تسلّم المسودة من المحرّر الحالي لبدء التعديل.'
          : 'طلب التسليم غير متاح حاليًا. قد تكون المسودة محجوزة مؤقتًا. حدّث الحالة للتأكد.'}
      </p>}
      {canEdit && data?.lock && <div className={cgRow + ' rounded-lg bg-amber-50 p-2 text-sm'}>
        {canRequestLock && <button type="button" className={cgPrimary} disabled={actionsDisabled} onClick={() => void perform({ action: 'request_lock', revision: data.lock?.revision })}>طلب تسليم المسودة</button>}
        {data.lock.canForce && data.lock.revision && <button type="button" className={cgButton} disabled={actionsDisabled} onClick={async () => {
          if (await confirmDialog('تحرير قفل المسودة؟')) void perform({ action: 'force_release', revision: data.lock?.revision });
        }}>تحرير القفل</button>}
        {manageable && data.lock.response && <>
          <p role="status" className="basis-full">طلب تسليم من <bdi>{data.lock.requester || 'محرّر آخر'}</bdi>{deadlineText && <> · مهلة الرد <bdi>{deadlineText}</bdi></>}
            {data.lock.preservesAtDeadline && <span className="block text-sm">عند الموافقة أو انتهاء المهلة دون رد، تنتقل العناوين إلى طالب التسليم ويُلغى أي موعد للنشر. اختر «متابعة التحرير» لرفض الطلب.</span>}
          </p>
          <button type="button" className={cgButton} disabled={actionsDisabled} onClick={() => void perform({ action: 'approve_lock', review: data.lock?.response })}>تسليم المسودة</button>
          <button type="button" className={cgButton} disabled={actionsDisabled} onClick={() => void perform({ action: 'deny_lock', review: data.lock?.response })}>متابعة التحرير</button>
        </>}
      </div>}
      {draft && <>
        {edit && edit.index === undefined && (edit.beforeIndex === undefined || draft.revision !== edit.revision) && editor}
        {draft.items.length === 0 && <p className="text-sm text-slate-600">المسودة خالية من الأخبار.</p>}
        {deleteNotice && <p role="status">{deleteNotice}</p>}
        {(draft.items.length > 0 || draftSearch) && <div className={cgRow}>
          <input className={cgInput + ' min-w-0 flex-1'} type="search" aria-label="بحث في مسودة الشريط" placeholder="بحث في المسودة" value={draftSearch} disabled={actionsDisabled}
            onChange={event => { setDraftSearch(event.target.value); setDraftPage(0); }} />
          <select className={cgInput} aria-label="ترتيب عرض المسودة" value={reverseDraft ? 'reverse' : 'sequence'} disabled={actionsDisabled}
            onChange={event => { setReverseDraft(event.target.value === 'reverse'); setDraftPage(0); }}>
            <option value="sequence">ترتيب الشريط</option><option value="reverse">عرض بترتيب عكسي</option>
          </select>
        </div>}
        {draftNeedle && !draftRows.length && <p role="status" className="text-sm text-slate-600">لا توجد أخبار تطابق البحث.</p>}
        {manageable && !draft.scheduledAt && draft.items.length > 0 && <>
          {draft.canRemove ? <CgBulkSelection pageKeys={pageRows.map(row => row.index)} selected={indices} onSelect={selection.setSelected}
            disabled={actionsDisabled} busy={command.busy}
            selectAll={draftPageCount > 1 ? {
              label: draftNeedle ? 'تحديد كل النتائج (' + draftRows.length + ')' : 'تحديد كل أخبار المسودة',
              run: () => selection.setSelected(draftRows.map(row => row.index)),
            } : undefined} onDelete={() => void removeDraftItems()} />
            : draft.canClear && <button type="button" className={cgRemove} disabled={actionsDisabled} onClick={() => void removeDraftItems(true)}>
              حذف كل أخبار المسودة ({draft.items.length})
            </button>}
        </>}
        <ol className="divide-y divide-slate-200">{pageRows.map(({ item, index }) => <Fragment key={draft.rowKeys?.[index] ?? index}>
          {edit?.beforeIndex === index && edit.revision === draft.revision && <li className="py-2">{editor}</li>}
          <li className="grid min-w-0 items-center gap-1.5 py-2 lg:grid-cols-[minmax(0,1fr)_auto]">
          <p className="min-w-0 flex-1 break-words"><span className="me-2 font-mono text-xs">{index + 1}</span><bdi>{item}</bdi></p>
          {(editable || manageable) && <div className={cgRow} role="group" aria-label={'إجراءات الخبر ' + (index + 1)}>
            {editable && <CgIconButton icon={Pencil} label={'تعديل الخبر ' + (index + 1)} tooltip="تعديل الخبر"
              disabled={actionsDisabled || Boolean(draft.sharedDraftKey && !draft.rowKeys?.[index])} aria-expanded={edit?.index === index}
              onClick={() => { command.clearError(); setEdit({ text: item, revision: draft.revision, index, review: draft.rowKeys?.[index] ?? draft.sharedDraftKey ?? undefined }); }} />}
            {editable && draft.canInsert && <CgIconButton icon={ListPlus} label={'إدراج قبل خبر الشريط ' + (index + 1)}
              tooltip="إدراج قبله في ترتيب الشريط" disabled={actionsDisabled || draftFull} aria-expanded={edit?.beforeIndex === index}
              onClick={() => { command.clearError(); setEdit({ text: '', beforeIndex: index, revision: draft.revision, review: draft.sharedDraftKey ?? undefined }); }} />}
            {manageable && <>
              {draft.canRemove && !draft.scheduledAt && <SelectionCheckbox label={'تحديد خبر المسودة ' + (index + 1)} disabled={actionsDisabled}
                checked={indices.includes(index)} onChange={checked => selection.setSelected(updateCgSelection(indices, [index], checked))} />}
            <CgReorderButtons label={'الخبر ' + (index + 1)} canUp={index > 0} canDown={index + 1 < draft.items.length} disabled={actionsDisabled}
              onMove={action => void perform({ action, index, revision: draft.revision })} />
            <CgIconButton icon={ListOrdered} label="نقل إلى موضع" disabled={actionsDisabled || draft.items.length < 2}
              onClick={() => { command.clearError(); setMove({ index, position: String(index + 1), text: item, revision: draft.revision }); }} />
            <CgIconButton icon={Pause} label="إيقاف الخبر مؤقتًا" disabled={actionsDisabled}
              onClick={() => void perform({ action: 'pause', index, revision: draft.revision })} />
            {draft.canRemove && <CgIconButton icon={Trash2} label="إزالة" tooltip="إزالة الخبر" tone="danger" disabled={actionsDisabled} onClick={async () => {
              if (await confirmDialog('إزالة هذا العنوان من المسودة؟')) void perform({ action: 'remove', index, revision: draft.revision });
            }} />}
            </>}
          </div>}
          {edit?.index === index && <div className="lg:col-span-2">{editor}</div>}
        </li></Fragment>)}</ol>
        <CgPager page={visibleDraftPage} count={draftPageCount} disabled={actionsDisabled} onPage={setDraftPage} />
        {draft.paused?.total ? <details className="space-y-2 border-t border-slate-200 pt-2">
          <summary className="cursor-pointer font-semibold">الأخبار الموقوفة مؤقتًا ({draft.paused.total})</summary>
          {draft.paused.items.map((item, index) => <div key={index} className={cgRow + ' justify-between'}>
            <p dir="auto" className="min-w-0 break-words">{item}</p>
            {manageable && <CgIconButton icon={Undo2} label="استعادة" tooltip="استعادة الخبر الموقوف" disabled={actionsDisabled}
              onClick={() => void perform({ action: 'resume', revision: draft.revision, index: draft.paused!.offset + index, text: item, pausedPage })} />}
          </div>)}
          <CgPager page={draft.paused.page - 1} count={draft.paused.pageCount} disabled={actionsDisabled} onPage={page => setPausedPage(page + 1)} />
        </details> : null}
        {manageable && <div className={cgRow + ' border-t border-slate-200 pt-3'}>
          {canAir && <CgDestination />}
          <CgIconButton icon={Timer} label="جدولة النشر" disabled={actionsDisabled || !canPublish} onClick={() => setScheduleRevision(draft.revision)} />
          <button className={cgAir} type="button" disabled={actionsDisabled || !canPublish} onClick={startReview}><ListChecks size={16} className="me-1 inline" aria-hidden="true" />مراجعة النشر</button>
          {!canAir && <span className="text-xs text-slate-600">تتطلب جدولة الشريط ونشره صلاحية البث لهذه المحطة.</span>}
          {([
            { action: 'share', label: 'مشاركة المسودة', ask: 'مشاركة المسودة مع المحررين؟' },
            { action: 'handover', label: 'تسليم المسودة', ask: 'تسليم المسودة وإتاحة استلامها لمحرر آخر؟' },

            { action: 'discard', label: 'حذف المسودة', ask: 'حذف مسودة الشريط؟' },
          ]).filter(option => option.action !== 'handover' || !data?.lock?.response).map(option => <button key={option.action} type="button"
            className={option.action === 'clear' || option.action === 'discard' ? cgRemove : cgButton}
            disabled={actionsDisabled} onClick={async () => {
              if (await confirmDialog(option.ask)) void perform({ action: option.action, revision: draft.revision });
            }}>{option.label}</button>)}
        </div>}
        {manageable && data && !edit && <CgTickerTools stationId={station.id} draft={draft} canAir={canAir} canRestore={data.canRestore} canPullSheet={data.canPullSheet} onSaved={readBack} />}
      </>}
    </section>
    <section className={cgPanel + ' bg-slate-50!'}>
      <CgTitle title="الشريط المنشور" note={published.data && published.data.total + ' خبرًا'}>
        <CgIconButton icon={RefreshCw} label="تحديث المنشور" onClick={() => void published.refresh()} />
      </CgTitle>
      <form className="flex min-w-0 items-center gap-1.5" onSubmit={event => { event.preventDefault(); setSearch(term); setPublishedPage(0); }}>
        <input className={cgInput + ' flex-1 sm:max-w-sm'} placeholder="ابحث في الأخبار المنشورة" aria-label="بحث الشريط المنشور" value={term} type="search" onChange={event => setTerm(event.target.value)} />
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
    <Modal isOpen={scheduleRevision !== null} onClose={() => { if (!command.busy) setScheduleRevision(null); }} title="جدولة نشر الشريط">
      <CgDestination />
      {!draft && <p role="alert">لم تعد المسودة متاحة للجدولة.</p>}
      {draft && <form className="space-y-3" onSubmit={event => {
        event.preventDefault();
        const when = new Date(String(new FormData(event.currentTarget).get('when'))).getTime();
        if (canSchedule && when > Date.now()) void perform({ action: 'schedule', revision: draft.revision, publishAtMs: when }, () => setScheduleRevision(null));
      }}>
        {draft.revision !== scheduleRevision && <p role="alert">تغيّرت المسودة. أغلق النافذة وراجع النسخة الجديدة قبل الجدولة.</p>}
        <p className="text-sm">يُستخدم محتوى المسودة المحفوظ عند حلول موعد النشر.</p>
        <label className="grid gap-1">الموعد بتوقيت هذا الجهاز<input className={cgInput} type="datetime-local" name="when" required /></label>
        <CgError error={command.error} />
        <div className={cgRow}>
          <button className={cgPrimary} disabled={!canSchedule}>حفظ الموعد</button>
          {draft.scheduledAt && <button type="button" className={cgButton} disabled={!canSchedule} onClick={async () => {
            if (await confirmDialog('إلغاء موعد نشر الشريط في محطة ' + station.name + '؟')) void perform({ action: 'unschedule', revision: draft.revision }, () => setScheduleRevision(null));
          }}>إلغاء الموعد الحالي</button>}
        </div>
      </form>}
    </Modal>
    <Modal isOpen={Boolean(review)} onClose={() => { if (!command.busy) setReview(null); }} title="مراجعة نشر الشريط" maxWidth="4xl">
      <CgDestination />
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
            <button type="button" className={cgButton} disabled={!canPublish || command.busy || draft?.revision !== review.revision} onClick={() => void publish('append')}>إلحاق بالمنشور</button>
            <button type="button" className={cgAir} disabled={!canPublish || command.busy || draft?.revision !== review.revision} onClick={() => void publish('replace')}>استبدال المنشور</button>
          </> : <button type="button" className={cgAir} disabled={!canPublish || command.busy || draft?.revision !== review.revision} onClick={() => void publish('publish')}>نشر الشريط الآن</button>}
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

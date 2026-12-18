import { ArrowLeft, Hand, UserRoundPlus } from 'lucide-react';
import { useState } from 'react';
import { acknowledgeDesk, assignDeskEditor, deskCandidates, fieldDeskMessage } from '../../services/newsReview';
import { canAssignDesk, canReceiveDesk, deskOpen, fieldIntake } from '../../shared/newsWorkflow';
import { FieldUpdates } from './FieldUpdates';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import type { NewsItem } from '../../types';
import { SearchableSelect } from '../common/SearchableSelect';

interface Props {
  item: NewsItem;
  actorId: string;
  can: (permission: string) => boolean;
  busy: boolean;
  pending: boolean;
  dirty: boolean;
  run: (action: () => NewsItem, done: string) => Promise<boolean>;
}

export function NewsDeskHandoff({ item, actorId, can, busy, pending, dirty, run }: Props) {
  const [assigning, setAssigning] = useState(false);
  const [editorId, setEditorId] = useState('');
  const [reason, setReason] = useState('');
  const mayAssign = canAssignDesk(can, item);
  const mayReceive = canReceiveDesk(can, actorId, item);
  const receipt = item.deskReceipt;
  const assignment = item.deskAssignment;
  if (!mayAssign && !mayReceive && !receipt && !assignment && !item.breakingRequest && item.deskAlertCount === undefined) return null;
  const candidates = assigning && mayAssign ? deskCandidates(item).filter(user => user.id !== assignment?.userId) : [];
  const next = !deskOpen(item) ? null : !receipt && assignment ? 'بانتظار تأكيد استلام المحرر'
    : fieldIntake(item) ? 'استكمل نص الخبر قبل التدقيق أو الاعتماد'
    : item.status === 'UNDER_REVIEW' ? 'الخطوة التالية مراجعة النص واتخاذ القرار'
    : 'استكمل نص الخبر ثم أرسله للمراجعة';
  const blocked = busy || pending || dirty;
  const button = 'inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-blue-700 hover:bg-blue-50 disabled:opacity-50';
  return <section aria-label="تسليم الخبر للديسك" className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs leading-6 text-slate-800">
    <div className="min-w-0 flex-1 basis-56 break-words" role="status">
      <strong>الديسك</strong>
      {assignment && <span> · المحرر المكلّف {assignment.userName}</span>}
      {assignment?.reason && <span> · سبب النقل {assignment.reason}</span>}
      {pending ? <span className="text-amber-800"> · بانتظار تأكيد الخادم</span> : <>
        {receipt ? <span> · أكّد الاستلام {receipt.userName} في {new Date(receipt.at).toLocaleString(appLocale(), zoneOptions())}</span>
          : item.breakingRequest && <span> · {fieldDeskMessage(item.id)}</span>}
        {next && (
          <span className="mt-1.5 flex w-fit max-w-full items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-900">
            <ArrowLeft className="size-3.5 shrink-0" aria-hidden />
            <span>{next}</span>
          </span>
        )}
      </>}
    </div>
    {mayReceive && <button type="button" className={button} disabled={blocked}
      onClick={() => void run(() => acknowledgeDesk(item.id), 'تأكّد استلامك للخبر')}>
      <Hand size={16} aria-hidden />تأكيد الاستلام
    </button>}
    {mayAssign && <button type="button" className={button} aria-expanded={assigning} disabled={busy || pending}
      onClick={() => { setEditorId(''); setAssigning(!assigning); }}>
      <UserRoundPlus size={16} aria-hidden />{assigning ? 'إلغاء' : assignment ? 'تغيير المحرر' : 'تسليم لمحرر'}
    </button>}
    {mayAssign && assigning && <div className="flex basis-full flex-wrap items-end gap-2">
      {candidates.length ? <>
        {assignment && <label>سبب النقل<input maxLength={300} className="block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3" aria-required="true" value={reason} onChange={e => setReason(e.target.value)} /></label>}
        <div className="min-w-0 flex-1 basis-60"><SearchableSelect label="المحرر المكلّف" aria-label="المحرر المكلّف" value={editorId} onChange={setEditorId}
          disabled={busy || pending} className="w-full rounded-lg border border-slate-300 bg-white px-2"
          options={[{ value: '', label: 'اختر المحرر', fixed: true }, ...candidates.map(user => ({ value: user.id, label: user.fullName }))]} /></div>
        <button type="button" className={button} disabled={blocked || !!assignment && !reason.trim() || !candidates.some(user => user.id === editorId)}
          onClick={async () => { if (await run(() => assignDeskEditor(item.id, editorId, reason), 'حُفظ إسناد الخبر للمحرر')) { setAssigning(false); setReason(''); } }}>
          تأكيد الإسناد
        </button>
      </> : <span>لا يوجد محرر آخر مؤهل لهذا الخبر ضمن نطاقك.</span>}
    </div>}
    {dirty && (assigning || mayReceive) && <span className="basis-full text-amber-800">احفظ تعديلاتك أولًا.</span>}
    <FieldUpdates newsId={item.id} />
  </section>;
}

import { UserNameSelect } from '../common/UserNameSelect';
import { useRef, useState } from 'react';
import { ArrowUpLeft, Copy, MessageCircle, Send } from 'lucide-react';
import { useCollection } from '../../hooks/useCollection';
import { apiService } from '../../services/api';
import { copyTextToClipboard } from '../../services/clipboard';
import { dataStore } from '../../services/dataStore';
import { createDepartmentLabeler } from '../../services/departmentLabels';
import { RbacService } from '../../services/rbacService';
import { assignmentScope } from '../../shared/assignmentScope';
import type { Bulletin, BulletinStory } from '../../shared/bulletins';
import { dmChannel, messageThreadPath } from '../../shared/chat';
import { fromLocalInputValue } from '../../shared/dates';
import { departmentMemberStation, departmentName, departmentsOf } from '../../shared/departments';
import { newId } from '../../shared/ids';
import { activeCopy, copyProgress, requestsForBulletin } from '../../shared/montageRequests';
import { type DeptRequest, requestTypeOf } from '../../shared/production';
import { requestDepartments, requestRecipientMatches } from '../../shared/requestDestinations';
import { stationsOf } from '../../shared/stations';

type Destination = 'MONTAGE' | 'GRAPHICS';
type Props = { story?: Partial<BulletinStory>; bulletin: Bulletin; text: string; canEdit: boolean };
const btn = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold hover:bg-slate-100 sm:min-h-9 disabled:opacity-50';
const primary = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-800 sm:min-h-9 disabled:opacity-50';
const select = 'mt-1 min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm sm:min-h-9';

export function MontageTextDelivery(props: Props) {
  return <DeliveryControls key={props.story?.id || 'new'} {...props} />;
}

function DeliveryControls({ story, bulletin, text, canEdit }: Props) {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<Destination>('MONTAGE');
  const [desk, setDesk] = useState('');
  const [person, setPerson] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const pending = useRef(false);
  const { requests, actor, settings, users } = useCollection(['requests', 'users', 'settings', 'roles'], () => ({
    requests: apiService.getRequests(), actor: apiService.getCurrentUser(), settings: apiService.getSettings(), users: apiService.getUsers(),
  }));
  const stationId = bulletin.stationId ?? bulletin.ownerStationId;
  const departments = departmentsOf(settings);
  const choices = requestDepartments(requestTypeOf(type)!, stationId, departments, stationsOf(settings));
  const resolved = choices.find(d => d.id === desk) ?? (choices.length === 1 ? choices[0] : undefined);
  const recipients = resolved ? users.filter(u => requestRecipientMatches(u, resolved.id, stationId, departments, settings)
    && departmentMemberStation(u.stationId, resolved, departments) === stationId
    && RbacService.canOpenScreen(u, 'requests')) : [];
  const matching = story?.id ? requestsForBulletin(requests, bulletin.id).get(story.id) ?? [] : [];
  const current = matching.filter((r, i) => matching.findIndex(o => o.type === r.type) === i);
  const saved = !!story?.id && !!text.trim() && text === story.montageGraphicText
    && !dataStore.hasPendingWrite('bulletinStories', story.id);
  const maySend = canEdit && RbacService.hasPermission(actor, 'requests.create') && RbacService.canOpenScreen(actor, 'requests')
    && !!stationId && stationId === actor.stationId && assignmentScope(actor, settings).stations.has(stationId);
  const duplicate = current.some(r => r.type === type && activeCopy(r));
  const label = createDepartmentLabeler();

  const send = async (existing?: DeptRequest) => {
    if (pending.current || !saved || !maySend || !story?.id) return;
    pending.current = true;
    setSending(true); setError(''); setNotice('');
    try {
      const source = dataStore.confirmedRow('bulletinStories', story.id)?.d;
      if (!source || source.bulletinId !== bulletin.id || source.montageGraphicText !== text ||
          dataStore.hasPendingWrite('bulletinStories', story.id)) throw new Error('راجع أحدث نص محفوظ في القصة قبل الإرسال.');
      const revision = (existing?.storyCopy?.revision ?? 0) + 1;
      const storyCopy = { storyId: story.id, bulletinId: bulletin.id, revision };
      let request: DeptRequest;
      if (existing) {
        const latest = apiService.getRequests().find(row => row.id === existing.id);
        if (!latest || latest.updatedAt !== existing.updatedAt || dataStore.hasPendingWrite('requests', existing.id)) {
          throw new Error('تغيّر الطلب. راجع آخر حالة قبل تحديث النص.');
        }
        request = apiService.updateRequest(existing.id, { details: text, storyCopy });
      } else {
        if (!resolved || duplicate || (person && !recipients.some(u => u.id === person))) throw new Error('راجع القسم والمستلم أولًا.');
        request = apiService.createRequest({
          id: newId('req'), type, departmentId: resolved.id, stationId, addressedToId: person || undefined,
          title: ('نص الجرافيك · ' + story.slug + ' · ' + bulletin.title).slice(0, 200),
          details: text, storyCopy,
          dueAt: fromLocalInputValue(bulletin.date + 'T' + bulletin.startTime, settings.defaultTimezone) || undefined,
        });
      }
      const result = await dataStore.awaitWrite('requests', request.id);
      if (!result.ok) throw new Error(result.message || 'لم يؤكد الخادم استلام الطلب بعد.');
      setNotice(existing ? 'أُرسل التحديث على الطلب نفسه.' : 'أُرسل الطلب إلى ' + departmentName(request.departmentId, departments));
      setOpen(false); setPerson(''); setDesk('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذّر إرسال النص. راجع حالة الطلب.');
    } finally { pending.current = false; setSending(false); }
  };

  return <div className="mt-2 space-y-2 text-xs text-slate-700">
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={btn} disabled={!text.trim()} onClick={async event => {
        const copied = await copyTextToClipboard(text, event.currentTarget);
        setError(copied ? '' : 'تعذّر النسخ. حدّد نص الجرافيك وانسخه يدويًا.');
        setNotice(copied ? 'نُسخ نص الجرافيك.' : '');
      }}><Copy size={15} aria-hidden /> نسخ النص</button>
      {maySend && current.filter(activeCopy).length < 2 && <button type="button" className={btn} aria-expanded={open}
        disabled={!saved || sending} onClick={() => {
          setType(current.some(r => r.type === 'MONTAGE' && activeCopy(r)) ? 'GRAPHICS' : 'MONTAGE');
          setDesk(''); setPerson(''); setError(''); setNotice(''); setOpen(!open);
        }}><Send size={15} aria-hidden />{open ? 'إلغاء' : 'إرسال إلى…'}</button>}
      {canEdit && text.trim() && !saved && <span>احفظ القصة أولًا لإرسال النص المحفوظ.</span>}
      {canEdit && text.trim() && !maySend && <span>{!stationId ? 'حدّد محطة النشرة قبل إرسال النص.' :
        stationId !== actor.stationId ? 'أرسل من حساب في محطة النشرة.' : 'يتطلب الإرسال صلاحية طلبات الأقسام في محطة النشرة.'}</span>}
    </div>
    {open && maySend && <fieldset className="grid min-w-0 gap-2 rounded-xl border border-slate-200 p-3 sm:grid-cols-3" disabled={sending}>
      <legend className="px-1 font-bold">تسليم نص الشاشة فقط</legend>
      <label className="min-w-0">نوع الطلب<select className={select} value={type} onChange={e => {
        setType(e.target.value as Destination); setDesk(''); setPerson('');
      }}><option value="MONTAGE">مونتاج</option><option value="GRAPHICS">جرافيك</option></select></label>
      <label className="min-w-0">قسم التنفيذ<select className={select} value={resolved?.id ?? ''} onChange={e => {
        setDesk(e.target.value); setPerson('');
      }}>{choices.length !== 1 && <option value="">{choices.length ? 'اختر القسم' : 'لا يوجد قسم متاح'}</option>}
      {choices.map(d => <option key={d.id} value={d.id}>{label(d)}</option>)}</select></label>
      <span className="min-w-0"><UserNameSelect caption="المستلم" className={select} value={person} disabled={!resolved}
        onChange={e => setPerson(e.target.value)}><option value="">طابور القسم</option>
        {recipients.map(u => <option key={u.id} value={u.id}>{u.fullName}</option>)}</UserNameSelect></span>
      <div className="flex flex-wrap items-center gap-2 sm:col-span-3">
        <button type="button" className={primary} disabled={!saved || !resolved || duplicate || !!person && !recipients.some(u => u.id === person)}
          onClick={() => void send()}>إرسال الطلب</button>
        {duplicate ? 'يوجد طلب قائم لهذا الاختصاص. راجعه أدناه.' : 'موعد التسليم حسب موعد النشرة.'}
      </div>
    </fieldset>}
    {current.map(r => {
      const waiting = dataStore.hasPendingWrite('requests', r.id);
      const changed = r.details !== text;
      const peer = r.assigneeId || r.addressedToId;
      return <div key={r.id} className="flex flex-wrap items-center gap-2 border-t border-slate-200 pt-2">
        <span className="font-semibold">{waiting ? 'في انتظار تأكيد الخادم' : copyProgress(r, Date.now())} · نسخة {r.storyCopy?.revision}</span>
        {changed && activeCopy(r) && !waiting && <span className="text-amber-800">النص الحالي مختلف عن المرسل</span>}
        {changed && maySend && r.requesterId === actor.id && (r.status === 'OPEN' || r.status === 'ACCEPTED') &&
          <button type="button" className={primary} disabled={waiting || sending || !saved} onClick={() => void send(r)}>إرسال التحديث</button>}
        <a className={btn} href={'/requests/' + encodeURIComponent(r.id)} rel="noopener noreferrer" target="_blank">
          متابعة الطلب <ArrowUpLeft size={15} aria-hidden /></a>
        {peer && peer !== actor.id && RbacService.canOpenScreen(actor, 'messages') && users.some(u => u.id === peer && u.isActive) &&
          <a className={btn} href={messageThreadPath(dmChannel(actor.id, peer))} rel="noopener noreferrer" target="_blank">
            <MessageCircle size={15} aria-hidden /> مراسلة المنفّذ</a>}
      </div>;
    })}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert" className="font-bold text-red-700">{error}</p>}
  </div>;
}

import { UserNameSelect } from '../common/UserNameSelect';
import { GregorianDateField } from '../common/GregorianDateReadback';
import { createDepartmentLabeler } from '../../services/departmentLabels';
import { newId } from '../../shared/ids';
import React, { useEffect, useState } from 'react';
import { FormPage } from '../common/FormPage';
import { apiService } from '../../services/api';
import { assignmentScope } from '../../shared/assignmentScope';
import { stationsOf } from '../../shared/stations';
import { departmentName, departmentsOf } from '../../shared/departments';
import { requestDepartments, requestRecipientMatches } from '../../shared/requestDestinations';
import { useCollection } from '../../hooks/useCollection';
import { supportTrack } from '../../shared/trackSupport';
import { cardWorkflowTrack } from '../../shared/workflowAccess';
import { supportDestinations } from './supportDestinations';
import { DeptRequest, REQUEST_TYPES, RequestLink, RequestType, requestTypeOf } from '../../shared/production';
import { toLocalInputValue, fromLocalInputValue } from '../../shared/dates';
import { confirmDialog } from '../../services/dialogs';
import { confirmSaved } from '../../services/confirmSave';
import { MediaPicker } from '../media/MediaPicker';
import { MediaEditRanges } from '../media/MediaEditorialPanel';
import { RbacService } from '../../services/rbacService';
import { MessageOriginLabel } from '../messages/MessageOriginLabel';

export interface RequestDraft {
  supportCardId?: string;
  id?: string;
  type?: RequestType;
  title?: string;
  details?: string;
  link?: RequestLink;
  lines?: string[];
  sourceMediaIds?: string[];
  messageOrigin?: DeptRequest['messageOrigin'];
}

interface RequestFormPageProps {
  isOpen: boolean;
  onClose: () => void;
  draft?: RequestDraft;
  onCreated?: (message: string) => void;
  /** An open request its sender is editing (title, details, due date, priority); the type stays fixed. */
  editing?: DeptRequest | null;
}

/** Sends a request to another department (montage, graphics, studio, ...). */
export const RequestFormPage: React.FC<RequestFormPageProps> = ({ isOpen, onClose, draft, onCreated, editing }) => {
  const [requestId, setRequestId] = useState('');
  const [type, setType] = useState<RequestType>('MONTAGE');
  const [destinationStation, setDestinationStation] = useState('');
  const [destinationDepartment, setDestinationDepartment] = useState('');
  const [recipientId, setRecipientId] = useState('');
  const [supportCardId, setSupportCardId] = useState('');
  const [supportManagerId, setSupportManagerId] = useState('');
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');
  const [urgent, setUrgent] = useState(false);
  const [dueAt, setDueAt] = useState('');
  const [lines, setLines] = useState('');
  const [sourceMediaIds, setSourceMediaIds] = useState<string[]>([]);
  const [mediaPicker, setMediaPicker] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setRequestId(draft?.id || newId('req'));
    const actor = apiService.getCurrentUser();
    const availableStations = assignmentScope(actor, apiService.getSettings()).stations;
    setDestinationStation(editing ? editing.stationId || '' : actor.stationId && availableStations.has(actor.stationId) ? actor.stationId : [...availableStations][0] || '');
    setDestinationDepartment(editing?.departmentId || '');
    setRecipientId(editing?.addressedToId || '');
    setSupportCardId(editing?.supportCardId || draft?.supportCardId || '');
    setSupportManagerId(editing?.addressedToId || '');
    if (editing) {
      setType(editing.type);
      setTitle(editing.title || '');
      setDetails(editing.details || '');
      setLines((editing.lines || []).join('\n'));
      setSourceMediaIds(editing.sourceMediaIds || []);
      setUrgent(editing.priority === 'URGENT');
      setDueAt(editing.dueAt ? toLocalInputValue(editing.dueAt) : '');
      setError(null);
      return;
    }
    setType(draft?.type || 'MONTAGE');
    setTitle(draft?.title || '');
    setDetails(draft?.details || '');
    setLines((draft?.lines || []).join('\n'));
    setSourceMediaIds(draft?.sourceMediaIds || []);
    setUrgent(false);
    setDueAt('');
    setError(null);
  }, [isOpen, draft, editing]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);
    if (!track && !editing && (!receivingDepartment || (!destinationStation && stations.length) || (destinationStation && !stationScope.has(destinationStation)))) {
      setError('اختر محطة وقسم تنفيذ متاحين لهذا الطلب.');
      return;
    }
    if (!track && recipientId && recipientId !== editing?.addressedToId && !recipients.some(user => user.id === recipientId)) {
      setError('تغيّرت أهلية المستلم. اختر زميلًا آخر أو أرسل الطلب إلى قائمة القسم.');
      return;
    }
    if (type === 'MONTAGE' && sourceMediaIds.length > 25) { setError('يمكن اختيار 25 ملف مصدر لكل طلب.'); return; }
    if (editing) {
      setSaving(true);
      try {
        const changes = [];
        if (title.trim() !== editing.title.trim()) changes.push(`تغيير العنوان إلى «${title.trim()}».`);
        if (!supportTrack(type) && (editing.addressedToId || '') !== recipientId) {
          const recipient = apiService.getUsers().find(user => user.id === recipientId);
          changes.push(recipient ? `توجيه الطلب إلى «${recipient.fullName}».` : 'إتاحة الطلب للقسم دون مستلم محدد.');
        }
        if (changes.length && !await confirmDialog({ title: 'تأكيد تعديل الطلب', message: changes.join(' '), confirmLabel: 'حفظ التعديل' })) return;
        // updateRequest applies the same rules as the server (only the sender, only while open).
        apiService.updateRequest(editing.id, {
          ...(!supportTrack(type) ? { addressedToId: recipientId || undefined } : {}),
          title: title.trim(),
          details: details.trim(),
          priority: urgent ? 'URGENT' : 'NORMAL',
          dueAt: dueAt ? fromLocalInputValue(dueAt) : undefined,
          ...(type === 'GRAPHICS' ? { lines: lines.split('\n').filter((l) => l.trim()) } : {}),
          ...(type === 'MONTAGE' ? { sourceMediaIds: sourceMediaIds.length ? sourceMediaIds : undefined } : {}),
        });
        if (await confirmSaved('requests', editing.id, 'حُفظت تعديلات الطلب')) {
          onCreated?.('حُفظت تعديلات الطلب');
          onClose();
        } else {
          setError('لم يؤكد الخادم حفظ التعديلات بعد؛ ما كتبته باقٍ هنا.');
        }
      } catch (err: any) {
        setError(err?.message || 'تعذر حفظ تعديلات الطلب');
      } finally {
        setSaving(false);
      }
      return;
    }
    const requiresConfirmation = true;
    if (requiresConfirmation) setSaving(true);
    try {
      const req = apiService.createRequest({
        id: draft?.id || requestId,
        type,
        ...(!track ? { stationId: destinationStation || undefined, departmentId: receivingDepartment, addressedToId: recipientId || undefined } : {}),
        ...(supportTrack(type) ? { supportCardId, addressedToId: supportManagerId } : {}),
        title,
        details,
        priority: urgent ? 'URGENT' : 'NORMAL',
        link: draft?.link,
        lines: type === 'GRAPHICS' ? lines.split('\n') : undefined,
        sourceMediaIds: (type === 'MONTAGE' || supportTrack(type)) && sourceMediaIds.length ? sourceMediaIds : undefined,
        messageOrigin: draft?.messageOrigin,
        dueAt: dueAt ? fromLocalInputValue(dueAt) : undefined,
      });
      if (requiresConfirmation && !(await confirmSaved('requests', req.id))) {
        setError('لم يؤكد الخادم حفظ الطلب بعد.');
        return;
      }
      onCreated?.(supportTrack(type) ? 'أُرسل طلب المساندة إلى مدير الإعداد' : `أُرسل الطلب إلى ${departmentName(req.departmentId)}`);
      onClose();
    } catch (err: any) {
      setError(err?.message || 'تعذر إرسال الطلب');
    } finally {
      setSaving(false);
    }
  };

  const target = requestTypeOf(type);
  const me = apiService.getCurrentUser();
  const track = supportTrack(type);
  const supportCards = isOpen && track && !editing ? apiService.getCards().filter(card => card.status === 'OPEN' &&
    (card.ownerId === me.id || card.createdById === me.id) && cardWorkflowTrack(card) !== track) : [];
  const managers = isOpen && track && !editing ? supportDestinations(me, track, true, me.id) : [];
  const canViewMedia = RbacService.canOpenScreen(me, 'media') && (RbacService.hasPermission(me, 'media.view') || RbacService.hasPermission(me, 'media.upload'));
  const { settings, users } = useCollection(isOpen ? ['settings', 'roles', 'users'] : [], () => ({
    settings: apiService.getSettings(), users: isOpen ? apiService.getUsers() : [],
  }));
  const stationScope = assignmentScope(me, settings).stations;
  const stations = stationsOf(settings);
  const destinationStations = stations.filter(station => stationScope.has(station.id));
  const labelDepartment = createDepartmentLabeler();
  const departments = departmentsOf(settings);
  const destinationDepartments = target && !track ? requestDepartments(target, destinationStation, departments, stations) : [];
  const receivingDepartment = editing?.departmentId || (destinationDepartment
    ? destinationDepartments.find(d => d.id === destinationDepartment)?.id
    : destinationDepartments.length === 1 ? destinationDepartments[0].id : undefined);
  const recipients = !track && receivingDepartment ? users.filter(user =>
    requestRecipientMatches(user, receivingDepartment, destinationStation, departments, settings) &&
    (user.stationId ? stationScope.has(user.stationId) : me.stationScopeIds == null) &&
    RbacService.canOpenScreen(user, 'requests')) : [];
  const cardMedia = track && !editing ? supportCards.find(card => card.id === supportCardId)?.mediaIds : undefined;
  const supportSources = cardMedia?.length && canViewMedia ? apiService.getMedia().filter(asset => !asset.deletedAt &&
    !asset.privateMessageMedia && cardMedia.includes(asset.id)) : [];
  const library = isOpen && type === 'MONTAGE' && canViewMedia ? apiService.getMedia() : [];

  const source = editing?.link || draft?.link;
  return (
    <FormPage isOpen={isOpen} onClose={() => saving ? false : onClose()} title={editing ? 'تعديل الطلب' : 'طلب من قسم'}
      subtitle={source?.kind === 'episode' ? 'مرتبط بحلقة' : source ? `مرتبط بـ: ${source.title}` : undefined} maxWidth="xl">
      <form onSubmit={submit} className="space-y-4 text-xs"><fieldset disabled={saving} className="min-w-0 space-y-4">
        <MessageOriginLabel origin={editing?.messageOrigin || draft?.messageOrigin} />
        <div>
          <span className="block font-bold text-slate-700 mb-1.5">نوع الطلب</span>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2" role="radiogroup" aria-label="نوع الطلب">
            {REQUEST_TYPES.map((t) => (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={type === t.id}
                aria-disabled={!!editing && type !== t.id}
                disabled={!!editing && type !== t.id}
                onClick={() => { if (type !== t.id) { setType(t.id); setDestinationDepartment(''); setSupportManagerId(''); setSupportCardId(''); setSourceMediaIds([]); setRecipientId(''); } }}
                className={`px-2 py-2 rounded-xl border font-bold disabled:opacity-40 disabled:cursor-not-allowed ${type === t.id ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}
              >
                {t.name}
              </button>
            ))}
          </div>
          {editing && !track && <p className="mt-1.5 text-xs text-slate-500">لا يتغير نوع الطلب أو قسم التنفيذ بعد الإرسال.</p>}
        </div>
        {!track && <fieldset disabled={saving} className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2">
          <legend className="px-1 font-bold">جهة التنفيذ</legend>
          <label className="grid min-w-0 gap-1 font-semibold">محطة التنفيذ
            <select aria-label="محطة التنفيذ" className="min-h-11 min-w-0 w-full rounded-lg border bg-white px-2" disabled={!!editing} value={destinationStation}
              onChange={event => { setDestinationStation(event.target.value); setDestinationDepartment(''); setRecipientId(''); }}>
              {!destinationStation && <option value="">{editing ? 'غير محددة · السجلات السابقة' : 'لا توجد محطة متاحة'}</option>}
              {destinationStations.map(station => <option key={station.id} value={station.id}>{station.name}</option>)}
            </select>
          </label>
          {!editing && (destinationDepartments.length > 1 || (!receivingDepartment && destinationDepartments.length > 0)) ? <label className="grid min-w-0 gap-1 font-semibold">القسم المنفذ
            <select aria-label="القسم المنفذ" className="min-h-11 min-w-0 w-full rounded-lg border bg-white px-2" value={receivingDepartment || ''}
              onChange={event => { setDestinationDepartment(event.target.value); setRecipientId(''); }}>
              <option value="">اختر القسم المنفذ</option>
              {destinationDepartments.map(department => <option key={department.id} value={department.id}>{labelDepartment(department)}</option>)}
            </select>
          </label> : receivingDepartment ? <p className="self-center text-sm">القسم المنفذ: {departmentName(receivingDepartment, departments)}</p>
            : <p role="status" className="self-center text-amber-800">لا يوجد قسم متاح لهذا الاختصاص. راجع إعدادات الأقسام أو اختر محطة أخرى.</p>}
          <span className="grid min-w-0 gap-1 font-semibold sm:col-span-2">
            <UserNameSelect caption="المستلم" aria-label="المستلم" disabled={!receivingDepartment} className="min-h-11 min-w-0 w-full rounded-lg border bg-white px-2" value={recipientId} onChange={event => setRecipientId(event.target.value)}>
              <option value="">{receivingDepartment ? 'قائمة القسم · يستلمه أحد الزملاء المخوّلين' : 'اختر القسم أولًا'}</option>
              {recipientId && !recipients.some(user => user.id === recipientId) && <option value={recipientId} disabled>المستلم السابق غير متاح</option>}
              {recipients.map(user => <option key={user.id} value={user.id}>{user.fullName}</option>)}
            </UserNameSelect>
          </span>
          {receivingDepartment && !recipients.length && <p role="status" className="sm:col-span-2 text-slate-600">لا يظهر لك مستلم مؤهل في هذا القسم والمحطة. يمكنك إرسال الطلب إلى قائمة القسم.</p>}
        </fieldset>}
        {track && !editing && <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 font-semibold">التكليف الأصلي
            <select required className="min-h-11 w-full rounded-xl border px-2" value={supportCardId} onChange={e => { setSupportCardId(e.target.value); setSourceMediaIds([]); }}>
              <option value="">{supportCards.length ? 'اختر تكليفاً' : 'لا توجد تكليفات مفتوحة باسمك في المسار الآخر'}</option>
              {supportCards.map(card => <option key={card.id} value={card.id}>{card.title}</option>)}
            </select>
          </label>
          <span className="grid gap-1 font-semibold">
            <UserNameSelect caption="مدير إعداد المسار المستلم" required className="min-h-11 w-full rounded-xl border px-2" value={supportManagerId} onChange={e => setSupportManagerId(e.target.value)}>
              <option value="">{managers.length ? 'اختر مدير الإعداد' : 'لا يوجد مدير متاح لهذا المسار ضمن محطاتك'}</option>
              {managers.map(user => <option key={user.id} value={user.id}>{user.fullName}</option>)}
            </UserNameSelect>
          </span>
          {supportSources.length > 0 && <fieldset className="sm:col-span-2"><legend className="font-semibold">مواد التكليف المطلوبة للمساندة</legend>
            {supportSources.map(asset => <label key={asset.id} className="flex min-h-10 items-center gap-2">
              <input type="checkbox" checked={sourceMediaIds.includes(asset.id)} disabled={sourceMediaIds.length >= 25 && !sourceMediaIds.includes(asset.id)}
                onChange={e => setSourceMediaIds(ids => e.target.checked ? [...ids, asset.id] : ids.filter(id => id !== asset.id))} />
              {asset.title || asset.fileName}
            </label>)}
          </fieldset>}
        </div>}

        <div>
          <label htmlFor="request-title" className="block font-bold text-slate-700 mb-1">العنوان *</label>
          <input maxLength={200} id="request-title" data-autofocus value={title} onChange={(e) => setTitle(e.target.value)} required placeholder="مثال: مونتاج تقرير القمة بمدة دقيقتين" className="w-full px-3 py-2 border border-slate-300 rounded-xl" />
        </div>

        <div>
          <label htmlFor="request-details" className="block font-bold text-slate-700 mb-1">التفاصيل</label>
          <textarea maxLength={8000} id="request-details" rows={4} value={details} onChange={(e) => setDetails(e.target.value)} placeholder="ما المطلوب تحديداً؟ المدة، المواد الخام، الملاحظات..." className="w-full px-3 py-2 border border-slate-300 rounded-xl" />
        </div>

        {type === 'GRAPHICS' && (
          <div>
            <label htmlFor="request-lines" className="block font-bold text-slate-700 mb-1">نصوص الشارات (سطر لكل شارة)</label>
            <textarea id="request-lines" rows={4} value={lines} onChange={(e) => setLines(e.target.value)} placeholder={'د. خالد الشمري — خبير اقتصادي\nعاجل: ...'} className="w-full px-3 py-2 border border-slate-300 rounded-xl" />
          </div>
        )}

        {type === 'MONTAGE' && canViewMedia && <section className="space-y-2" aria-label="ملفات مصدر المونتاج">
          <h3 className="font-bold text-slate-700">ملفات المصدر وعلامات المونتاج</h3>
          {sourceMediaIds.map(id => {
            const asset = library.find(item => item.id === id);
            return <div key={id} className="p-2 border border-slate-200 rounded-lg">
              <p className="font-bold [overflow-wrap:anywhere]">{asset?.title || asset?.fileName || 'مادة غير متاحة'}</p>
              <MediaEditRanges ranges={asset?.editRanges} />
            </div>;
          })}
          <button type="button" className="min-h-10 px-3 rounded-lg border border-slate-300 font-bold text-blue-700" onClick={() => setMediaPicker(true)}>اختيار ملفات المصدر</button>
        </section>}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="request-due" className="block font-bold text-slate-700 mb-1">مطلوب قبل</label>
            <GregorianDateField id="request-due" type="datetime-local" value={dueAt} min={editing ? undefined : toLocalInputValue()} onChange={(e) => setDueAt(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-xl" />
          </div>
          <label className="flex items-center gap-2 mt-6 font-bold text-slate-700">
            <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} />
            طلب عاجل
          </label>
        </div>

        {error && <p role="alert" className="p-2 rounded-lg bg-rose-50 text-rose-700 font-bold">{error}</p>}
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
          <button type="button" onClick={onClose} className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-xl">
            إلغاء
          </button>
          <button type="submit" disabled={saving || (!track && !editing && !receivingDepartment)} className="px-5 py-2 font-bold bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white rounded-xl">
            {saving ? 'جارٍ الحفظ...' : editing ? 'حفظ التعديلات' : 'إرسال الطلب'}
          </button>
        </div>
      </fieldset></form>
      {type === 'MONTAGE' && canViewMedia && <MediaPicker isOpen={isOpen && mediaPicker} onClose={() => setMediaPicker(false)} selectedIds={sourceMediaIds}
        onPick={setSourceMediaIds} montageSource canUpload={false} />}
    </FormPage>
  );
};

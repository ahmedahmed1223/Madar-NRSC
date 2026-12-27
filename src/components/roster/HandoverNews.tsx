import { GregorianDateField } from '../common/GregorianDateReadback';
import { useState } from 'react';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { normalizeSearchText } from '../../shared/arabicSearch';
import { fromLocalInputValue, stationTimeZone } from '../../shared/dates';
import { stationWall } from '../../shared/stationTime';
import { canAssignDesk, deskOpen, NEWS_STATUS_LABELS } from '../../shared/newsWorkflow';
import { HANDOVER_REFERENCE_LIMIT, type HandoverReference, type HandoverRow } from '../../shared/shiftHandovers';
import type { User } from '../../types';

const control = 'min-h-11 min-w-0 max-w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900';
const action = 'min-h-11 rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-800 disabled:opacity-50';
const zone = () => stationTimeZone(apiService.getSettings().defaultTimezone) ?? 'UTC';
const inputDate = (value?: string) => {
  if (!value) return '';
  const wall = stationWall(Date.parse(value), zone());
  return wall.date + 'T' + wall.clock.slice(0, 5);
};

export function OpenNewsPicker({ user, references, onAdd }: {
  user: User; references: HandoverReference[]; onAdd: (items: HandoverReference[]) => void;
}) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [offer, setOffer] = useState(false);
  const [limit, setLimit] = useState(40);
  const can = (code: string) => RbacService.hasPermission(user, code);
  if (!can('news.view')) return null;
  const existing = new Set(references.filter(ref => ref.collection === 'news').map(ref => ref.id));
  const open = apiService.getNews().filter(row => deskOpen(row) && !existing.has(row.id));
  const needle = normalizeSearchText(query);
  const matches = open.filter(row => !needle || normalizeSearchText([row.title, row.authorName, row.deskAssignment?.userName,
    NEWS_STATUS_LABELS[row.status]].join(' ')).includes(needle));
  const chosen = open.filter(row => selected.includes(row.id));
  const remaining = HANDOVER_REFERENCE_LIMIT - references.length;
  const canOffer = can('news.edit_any') || can('news.approve');
  return <details className="rounded-lg border border-slate-200 p-3 text-sm">
    <summary className="min-h-11 cursor-pointer py-3 font-bold">اختيار أخبار مفتوحة ({open.length})</summary>
    <input className={control + ' w-full'} type="search" aria-label="بحث في الأخبار المفتوحة" placeholder="العنوان أو المسؤول أو الحالة"
      value={query} onChange={event => { setQuery(event.target.value); setLimit(40); }} />
    <div className="my-2 flex flex-wrap items-center gap-2">
      <button type="button" className={action} disabled={!matches.length || chosen.length >= remaining} onClick={() =>
        setSelected([...new Set([...chosen.map(row => row.id), ...matches.map(row => row.id)])].slice(0, remaining))}>
        تحديد النتائج حتى {remaining} مرجعًا</button>
      <button type="button" className={action} disabled={!selected.length} onClick={() => setSelected([])}>مسح التحديد</button>
    </div>
    <div className="max-h-64 overflow-y-auto">
      {matches.slice(0, limit).map(row => <label key={row.id} className="flex min-h-11 items-center gap-2 border-b border-slate-200 py-2">
        <input type="checkbox" checked={selected.includes(row.id)} disabled={chosen.length >= remaining && !selected.includes(row.id)}
          onChange={e => setSelected(e.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id))} />
        <span className="min-w-0 break-words">{row.title}<small className="block text-slate-600">{NEWS_STATUS_LABELS[row.status]} · {row.deskAssignment?.userName || row.authorName}</small></span>
      </label>)}
      {matches.length > limit && <button type="button" className={action} onClick={() => setLimit(limit + 40)}>عرض المزيد</button>}
      {!matches.length && <p>لم نجد أخبارًا مفتوحة مطابقة.</p>}
    </div>
    {canOffer && <label className="flex min-h-11 items-center gap-2">
      <input type="checkbox" checked={offer} onChange={event => setOffer(event.target.checked)} />
      عرض مسؤولية تحرير المحدّد على الوردية التالية عند نشر التسليم
    </label>}
    <button type="button" disabled={!chosen.length || chosen.length > remaining} className={action} onClick={() => {
      onAdd(chosen.map(row => ({ id: row.id, collection: 'news', note: '', ...(offer && canAssignDesk(can, row) && { offerNews: true }) })));
      setSelected([]); setOffer(false);
    }}>إضافة الأخبار المحددة ({chosen.length})</button>
  </details>;
}

export function NewsReferenceFields({ user, item, onChange }: { user: User; item: HandoverReference; onChange: (item: HandoverReference) => void }) {
  const news = apiService.getNewsById(item.id);
  return <div className="flex flex-wrap items-center gap-2 text-sm">
    {(item.offerNews || (news && canAssignDesk(code => RbacService.hasPermission(user, code), news))) &&
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={!!item.offerNews} onChange={event => onChange({ ...item, offerNews: event.target.checked || undefined })} />
        عرض مسؤولية التحرير على الوردية التالية
      </label>}
    <label className="grid min-w-0 gap-1">الموعد النهائي ({zone()})
      <GregorianDateField className={control} type="datetime-local" value={inputDate(item.dueAt)}
        onChange={event => onChange({ ...item, dueAt: fromLocalInputValue(event.target.value, zone()) || undefined })} />
    </label>
  </div>;
}

export type NewsSelection = { id: string; version: number }[];
export function HandoverNewsReview({ row, disabled, onAccept, onNavigate }: {
  row: HandoverRow; disabled: boolean; onAccept: (items: NewsSelection) => void; onNavigate: (url: string) => void;
}) {
  const [selected, setSelected] = useState<NewsSelection>([]);
  const news = row.d.references.flatMap(ref => ref.available && ref.newsState ? [{ ...ref, state: ref.newsState }] : []);
  if (!news.length) return null;
  const eligible = news.filter(ref => ref.state.canAccept);
  const waiting = news.filter(ref => ref.offerNews && !ref.state.atPublication.acceptance);
  const due = waiting.filter(ref => ref.dueAt && Date.parse(ref.dueAt) <= Date.now() + 30 * 60000);
  const alternatives = row.recipients.filter(recipient => recipient.userId !== row.d.authorId);
  const chosen = selected.filter(item => eligible.some(ref => ref.id === item.id && item.version === ref.state.current.version));
  return <section aria-label="أخبار تسليم الوردية" className="space-y-2 text-sm">
    <h3 className="font-bold">أخبار الوردية ({news.length})</h3>
    {!!waiting.length && <p className="font-semibold text-amber-800">بانتظار قبول التحرير {waiting.length} · مستحقة خلال نصف ساعة أو متأخرة {due.length}. تبقى المسؤولية للمحرر الحالي حتى القبول.</p>}
    {!!waiting.length && <p>للتنسيق مع بديل من الوردية المستلمة · {alternatives.map(recipient => recipient.userName).join('، ') || 'لا يظهر مستلم في نطاقك'}. قبول الخبر متاح للمخوّلين فقط.</p>}
    {news.some(ref => ref.offerNews) && <p>تأكيد استلام الوردية لا ينقل مسؤولية التحرير. يستطيع المحرر المخوّل اختيار أخباره خلال ورديته.</p>}
    {eligible.length > 0 && <div className="flex flex-wrap items-center gap-2">
      <button type="button" disabled={disabled} className={action} onClick={() =>
        setSelected(chosen.length === eligible.length ? [] : eligible.map(ref => ({ id: ref.id, version: ref.state.current.version })))}>
        {chosen.length === eligible.length ? 'إلغاء تحديد الأخبار' : 'تحديد المتاح للاستلام'}</button>
      <button type="button" className="min-h-11 rounded-lg bg-blue-700 px-3 py-2 font-bold text-white disabled:opacity-50"
        disabled={disabled || !chosen.length} onClick={() => onAccept(chosen)}>قبول مسؤولية التحرير ({chosen.length})</button>
    </div>}
    <ul className="divide-y divide-slate-200">
      {news.map(({ id, title, note, dueAt, state: { current, atPublication: before, changes, canAccept } }) =>
        <li className="space-y-1 break-words py-2" key={id}>
          <div className="flex min-h-11 items-center gap-2">
            {canAccept && <input type="checkbox" disabled={disabled} aria-label={'قبول تحرير ' + title}
              checked={chosen.some(item => item.id === id)} onChange={event => setSelected(event.target.checked ?
                [...chosen, { id, version: current.version }] : chosen.filter(item => item.id !== id))} />}
            <button type="button" className="min-h-11 text-right font-bold text-blue-700" onClick={() => onNavigate('/news/' + encodeURIComponent(id))}>{title}</button>
          </div>
          <p>عند التسليم · {NEWS_STATUS_LABELS[before.status]} · {before.ownerName || 'غير محدد'}</p>
          <p>الآن · {NEWS_STATUS_LABELS[current.status]} · {current.ownerName || 'غير محدد'}</p>
          {changes.length > 0 && <p>تغيّر منذ التسليم · {changes.join('، ')}</p>}
          {note && <p className="whitespace-pre-wrap">{note}</p>}
          {dueAt && <p>الموعد النهائي · {new Date(dueAt).toLocaleString('ar', { timeZone: zone() })} ({zone()})</p>}
          {before.acceptance && <p className="font-semibold text-emerald-700">قبِل التحرير {before.acceptance.userName} · {new Date(before.acceptance.acceptedAt).toLocaleString('ar', { timeZone: zone() })}</p>}
        </li>)}
    </ul>
  </section>;
}

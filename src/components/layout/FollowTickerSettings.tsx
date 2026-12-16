import { useState } from 'react';
import { ArrowUpLeft, Check, RotateCcw, Search } from 'lucide-react';
import { defaultTickerPreferences, type TickerPreferences } from '../../shared/followTicker';
import { matchesQuery } from '../../shared/search';
import { Modal } from '../common/Modal';
import { ShowMore, useIncremental } from '../common/ShowMore';

interface FollowTickerSettingsProps {
  value: TickerPreferences;
  sources: { id: string; name: string }[];
  onSave: (next: TickerPreferences) => void;
  onLimitChange: (limit: number) => void;
  onClose: () => void;
  onManageNotices?: () => void;
  onManageSources?: () => void;
}

const categories = [
  ['breaking', 'العواجل'],
  ['notices', 'التنويهات'],
  ['automations', 'تنبيهات الأتمتة'],
  ['focus', 'المحددات النشطة'],
  ['sources', 'عناوين المصادر'],
] as const;

const field = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600';
const choice = 'flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg px-1.5 hover:bg-slate-50';
const check = 'size-5 shrink-0 cursor-pointer accent-blue-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';
const link = 'inline-flex min-h-11 items-center justify-center gap-1 rounded-lg px-2 text-sm font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-600';

export function FollowTickerSettings({ value, sources, onSave, onClose, onLimitChange, onManageNotices, onManageSources }: FollowTickerSettingsProps) {
  const [originalLimit] = useState(value.limit);
  const [draft, setDraft] = useState(value);
  const [query, setQuery] = useState('');
  const muted = new Set(draft.mutedSources);
  const filtered = sources.filter(source => matchesQuery(query, source.name));
  const page = useIncremental(filtered, 30, query);
  const enabledCount = sources.filter(source => !muted.has(source.id)).length;

  function selectSource(id: string, enabled: boolean) {
    const next = new Set(draft.mutedSources);
    if (enabled) next.delete(id);
    else next.add(id);
    setDraft({ ...draft, mutedSources: [...next] });
  }

  return <Modal isOpen onClose={onClose} title="إعدادات شريط المتابعة" maxWidth="xl"
    subtitle="هذه التفضيلات تخص شريطك داخل مدار ولا تؤثر في البث.">
    <div dir="rtl" className="min-w-0 space-y-3 text-sm text-slate-800">
      <label className={choice + ' font-bold text-slate-900'}>
        <input type="checkbox" className={check} checked={draft.enabled}
          onChange={event => setDraft({ ...draft, enabled: event.target.checked })} />
        إظهار شريط المتابعة
      </label>
      <fieldset disabled={!draft.enabled} className="min-w-0 space-y-3 disabled:opacity-60">
        <legend className="text-sm font-bold text-slate-900">ما يظهر في الشريط</legend>
        <div className="grid min-w-0 grid-cols-2 gap-x-2">
          {categories.map(([key, title]) => <label className={choice} key={key}>
            <input className={check} type="checkbox" checked={draft[key]}
              onChange={event => setDraft({ ...draft, [key]: event.target.checked })} />
            {title}
          </label>)}
        </div>
        <div className="grid min-w-0 grid-cols-2 items-end gap-3 border-t border-slate-200 pt-3">
          <label className="grid min-w-0 gap-1 font-medium">عدد العناوين من كل مصدر
            <select className={field} value={draft.limit} disabled={!draft.sources}
              onChange={event => {
                const limit = Number(event.target.value);
                setDraft({ ...draft, limit });
                onLimitChange(limit);
              }}>
              {[1, 3, 5, 10].map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <label className="grid min-w-0 gap-1 font-medium">مدة عرض العنوان
            <select className={field} value={draft.seconds}
              onChange={event => setDraft({ ...draft, seconds: Number(event.target.value) })}>
              {[4, 8, 15, 30].map(n => <option key={n} value={n}>{n} {n < 10 ? 'ثوانٍ' : 'ثانية'}</option>)}
            </select>
          </label>
        </div>
        {draft.sources && <p className="text-xs text-slate-600">يُحفظ العدد فورًا على هذا الجهاز. يعرض الشريط حتى {value.limit} من أحدث العناوين المتاحة لكل مصدر.</p>}
        {draft.sources && <fieldset className="min-w-0 space-y-2">
          <legend className="font-bold text-slate-900">المصادر المعروضة</legend>
          {sources.length ? <>
            <div className="relative">
              <Search size={17} aria-hidden className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <input type="search" aria-label="البحث في مصادر الشريط" placeholder="ابحث باسم المصدر"
                className={field + ' ps-10'} value={query} onChange={event => setQuery(event.target.value)} />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-2">
              <span role="status" className="text-xs text-slate-600">المحدد {enabledCount} من {sources.length}</span>
              {enabledCount !== sources.length && <button type="button" className={link} onClick={() =>
                setDraft({ ...draft, mutedSources: [] })}>إظهار كل المصادر</button>}
            </div>
            <div className="max-h-48 min-w-0 overflow-y-auto overscroll-contain rounded-lg border border-slate-200 px-1">
              {page.visible.map(source => <label key={source.id} className={choice}>
                <input type="checkbox" className={check} checked={!muted.has(source.id)}
                  onChange={event => selectSource(source.id, event.target.checked)} />
                <bdi className="min-w-0 [overflow-wrap:anywhere]">{source.name}</bdi>
              </label>)}
              {!filtered.length && <p role="status" className="p-3 text-slate-600">لا توجد مصادر تطابق البحث.</p>}
              <ShowMore remaining={page.remaining} onMore={page.showMore} noun="مصدر" />
            </div>
          </> : <p className="text-slate-600">لا توجد مصادر متاحة حاليًا.</p>}
        </fieldset>}
      </fieldset>
        {draft.enabled && !draft.breaking && !draft.notices && !draft.automations && !draft.focus && (!draft.sources || !enabledCount) &&
        <p role="status" className="text-xs text-amber-800">لا يوجد محتوى محدّد للعرض. اختر نوعًا أو مصدرًا لإظهار العناوين.</p>}
      {(onManageNotices || onManageSources) && <div className="flex flex-wrap gap-x-2">
        {onManageNotices && <button type="button" className={link} onClick={onManageNotices}>إدارة التنويهات <ArrowUpLeft size={15} aria-hidden /></button>}
        {onManageSources && <button type="button" className={link} onClick={onManageSources}>إدارة المصادر <ArrowUpLeft size={15} aria-hidden /></button>}
      </div>}
      <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3">
        <button type="button" className={link + ' me-auto'} onClick={() => {
          setDraft(defaultTickerPreferences);
          setQuery('');
        }}><RotateCcw size={15} aria-hidden /> استعادة الافتراضي</button>
        <div className="flex grow flex-wrap justify-end gap-2">
          <button type="button" onClick={() => {
            if (value.limit !== originalLimit) onLimitChange(originalLimit);
            onClose();
          }} className="min-h-11 rounded-lg border border-slate-300 px-3 font-semibold hover:bg-slate-50">إلغاء</button>
          <button type="button" onClick={() => onSave(draft)}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-blue-600 px-3 font-bold text-white hover:bg-blue-700">
            <Check size={16} aria-hidden /> حفظ التفضيلات
          </button>
        </div>
      </div>
    </div>
  </Modal>;
}

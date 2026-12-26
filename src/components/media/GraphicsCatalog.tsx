import { useEffect, useState } from 'react';
import { Archive, Copy, RotateCcw, Star, Tag, Trash2 } from 'lucide-react';
import { confirmDialog, promptDialog } from '../../services/dialogs';
import type { GraphicsChange, GraphicsListQuery, GraphicsPage, GraphicsDraftSummary, GraphicsLibraryItem } from '../../services/graphicsStudioDraftsApi';

const control = 'min-h-11 min-w-0 max-w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900';
export const draftStates = { draft: 'مسودة', review: 'بانتظار المراجعة', approved: 'معتمد', returned: 'يحتاج تعديلات' };
export const formatGraphicsDate = (date: string) => date ? new Date(date).toLocaleDateString('ar') : '';
export const graphicCategories = ['عاجل', 'تعريف ضيف', 'تعريف مراسل', 'الموقع الجغرافي', 'اتصال هاتفي',
  'عنوان تقرير', 'عنوان رئيسي', 'اقتباس', 'إحصائيات', 'خرائط', 'شاشة كاملة', 'شاشتان أو أكثر',
  'نتائج واستطلاعات', 'افتتاحية برنامج', 'فواصل', 'شعارات وبث مباشر', 'الطقس', 'شريط الأخبار'];

export function GraphicsFilters({ page, query, setQuery, drafts, action, busy }: {
  page?: GraphicsPage<unknown>; query: GraphicsListQuery; setQuery: (q: GraphicsListQuery) => void;
  drafts?: boolean; action: string; busy: boolean;
}) {
  const title = drafts ? 'المسودات' : 'القوالب المعتمدة';
  const [text, setText] = useState(query.q ?? '');
  useEffect(() => { setText(query.q ?? ''); }, [query.q]);
  useEffect(() => {
    if (busy || text === (query.q ?? '')) return;
    const timer = window.setTimeout(() => setQuery({ ...query, page: 1, q: text }), 300);
    return () => window.clearTimeout(timer);
  }, [query, text, setQuery, busy]);
  const change = (patch: Partial<GraphicsListQuery>) => setQuery({ ...query, page: 1, ...patch });
  const current = page?.page ?? query.page;
  const total = page?.total ?? page?.items.length ?? 0;
  const pages = Math.ceil(total / (page?.pageSize ?? 12));
  return <div className="flex flex-wrap items-center gap-2">
    <input className={control + ' w-full flex-auto sm:w-52 sm:max-w-md'} type="search" maxLength={160}
      aria-label={'البحث في ' + title} placeholder={drafts ? 'ابحث باسم المسودة أو تصنيفها' : 'ابحث باسم القالب أو المعتمد أو التصنيف'}
      disabled={busy} value={text} onChange={e => setText(e.target.value)} />
    <select className={control} aria-label={'مجلد ' + title} disabled={busy} value={query.folder ?? 'active'}
      onChange={e => change({ folder: e.target.value as GraphicsListQuery['folder'], category: undefined })}>
      <option value="active">{drafts ? 'المسودات النشطة' : 'القوالب المتاحة'}</option>
      <option value="archive">الأرشيف</option>
      {drafts && <option value="trash">سلة المحذوفات</option>}
    </select>
    {drafts && <select className={control} aria-label="حالة المسودة" disabled={busy} value={query.status ?? ''}
      onChange={e => change({ status: e.target.value as GraphicsListQuery['status'] })}>
      <option value="">جميع الحالات</option>
      {Object.entries(draftStates).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
    </select>}
    <select className={control} aria-label={'تصنيف ' + title} disabled={busy} value={query.category ?? ''}
      onChange={e => change({ category: e.target.value })}>
      <option value="">كل التصنيفات</option>
      {[...new Set([...(page?.categories ?? []), ...graphicCategories, ...(query.category ? [query.category] : [])])]
        .map(category => <option key={category}>{category}</option>)}
    </select>
    <button type="button" className={action + ' gap-1 aria-pressed:bg-amber-50'} disabled={busy} aria-pressed={!!query.favorite}
      onClick={() => change({ favorite: !query.favorite })}><Star size={16} aria-hidden="true" /> المفضلة</button>
    <span className="text-xs text-slate-600" aria-live="polite">{total} نتيجة</span>
    {pages > 1 && <nav aria-label={'صفحات ' + title} className="flex items-center gap-2 text-sm">
      <button className={action} type="button" disabled={busy || current <= 1} onClick={() => setQuery({ ...query, page: current - 1 })}>السابق</button>
      <span>{current} من {pages}</span>
      <button className={action} type="button" disabled={busy || current >= pages} onClick={() => setQuery({ ...query, page: current + 1 })}>التالي</button>
    </nav>}
  </div>;
}

export function GraphicsActions({ item, busy, canManage, onChange, action }: {
  item: GraphicsDraftSummary | GraphicsLibraryItem; busy: boolean; canManage: boolean;
  onChange: (change: GraphicsChange) => void; action: string;
}) {
  const draft = 'state' in item;
  const active = (item.folder ?? 'active') === 'active';
  const label = item.favorite ? 'إزالة من المفضلة' : 'إضافة إلى المفضلة';
  const button = action + ' gap-1';
  const icon = { size: 16, 'aria-hidden': true } as const;
  async function categorize() {
    const category = await promptDialog({ title: 'تصنيف «' + item.name + '»', label: 'التصنيف',
      message: 'أدخل حتى ٦٠ حرفًا أو اترك الحقل فارغًا لإزالة التصنيف.', defaultValue: item.category, confirmLabel: 'حفظ التصنيف' });
    if (category !== null) onChange({ action: 'categorize', category: category.trim() });
  }
  async function move(operation: 'archive' | 'trash') {
    const trash = operation === 'trash';
    if (await confirmDialog({ title: (trash ? 'نقل إلى السلة' : 'أرشفة') + ' · ' + item.name,
      message: draft ? 'يمكنك استعادة المسودة لاحقًا. تبقى المراجعات المرسلة والمعتمدة كما هي.'
        : 'لن تظهر هذه المراجعة في خيارات القوالب الجديدة. تبقى المراجع المثبّتة في المواد متاحة.',
      confirmLabel: trash ? 'نقل إلى السلة' : 'أرشفة', danger: trash, focusCancel: true })) onChange({ action: operation });
  }
  return <div className="flex flex-wrap items-center gap-1">
    <button type="button" className={button} disabled={busy} aria-label={label + ' · ' + item.name} title={label}
      aria-pressed={!!item.favorite} onClick={() => onChange({ action: 'favorite', favorite: !item.favorite })}>
      <Star {...icon} className={item.favorite ? 'fill-amber-400 text-amber-700' : ''} /></button>
    {canManage && <>
      <label className={button}><Tag {...icon} />
        <select className="min-w-0 max-w-32 bg-transparent" aria-label={'تصنيف · ' + item.name} disabled={busy} value=""
          onChange={e => {
            if (e.target.value === 'custom') void categorize();
            else onChange({ action: 'categorize', category: e.target.value === 'clear' ? '' : e.target.value });
          }}>
          <option value="" disabled>تصنيف</option>
          {graphicCategories.map(category => <option key={category}>{category}</option>)}
          <option value="custom">تصنيف خاص…</option>
          {item.category && <option value="clear">إزالة التصنيف</option>}
        </select>
      </label>
      {draft && active && <button type="button" className={button} disabled={busy}
        onClick={() => onChange({ action: 'duplicate' })}><Copy {...icon} />تكرار</button>}
      {active ? <button type="button" className={button} disabled={busy} onClick={() => void move('archive')}><Archive {...icon} />أرشفة</button>
        : <button type="button" className={button} disabled={busy} onClick={() => onChange({ action: 'restore' })}><RotateCcw {...icon} />استعادة</button>}
      {draft && item.folder !== 'trash' && <button type="button" className={button} disabled={busy}
        onClick={() => void move('trash')}><Trash2 {...icon} />نقل إلى السلة</button>}
    </>}
  </div>;
}

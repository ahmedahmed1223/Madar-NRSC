import type { NewsItem } from '../../types';

type Attribution = Pick<NewsItem, 'categoryName' | 'sourceName' | 'categoryId' | 'sourceId'>;

export function attributionIncomplete(item: Partial<Attribution>) {
  return !item.sourceId || !item.sourceName?.trim() || !item.categoryId || !item.categoryName?.trim();
}

export function NewsAttribution({ item }: { item: Partial<Attribution> }) {
  return <section aria-label="بيانات الخبر قبل القرار"
    className="space-y-1 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs leading-5 text-slate-800 [overflow-wrap:anywhere]">
    <p>المصدر · <strong>{item.sourceName?.trim() || 'غير محدّد'}</strong></p>
    <p>التصنيف · <strong>{item.categoryName?.trim() || 'غير محدّد'}</strong></p>
    {attributionIncomplete(item) && <p className="font-semibold text-amber-800">بيانات الخبر غير مكتملة. راجعها قبل تأكيد القرار.</p>}
  </section>;
}

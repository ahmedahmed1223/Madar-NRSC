import React from 'react';
import { Filter, RotateCcw } from 'lucide-react';
import { GregorianDateReadback } from '../common/GregorianDateReadback';
import type { Category, NewsSource } from '../../types';
import { NEWS_COLUMNS, isNewsListDensity, type NewsColumn, type NewsListDensity, type NewsListPreferences } from '../../shared/newsListPreferences';

type CategoryOption = { category: Category; path: string; depth: number };

interface NewsListFilterControlsProps {
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  activeFilterCount: number;
  authors: { id: string; name: string }[];
  authorId: string;
  onAuthorChange: (id: string) => void;
  fromDate: string;
  toDate: string;
  onFromDateChange: (date: string) => void;
  onToDateChange: (date: string) => void;
  categoryOptions: CategoryOption[];
  selectedCategory: string;
  onCategoryChange: (id: string) => void;
  sources: NewsSource[];
  selectedSource: string;
  onSourceChange: (id: string) => void;
  selectedPriority: string;
  onPriorityChange: (priority: string) => void;
  preferences: NewsListPreferences;
  onPageSizeChange: (size: number) => void;
  onDensityChange: (density: NewsListDensity) => void;
  onColumnChange: (column: NewsColumn, checked: boolean) => void;
  onResetPreferences: () => void;
}

export const newsPriorityFilterOptions = [
  { value: 'CRITICAL', label: 'عاجل وفوري' }, { value: 'URGENT', label: 'عاجل جداً' },
  { value: 'HIGH', label: 'أولوية عالية' }, { value: 'MEDIUM', label: 'متوسط' },
  { value: 'NORMAL', label: 'عادي' }, { value: 'LOW', label: 'منخفض' },
] as const;

const columnLabels: Record<NewsColumn, string> = {
  category: 'القسم',
  priority: 'الأولوية',
  author: 'المصدر والمحرر',
  updatedAt: 'آخر تحديث',
};

export const NewsListFilterControls: React.FC<NewsListFilterControlsProps> = ({
  expanded, onExpandedChange, activeFilterCount, authors, authorId, onAuthorChange,
  fromDate, toDate, onFromDateChange, onToDateChange, categoryOptions,
  selectedCategory, onCategoryChange, sources, selectedSource, onSourceChange,
  selectedPriority, onPriorityChange, preferences, onPageSizeChange,
  onColumnChange, onDensityChange, onResetPreferences,
}) => {
  return (
  <>
    <button type="button" aria-expanded={expanded} aria-controls="news-advanced-filters" onClick={() => onExpandedChange(!expanded)} className={`min-h-11 px-2 sm:px-3 inline-flex items-center gap-1.5 border rounded-lg text-xs font-semibold ${expanded || activeFilterCount ? 'border-blue-300 bg-blue-50 text-blue-800' : 'border-slate-300 bg-white text-slate-700'}`}><Filter className="w-4 h-4" aria-hidden="true" />الفلاتر{activeFilterCount ? <span className="min-w-5 px-1.5 rounded-full bg-blue-600 text-white text-2xs font-bold tabular-nums leading-5">{activeFilterCount}</span> : null}</button>
    <div id="news-advanced-filters" className={`${expanded ? 'flex' : 'hidden'} order-last basis-full flex-wrap items-end gap-3 p-3 rounded-lg border border-slate-200 bg-slate-50`}>
      <label className="min-h-11 flex items-center gap-2 text-xs text-slate-700">الكاتب:
        <select aria-label="الكاتب:" value={authorId} onChange={e => onAuthorChange(e.target.value)} className="min-h-11 max-w-44 px-2 border border-slate-300 rounded-lg bg-white">
          <option value="ALL">جميع الكتّاب</option>
          {authors.map(author => <option key={author.id} value={author.id}>{author.name}</option>)}
        </select>
      </label>
      <label className="min-h-11 flex max-w-full min-w-0 items-start gap-2 text-xs text-slate-700">
        <span className="min-h-11 inline-flex items-center shrink-0">من تاريخ:</span>
        <span className="grid min-w-0 gap-1">
          <input aria-label="من تاريخ:" aria-describedby="news-from-date-readback" type="date" value={fromDate} max={toDate || undefined} onChange={e => onFromDateChange(e.target.value)} className="min-h-11 min-w-0 w-36 max-w-full px-2 border border-slate-300 rounded-lg bg-white" />
          <GregorianDateReadback id="news-from-date-readback" value={fromDate} />
        </span>
      </label>
      <label className="min-h-11 flex max-w-full min-w-0 items-start gap-2 text-xs text-slate-700">
        <span className="min-h-11 inline-flex items-center shrink-0">إلى تاريخ:</span>
        <span className="grid min-w-0 gap-1">
          <input aria-label="إلى تاريخ:" aria-describedby="news-to-date-readback" type="date" value={toDate} min={fromDate || undefined} onChange={e => onToDateChange(e.target.value)} className="min-h-11 min-w-0 w-36 max-w-full px-2 border border-slate-300 rounded-lg bg-white" />
          <GregorianDateReadback id="news-to-date-readback" value={toDate} />
        </span>
      </label>
      <div className="flex items-center gap-1.5 text-xs text-slate-600">
        <Filter className="w-3.5 h-3.5 text-slate-500" />
        <label htmlFor="news-list-category-select">القسم:</label>
        <select id="news-list-category-select" value={selectedCategory} onChange={e => onCategoryChange(e.target.value)} className="min-h-11 max-w-48 px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 font-medium transition-all">
          <option value="ALL">جميع الأقسام</option>
          {categoryOptions.map(({ category, path }) => <option key={category.id} value={category.id}>{path}</option>)}
        </select>
      </div>
      {sources.length > 0 && <div className="flex items-center gap-1.5 text-xs text-slate-600">
        <label htmlFor="news-list-source-select">المصدر:</label>
        <select id="news-list-source-select" value={selectedSource} onChange={e => onSourceChange(e.target.value)} className="min-h-11 max-w-48 px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white text-slate-800">
          <option value="ALL">جميع المصادر</option>
          {sources.map(src => <option key={src.id} value={src.id}>{src.name}</option>)}
        </select>
      </div>}
      <div className="flex items-center gap-1.5 text-xs text-slate-600">
        <label htmlFor="news-list-priority-select">الأولوية:</label>
        <select id="news-list-priority-select" value={selectedPriority} onChange={e => onPriorityChange(e.target.value)} className="min-h-11 px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 font-medium transition-all">
          <option value="ALL">جميع الأولويات</option>
          {newsPriorityFilterOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      <details className="basis-full border-t border-slate-200 pt-2">
        <summary className="min-h-11 flex items-center cursor-pointer text-xs font-semibold text-slate-700">عرض القائمة</summary>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 py-2">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label htmlFor="news-page-size">نتائج الصفحة</label>
            <select id="news-page-size" value={preferences.pageSize} onChange={e => onPageSizeChange(Number(e.target.value))} className="min-h-11 px-3 border border-slate-300 rounded-lg bg-white">{[10, 25, 50, 100].map(size => <option key={size} value={size}>{size}</option>)}</select>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label htmlFor="news-list-density">كثافة قائمة الأخبار</label>
            <select id="news-list-density" value={preferences.density} onChange={e => {
              if (isNewsListDensity(e.target.value)) onDensityChange(e.target.value);
            }} className="min-h-11 px-3 border border-slate-300 rounded-lg bg-white">
              <option value="standard">عادية</option>
              <option value="compact">مضغوطة</option>
            </select>
          </div>
          <fieldset aria-label="أعمدة الأخبار الاختيارية" className="flex flex-wrap gap-x-4 gap-y-2">
            {NEWS_COLUMNS.map(column => <label key={column} className="inline-flex items-center gap-2 min-h-11 text-sm"><input type="checkbox" checked={preferences.columns.includes(column)} onChange={e => onColumnChange(column, e.target.checked)} />{columnLabels[column]}</label>)}
          </fieldset>
          <button type="button" onClick={onResetPreferences} className="w-11 h-11 flex items-center justify-center text-slate-700" title="استعادة عرض القائمة الافتراضي" aria-label="استعادة عرض القائمة الافتراضي"><RotateCcw className="w-4 h-4" /></button>
        </div>
      </details>
    </div>
  </>
  );
};

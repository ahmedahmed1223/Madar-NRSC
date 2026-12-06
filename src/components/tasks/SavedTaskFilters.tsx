import React, { useEffect, useState } from 'react';
import { Bookmark, Plus, X } from 'lucide-react';
import {
  MAX_SAVED_TASK_FILTERS,
  createSavedTaskFilter,
  definitionsEqual,
  loadSavedTaskFilters,
  persistSavedTaskFilters,
  type SavedTaskFilterDefinition,
  type SavedTaskFilterView,
} from '../../services/savedTaskFilters';
import { confirmDialog } from '../../services/dialogs';
import { notify } from '../../services/notify';

interface SavedTaskFiltersProps {
  userId: string;
  current: SavedTaskFilterDefinition;
  onApply: (definition: SavedTaskFilterDefinition) => void;
}

export const SavedTaskFilters: React.FC<SavedTaskFiltersProps> = ({ userId, current, onApply }) => {
  const [views, setViews] = useState<SavedTaskFilterView[]>(() => loadSavedTaskFilters(userId));
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');

  useEffect(() => {
    setViews(loadSavedTaskFilters(userId));
    setAdding(false);
    setName('');
  }, [userId]);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    if (views.length >= MAX_SAVED_TASK_FILTERS) {
      notify({ type: 'warning', message: `الحد الأقصى ${MAX_SAVED_TASK_FILTERS} عرضاً محفوظاً.` });
      return;
    }
    const created = createSavedTaskFilter(trimmed, current);
    const next = [...views, created];
    setViews(next);
    persistSavedTaskFilters(userId, next);
    setName('');
    setAdding(false);
    notify({ type: 'success', message: `حُفظ العرض «${created.name}»` });
  };

  const handleRemove = async (view: SavedTaskFilterView) => {
    if (!await confirmDialog({ title: 'حذف العرض المحفوظ', message: `حذف «${view.name}» من عروض المهام؟`,
      confirmLabel: 'حذف العرض', danger: true })) return;
    const next = views.filter(v => v.id !== view.id);
    setViews(next);
    persistSavedTaskFilters(userId, next);
  };

  return (
    <div aria-label="العروض المحفوظة للمهام" className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100">
      <span className="inline-flex items-center gap-1 text-2xs font-bold text-slate-500">
        <Bookmark className="w-3.5 h-3.5" aria-hidden="true" />
        عروض محفوظة:
      </span>

      {views.map((view) => {
        const active = definitionsEqual(view.definition, current);
        return (
          <span
            key={view.id}
            className={`inline-flex items-center rounded-lg border text-2xs font-bold transition-colors ${
              active
                ? 'border-blue-500 bg-blue-50 text-blue-700'
                : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
            }`}
          >
            <button
              type="button"
              onClick={() => onApply(view.definition)}
              className="min-h-8 px-2.5 py-1 text-right"
            >
              {view.name}
            </button>
            <button
              type="button"
              onClick={() => void handleRemove(view)}
              aria-label={`حذف العرض المحفوظ: ${view.name}`}
              title="حذف العرض المحفوظ"
              className="min-h-8 px-1.5 text-slate-400 hover:text-rose-600"
            >
              <X className="w-3 h-3" aria-hidden="true" />
            </button>
          </span>
        );
      })}

      {adding ? (
        <form onSubmit={handleSave} className="inline-flex items-center gap-1.5">
          <input
            type="text"
            autoFocus
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="اسم العرض (مثلاً: مهامي العاجلة)"
            aria-label="اسم العرض المحفوظ"
            className="min-h-11 px-2.5 rounded-lg border border-blue-400 bg-white text-xs text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
          />
          <button
            type="submit"
            disabled={!name.trim()}
            className="min-h-11 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-2xs font-bold disabled:opacity-40"
          >
            حفظ
          </button>
          <button
            type="button"
            onClick={() => { setAdding(false); setName(''); }}
            className="min-h-11 px-3 rounded-lg border border-slate-300 text-2xs text-slate-600"
          >
            إلغاء
          </button>
        </form>
      ) : (
        views.length < MAX_SAVED_TASK_FILTERS && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="inline-flex items-center gap-1 min-h-8 px-2.5 rounded-lg border border-dashed border-slate-300 bg-white hover:border-blue-400 hover:text-blue-700 text-2xs font-bold text-slate-600 transition-colors"
          >
            <Plus className="w-3 h-3" aria-hidden="true" />
            حفظ الفلتر الحالي
          </button>
        )
      )}
    </div>
  );
};

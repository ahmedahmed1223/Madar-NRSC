import React, { useState } from 'react';
import { Bookmark, Pencil, Plus, Star, X } from 'lucide-react';
import {
  MAX_SAVED_TASK_FILTERS,
  createSavedTaskFilter,
  definitionsEqual,
  loadSavedTaskFilters,
  persistSavedTaskFilters,
  withDefaultSavedTaskFilter,
  type SavedTaskFilterDefinition,
  type SavedTaskFilterView,
} from '../../services/savedTaskFilters';
import { confirmDialog } from '../../services/dialogs';
import { notify } from '../../services/notify';

interface SavedTaskFiltersProps {
  userId: string;
  canSave: boolean;
  current: SavedTaskFilterDefinition;
  onApply: (definition: SavedTaskFilterDefinition) => void;
}

export const SavedTaskFilters: React.FC<SavedTaskFiltersProps> = ({ userId, current, onApply, canSave }) => {
  const [views, setViews] = useState<SavedTaskFilterView[]>(() => loadSavedTaskFilters(userId));
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string>();
  const [name, setName] = useState('');

  const commit = (next: SavedTaskFilterView[]) => {
    if (!persistSavedTaskFilters(userId, next)) {
      notify({ type: 'error', message: 'تعذّر حفظ العروض على هذا الجهاز. تحقق من إعدادات التخزين ثم أعد المحاولة.' });
      return false;
    }
    setViews(next);
    return true;
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    if (!editing && views.length >= MAX_SAVED_TASK_FILTERS) {
      notify({ type: 'warning', message: `الحد الأقصى ${MAX_SAVED_TASK_FILTERS} عرضاً محفوظاً.` });
      return;
    }
    const created = createSavedTaskFilter(trimmed, current);
    const next = editing
      ? views.map(view => view.id === editing ? { ...view, name: created.name, definition: created.definition } : view)
      : [...views, created];
    if (!commit(next)) return;
    setName('');
    setAdding(false);
    setEditing(undefined);
    notify({ type: 'success', message: `حُفظ العرض «${created.name}»` });
  };

  const handleRemove = async (view: SavedTaskFilterView) => {
    if (!await confirmDialog({ title: 'حذف العرض المحفوظ', message: `حذف «${view.name}» من عروض المهام؟`,
      confirmLabel: 'حذف العرض', danger: true })) return;
    const next = views.filter(v => v.id !== view.id);
    commit(next);
  };

  if (!canSave && !views.length) return null;

  return (
    <div role="group" aria-label="العروض المحفوظة للمهام" className="flex min-w-0 flex-wrap items-center gap-1.5">
      <span className="inline-flex items-center gap-1 text-2xs font-bold text-slate-500">
        <Bookmark className="w-3.5 h-3.5" aria-hidden="true" />
        عروضك على هذا الجهاز:
      </span>

      {views.map((view) => {
        const active = canSave && definitionsEqual({
          ...view.definition, columns: view.definition.columns ?? current.columns,
          density: view.definition.density ?? current.density,
        }, current);
        return (
          <span
            key={view.id}
            className={`inline-flex min-w-0 max-w-full items-center rounded-lg border text-xs font-bold transition-colors ${
              active
                ? 'border-blue-500 bg-blue-50 text-blue-700'
                : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
            }`}
          >
            <button
              type="button"
              onClick={() => onApply(view.definition)}
              aria-pressed={active}
              className="min-h-11 min-w-0 break-words rounded-md px-2.5 py-1 text-right focus-visible:outline-2 focus-visible:outline-blue-600"
            >
              {view.name}
            </button>
            <button
              type="button"
              onClick={() => commit(withDefaultSavedTaskFilter(views, view.id))}
              aria-label={`العرض الافتراضي: ${view.name}`}
              aria-pressed={view.isDefault === true}
              title={view.isDefault ? 'إلغاء العرض الافتراضي' : 'افتراضي في التبويبات الجديدة'}
              className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md text-slate-600 hover:text-blue-800 focus-visible:outline-2 focus-visible:outline-blue-600"
            >
              <Star className={view.isDefault ? 'size-4 fill-current text-blue-800' : 'size-4'} aria-hidden="true" />
            </button>
            {canSave && <button type="button" onClick={() => { setEditing(view.id); setName(view.name); setAdding(true); }}
              aria-label={`تعديل العرض المحفوظ: ${view.name}`} title="تحديث العرض من الفلاتر الحالية"
              className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md text-slate-600 hover:text-blue-800 focus-visible:outline-2 focus-visible:outline-blue-600">
              <Pencil size={15} aria-hidden="true" />
            </button>}
            <button
              type="button"
              onClick={() => void handleRemove(view)}
              aria-label={`حذف العرض المحفوظ: ${view.name}`}
              title="حذف العرض المحفوظ"
              className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md text-slate-600 hover:text-rose-600 focus-visible:outline-2 focus-visible:outline-blue-600"
            >
              <X className="w-3 h-3" aria-hidden="true" />
            </button>
          </span>
        );
      })}

      {canSave && (adding ? (
        <form onSubmit={handleSave} className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
          <input
            type="text"
            autoFocus
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="اسم العرض (مثلاً: مهامي العاجلة)"
            aria-label="اسم العرض المحفوظ"
            className="min-h-11 min-w-0 max-w-full px-2.5 rounded-lg border border-blue-400 bg-white text-xs text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
          />
          <button
            type="submit"
            disabled={!name.trim()}
            className="min-h-11 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-2xs font-bold disabled:opacity-40"
          >
            {editing ? 'حفظ الفلاتر الحالية في العرض' : 'حفظ'}
          </button>
          <button
            type="button"
            onClick={() => { setAdding(false); setEditing(undefined); setName(''); }}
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
            className="inline-flex items-center gap-1 min-h-11 px-2.5 rounded-lg border border-dashed border-slate-300 bg-white hover:border-blue-400 hover:text-blue-700 text-2xs font-bold text-slate-600 transition-colors focus-visible:outline-2 focus-visible:outline-blue-600"
          >
            <Plus className="w-3 h-3" aria-hidden="true" />
            <span>حفظ الفلتر<span className="task-save-caption"> الحالي</span></span>
          </button>
        )
      ))}
    </div>
  );
};

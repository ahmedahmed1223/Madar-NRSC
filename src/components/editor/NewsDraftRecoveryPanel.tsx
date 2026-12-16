import { Fragment } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import type { DraftDifference } from '../../shared/newsDraftRecovery';

interface NewsDraftRecoveryPanelProps {
  versionChanged: boolean;
  comparison?: { fields: DraftDifference[]; selected: string[]; hasOriginal: boolean; original: boolean };
  disabled: boolean;
  onCompare: (original?: boolean) => void;
  onToggle: (key: string) => void;
  onRestore: () => void;
  onDiscard: () => void;
}

export function NewsDraftRecoveryPanel({
  versionChanged,
  comparison,
  disabled,
  onToggle,
  onCompare,
  onRestore,
  onDiscard,
}: NewsDraftRecoveryPanelProps) {
  return (
    <div className="bg-amber-50 border border-amber-200 p-4 rounded-2xl flex flex-wrap items-center justify-between gap-3 text-amber-900 shadow-xs">
      <div className="flex items-center gap-2.5">
        <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0" />
        <div>
          <strong className="text-xs font-bold block">توجد مسودة غير محفوظة على هذا الجهاز</strong>
          <span className="text-2xs text-amber-700">
            {versionChanged ? 'تم تحديث الخبر على الخادم. المسودة محفوظة ويمكن استعادتها للمراجعة قبل الحفظ.' : 'يمكنك استعادة جميع حقول الخبر غير المحفوظة بعد تحديث الصفحة.'}
          </span>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => onCompare()} className="min-h-11 px-3 rounded-lg border border-amber-300 bg-white text-xs font-bold text-amber-900">
          قارن النصين
        </button>
        {comparison?.hasOriginal && <button type="button" onClick={() => onCompare(true)} className="min-h-11 text-xs font-bold">قارن بالمسودة الأصلية</button>}
        <button
          type="button"
          disabled={disabled || (comparison ? !comparison.selected.length : versionChanged)}
          onClick={onRestore}
          className="flex items-center gap-1.5 min-h-11 px-3 py-1.5 bg-amber-700 hover:bg-amber-800 text-white rounded-lg text-xs font-bold disabled:opacity-50 shadow-xs"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          {comparison ? 'استعادة الحقول المحددة' : 'استعادة المسودة الآن'}
        </button>
        <button
          type="button"
          onClick={onDiscard}
          className="min-h-11 sm:min-h-9 px-2.5 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100 rounded-lg"
        >
          حذف النسخة المحلية
        </button>
      </div>
      {comparison && <div className="basis-full rounded-lg border border-amber-200 bg-white p-3 text-sm text-slate-900" aria-live="polite">
        <p className="mb-2 text-xs text-slate-600">النص المشطوب من النسخة المفتوحة، والمميّز بالأخضر من المسودة المحلية.</p>
        <p>{comparison.original ? 'المسودة الأصلية' : 'آخر مسودة محلية'} · اختر الحقول التي تريد استعادتها فقط. يبقى الباقي كما هو في المحرر.</p>
        {!comparison.fields.length && <p>جميع الحقول القابلة للاستعادة متطابقة.</p>}
        {comparison.fields.map(({ key, label, runs }) => <section key={key} className="mb-3 last:mb-0">
          <label className="flex min-h-11 items-center gap-2 font-semibold">
            <input type="checkbox" checked={comparison.selected.includes(key)} onChange={() => onToggle(key)} />
            {label}
          </label>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{runs.map(({ kind, text }, index) => kind === 'del'
            ? <del key={index} className="bg-red-50 text-red-800">{text}{' '}</del>
            : kind === 'add' ? <ins key={index} className="bg-emerald-50 text-emerald-800">{text}{' '}</ins>
              : <Fragment key={index}>{text}{' '}</Fragment>)}</p>
        </section>)}
      </div>}
    </div>
  );
}

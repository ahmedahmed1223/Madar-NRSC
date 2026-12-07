import { useState } from 'react';
import { SelectionCheckbox } from '../common/SelectionCheckbox';
import { Trash2 } from 'lucide-react';
import { confirmDialog } from '../../services/dialogs';
import { cgButton, cgRemove, cgRow } from './CgControls';

type Key = string | number;

export function useCgRowSelection<T extends Key>(version: Key | undefined) {
  const [selection, setSelection] = useState<{ version: Key; keys: T[] }>();
  const selected = version != null && selection?.version === version ? selection.keys : [];
  return {
    selected,
    setSelected(keys: T[]) {
      setSelection(version == null || !keys.length ? undefined : { version, keys });
    },
  };
}

export function updateCgSelection<T extends Key>(selected: T[], keys: T[], checked: boolean): T[] {
  return checked ? [...new Set([...selected, ...keys])] : selected.filter(key => !keys.includes(key));
}

export function CgBulkSelection<T extends Key>({ pageKeys, selected, onSelect, selectAll, onDelete, disabled, deleteDisabled, busy, reason }: {
  pageKeys: T[]; selected: T[]; onSelect: (keys: T[]) => void; selectAll?: { label: string; run: () => void };
  onDelete: () => void; disabled?: boolean; deleteDisabled?: boolean; busy?: boolean; reason?: string;
}) {
  const visibleCount = pageKeys.filter(key => selected.includes(key)).length;
  const allOnPage = visibleCount > 0 && visibleCount === pageKeys.length;
  return <div role="group" aria-label="تحديد الصفوف للحذف"
    className={'min-w-0 rounded-lg border border-slate-200 bg-white px-1.5 py-1' + (selected.length ? ' sticky top-0 z-10 sm:static' : '')}>
    <div className={cgRow + ' justify-between'}>
      <div className={cgRow}>
        <SelectionCheckbox label="تحديد الصفحة" showLabel checked={allOnPage} mixed={visibleCount > 0 && !allOnPage}
          disabled={disabled || !pageKeys.length} onChange={checked => onSelect(updateCgSelection(selected, pageKeys, checked))} />
        {selectAll && <button type="button" className={cgButton} disabled={disabled} onClick={selectAll.run}>{selectAll.label}</button>}
        <span role="status" className="px-1 text-xs font-semibold tabular-nums text-slate-700">
          {busy ? 'جارٍ تنفيذ الإجراء…' : selected.length ? selected.length + ' محدد للحذف' : 'اختر الصفوف للحذف'}
        </span>
      </div>
      <div className={cgRow}>
        {!!selected.length && <button type="button" className={cgButton} disabled={disabled} onClick={() => onSelect([])}>إلغاء التحديد</button>}
        <button type="button" className={cgRemove + ' inline-flex items-center gap-1.5'} disabled={disabled || deleteDisabled || !selected.length} onClick={onDelete}>
          <Trash2 size={16} aria-hidden /> حذف المحدد{selected.length ? ' (' + selected.length + ')' : ''}
        </button>
      </div>
    </div>
    {reason && <p className="px-2 pb-1 text-xs text-slate-700">{reason}</p>}
  </div>;
}

export function confirmCgDeletion(title: string, station: string, count: number, message = '') {
  return confirmDialog({ title, message: 'المحطة ' + station + ' · العدد ' + count + (message ? '\n' + message : ''),
    confirmLabel: 'حذف ' + count, cancelLabel: 'إلغاء', danger: true, focusCancel: true });
}

export function cgPartialDeletion(error: unknown, confirmed: number, total: number) {
  const reason = error instanceof Error ? error.message : 'حدّث القائمة وتحقق من الصفوف الباقية.';
  return new Error('تأكّد حذف ' + confirmed + ' من ' + total + '. ' + reason);
}

export async function readCgSelectionPages<T, K extends Key>(
  revision: number,
  readPage: (page: number) => Promise<{ page: number; pageCount: number; revision?: number; rows: T[] }>,
  keys: (rows: T[]) => K[],
) {
  let count = 1;
  const selected = new Set<K>();
  for (let page = 0; page < count; page++) {
    const result = await readPage(page);
    if (result.revision !== revision || result.page !== page || (page > 0 && count !== result.pageCount)) {
      throw new Error('تغيّرت القائمة. حدّثها وأعد تحديد الصفوف.');
    }
    count = result.pageCount;
    keys(result.rows).forEach(key => selected.add(key));
  }
  return [...selected];
}

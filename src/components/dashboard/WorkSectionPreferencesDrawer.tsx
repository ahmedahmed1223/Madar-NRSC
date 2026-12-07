import { useRef } from 'react';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { useModalFocus } from '../../hooks/useModalFocus';
import { sanitizeWorkSections, type WorkSectionKey, type WorkSectionPreferences } from '../../shared/workContext';

export const workSectionControlsId = 'work-section-controls';
const iconButton = 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 disabled:opacity-40';

interface SectionPreference {
  key: WorkSectionKey;
  title: string;
  mandatory?: boolean;
}

export function WorkSectionPreferencesDrawer({ open, onClose, sections, preferences, save, status }: {
  open: boolean;
  onClose: () => void;
  sections: SectionPreference[];
  preferences: WorkSectionPreferences;
  save: (value: WorkSectionPreferences) => Promise<void>;
  status: { pending: boolean; error?: string };
}) {
  const dialog = useRef<HTMLDivElement>(null);
  useModalFocus(open, dialog, { close: onClose });
  if (!open) return null;

  const move = (key: WorkSectionKey, direction: -1 | 1) => {
    const neighbor = sections[sections.findIndex(section => section.key === key) + direction];
    if (!neighbor) return;
    const order = [...preferences.order];
    const from = order.indexOf(key);
    const to = order.indexOf(neighbor.key);
    [order[from], order[to]] = [order[to], order[from]];
    void save({ ...preferences, order });
  };

  return <div className="fixed inset-0 z-50 bg-slate-900/45" dir="rtl">
    <div id={workSectionControlsId} ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="work-section-preferences-title"
      className="absolute inset-y-0 end-0 flex w-full flex-col border-s border-slate-200 bg-white text-slate-900 sm:max-w-md">
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 px-4 py-3 sm:px-5">
        <div>
          <h2 id="work-section-preferences-title" className="text-base font-bold">تخصيص عملي</h2>
          <p className="mt-1 text-sm text-slate-600">يرتبط ترتيب الأقسام وظهورها بحسابك.</p>
        </div>
        <button type="button" aria-label="إغلاق تخصيص عملي" className={iconButton} onClick={onClose}>
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 sm:px-5">
        <ul className="divide-y divide-slate-100">
          {sections.map((section, index) => {
            const warningId = `work-warning-${section.key}`;
            return <li key={section.key} className="flex items-center justify-between gap-2 py-2">
              <div className="min-w-0">
                <label className="inline-flex min-h-11 items-center gap-2 text-sm">
                  <input type="checkbox" aria-label={`عرض ${section.title}`}
                    checked={section.mandatory || !preferences.hidden.includes(section.key)}
                    disabled={section.mandatory} aria-describedby={section.mandatory ? warningId : undefined}
                    onChange={event => void save({
                      ...preferences,
                      hidden: event.target.checked ? preferences.hidden.filter(key => key !== section.key) : [...preferences.hidden, section.key],
                    })} />{section.title}
                </label>
                {section.mandatory && <p id={warningId} className="text-xs text-amber-800">يتضمن تنبيهات تشغيلية ولا يمكن إخفاؤه الآن</p>}
              </div>
              <div className="flex shrink-0 gap-1">
                <button type="button" aria-label={`تقديم ${section.title}`} title={`تقديم ${section.title}`} disabled={index === 0}
                  onClick={() => move(section.key, -1)} className={iconButton}><ArrowUp size={16} aria-hidden="true" /></button>
                <button type="button" aria-label={`تأخير ${section.title}`} title={`تأخير ${section.title}`} disabled={index === sections.length - 1}
                  onClick={() => move(section.key, 1)} className={iconButton}><ArrowDown size={16} aria-hidden="true" /></button>
              </div>
            </li>;
          })}
        </ul>
      </div>
      <footer className="shrink-0 space-y-2 border-t border-slate-200 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5">
        {status.pending && <p role="status" className="text-xs text-slate-600">بانتظار تأكيد حفظ تخصيص عملي.</p>}
        {status.error && <p role="alert" className="text-xs text-rose-800">{status.error}</p>}
        <button type="button" onClick={() => void save(sanitizeWorkSections(null))}
          className="min-h-11 rounded-lg border border-slate-300 px-3 text-xs font-semibold text-blue-700 hover:bg-slate-50">استعادة الترتيب الافتراضي</button>
      </footer>
    </div>
  </div>;
}

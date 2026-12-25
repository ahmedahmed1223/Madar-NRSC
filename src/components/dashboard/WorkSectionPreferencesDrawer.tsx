import { sanitizeWorkSections, type WorkSectionKey, type WorkSectionPreferences } from '../../shared/workContext';
import { SectionPreferencesDrawerFrame, SectionPreferencesList, type PreferenceSection } from './SectionPreferencesControls';

export const workSectionControlsId = 'work-section-controls';

export function WorkSectionPreferencesDrawer({ open, onClose, sections, preferences, save, status }: {
  open: boolean; onClose: () => void; sections: PreferenceSection<WorkSectionKey>[];
  preferences: WorkSectionPreferences; save: (value: WorkSectionPreferences) => Promise<void>;
  status: { pending: boolean; error?: string };
}) {
  const move = (key: WorkSectionKey, direction: -1 | 1) => {
    const neighbor = sections[sections.findIndex(section => section.key === key) + direction];
    if (!neighbor) return;
    const order = [...preferences.order];
    const from = order.indexOf(key);
    const to = order.indexOf(neighbor.key);
    [order[from], order[to]] = [order[to], order[from]];
    void save({ ...preferences, order });
  };
  return <SectionPreferencesDrawerFrame id={workSectionControlsId} title="تخصيص عملي" description="يرتبط ترتيب الأقسام وظهورها بحسابك." open={open} onClose={onClose}
    footer={<>
      {status.pending && <p role="status" className="text-xs text-slate-600">بانتظار تأكيد حفظ تخصيص عملي.</p>}
      {status.error && <p role="alert" className="text-xs text-rose-800">{status.error}</p>}
      <button type="button" onClick={() => void save(sanitizeWorkSections(null))}
        className="min-h-11 rounded-lg border border-slate-300 px-3 text-xs font-semibold text-blue-700 hover:bg-slate-50">استعادة الترتيب الافتراضي</button>
    </>}>
    <SectionPreferencesList showSingleMove prefix="work" sections={sections} hidden={preferences.hidden} onMove={move} onVisibility={(key, visible) => void save({
      ...preferences, hidden: visible ? preferences.hidden.filter(id => id !== key) : [...preferences.hidden, key],
    })} />
  </SectionPreferencesDrawerFrame>;
}

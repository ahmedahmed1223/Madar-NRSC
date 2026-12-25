import { sanitizeDashboardPreferences, reorderDashboardKeys, visibleDashboardTabs, type DashboardTab, type DashboardPanel, type DashboardPreferences } from '../../shared/dashboardPreferences';
import { SectionPreferencesDrawerFrame, SectionPreferencesList, type PreferenceSection } from './SectionPreferencesControls';

export const dashboardPreferencesId = 'dashboard-section-controls';

export interface DashboardPanelGroup {
  title: string;
  tab: DashboardTab;
  sections: PreferenceSection<DashboardPanel>[];
}

export function DashboardPreferencesDrawer({ open, onClose, authorized, groups, preferences, save, status }: {
  open: boolean; onClose: () => void;
  authorized: readonly { id: DashboardTab; label: string }[];
  groups: readonly DashboardPanelGroup[];
  preferences: DashboardPreferences;
  save: (value: DashboardPreferences) => Promise<void>;
  status: { pending: boolean; error?: string };
}) {
  const authorizedKeys = authorized.map(tab => tab.id);
  const visible = visibleDashboardTabs(preferences, authorizedKeys);
  const ordered = preferences.order.filter(key => authorizedKeys.includes(key));
  const effectiveHidden = ordered.filter(key => !visible.includes(key));
  const tabs = ordered.map(key => ({
    key, title: authorized.find(tab => tab.id === key)!.label,
    mandatory: visible.length === 1 && visible[0] === key,
    mandatoryReason: 'يجب إبقاء تبويب واحد على الأقل متاحًا.',
  }));
  const changeTabVisibility = (key: DashboardTab, show: boolean) => {
    if (!show && visible.length <= 1 && visible.includes(key)) return;
    // Normalize the effective fallback on an actual user action.
    const hidden = preferences.hidden.filter(id => !authorizedKeys.includes(id)).concat(effectiveHidden);
    void save({ ...preferences, hidden: show ? hidden.filter(id => id !== key) : [...hidden, key] });
  };
  return <SectionPreferencesDrawerFrame id={dashboardPreferencesId} title="تخصيص الرئيسية"
    description="اختر ترتيب التبويبات والبطاقات المتاحة لصلاحياتك. ينطبق التخصيص على حسابك؛ التنبيهات التشغيلية الحرجة تبقى ظاهرة." open={open} onClose={onClose}
    footer={<>
      {status.pending && <p role="status" className="text-xs text-slate-600">بانتظار تأكيد حفظ تخصيص الرئيسية.</p>}
      {status.error && <p role="alert" className="text-xs text-rose-800">{status.error}</p>}
      <button type="button" onClick={() => void save(sanitizeDashboardPreferences(null))}
        className="min-h-11 rounded-lg border border-slate-300 px-3 text-xs font-semibold text-blue-700 hover:bg-slate-50">استعادة الرئيسية الافتراضية</button>
    </>}>
    <section aria-label="تبويبات الرئيسية" className="py-3">
      <h3 className="text-sm font-bold text-slate-900">التبويبات الرئيسية</h3>
      <SectionPreferencesList prefix="dashboard-tab" sections={tabs} hidden={effectiveHidden}
        onVisibility={changeTabVisibility} onMove={(key, direction) => void save({
          ...preferences, order: reorderDashboardKeys(preferences.order, ordered, key, direction),
        })} />
    </section>
    {ordered.map(tab => {
      const tabGroups = groups.filter(group => group.tab === tab && group.sections.length);
      if (!tabGroups.length) return null;
      return <section key={tab} aria-label={'بطاقات ' + authorized.find(item => item.id === tab)?.label} className="border-t border-slate-200 py-3">
        <h3 className="mb-1 text-sm font-bold text-slate-900">بطاقات {authorized.find(item => item.id === tab)?.label}</h3>
        {tab === 'work' && <p className="text-xs leading-relaxed text-slate-600">بطاقات «عملي» الشخصية تبقى قابلة للتخصيص من «تخصيص عملي» داخل الصفحة.</p>}
        {tabGroups.map((group, index) => {
          const sectionKeys = preferences.panelOrder.filter(key => group.sections.some(section => section.key === key));
          const sections = sectionKeys.map(key => group.sections.find(section => section.key === key)!);
          return <div key={group.title} className="mt-2">
            <h4 className="text-xs font-semibold text-slate-600">{group.title}</h4>
            <SectionPreferencesList prefix={`dashboard-${tab}-${index}`} sections={sections} hidden={preferences.hiddenPanels}
              onVisibility={(key, show) => void save({ ...preferences, hiddenPanels: show
                ? preferences.hiddenPanels.filter(id => id !== key) : [...preferences.hiddenPanels, key] })}
              onMove={(key, direction) => void save({ ...preferences, panelOrder: reorderDashboardKeys(preferences.panelOrder, sectionKeys, key, direction) })} />
          </div>;
        })}
      </section>;
    })}
  </SectionPreferencesDrawerFrame>;
}

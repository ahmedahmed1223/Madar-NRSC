import React from 'react';
import { Activity, Building2, CalendarClock, Cloud, FileText, HardDrive, Layers, Network, NotebookPen, Palette, Rss, Settings, Tv, Users, Workflow } from 'lucide-react';
import { matchesQuery } from '../../shared/search';

export type SettingsSection = 'cg' | 'modules' | 'station' | 'stations' | 'structure' | 'departments' | 'workLog' | 'monitor' | 'editorial' | 'production' | 'airDisplay' | 'preferences' | 'system' | 'storage' | 'datetime' | 'categories' | 'sources' | 'data';
type SectionGroup = 'org' | 'news' | 'system' | 'device';

const GROUPS: { id: SectionGroup; label: string }[] = [
  { id: 'org', label: 'المؤسسة' },
  { id: 'news', label: 'التحرير والهواء' },
  { id: 'system', label: 'النظام والبيانات' },
  { id: 'device', label: 'هذا الجهاز' },
];

const SECTIONS: { id: SettingsSection; group: SectionGroup; label: string; hint: string; icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }> }[] = [
  { id: 'station', group: 'org', label: 'المؤسسة والفريق', hint: 'اسم القناة والمنطقة الزمنية والفريق', icon: Tv },
  { id: 'stations', group: 'org', label: 'المحطات والتكليفات', hint: 'المحطة الرئيسية والفروع ومجموعات المحطات وارتباطها وأنواع المهام وأوزانها', icon: Network },
  { id: 'departments', group: 'org', label: 'الأقسام الإدارية', hint: 'أقسام المؤسسة ورؤساؤها ومحطاتها (غرفة التحرير، الإنتاج، المونتاج…)', icon: Building2 },
  { id: 'structure', group: 'org', label: 'الهيكل التنظيمي', hint: 'المحطات والمجموعات والأقسام ورؤساؤها وعدد الزملاء', icon: Workflow },
  { id: 'workLog', group: 'org', label: 'إعدادات سجل العمل', hint: 'نماذج الإنجاز ومهلة التسجيل واعتماد مدير القسم', icon: NotebookPen },
  { id: 'editorial', group: 'news', label: 'الأخبار والتحرير', hint: 'قوالب الأخبار وأولوية الخبر ومدة العاجل ومدة الفقرة', icon: FileText },
  { id: 'categories', group: 'news', label: 'تصنيفات الأخبار', hint: 'تصنيفات المواد الإخبارية وألوانها (غير الأقسام الإدارية)', icon: Layers },
  { id: 'sources', group: 'news', label: 'الوكالات والمصادر', hint: 'المصادر وخلاصات المصادر', icon: Rss },
  { id: 'production', group: 'news', label: 'قوائم الإنتاج', hint: 'سير عمل المهام والتكليفات وقوائم الإنتاج وأنواع البرامج', icon: Users },
  { id: 'airDisplay', group: 'news', label: 'عرض الهواء', hint: 'العرض التشغيلي ونص المذيع', icon: Tv },
  { id: 'datetime', group: 'news', label: 'التاريخ والوقت', hint: 'التوقيت الموحد والتقويم والساعة', icon: CalendarClock },
  { id: 'monitor', group: 'system', label: 'مراقبة النظام', hint: 'الجلسات النشطة والتخزين والمهام الدورية وما يحتاج تدخلاً', icon: Activity },
  { id: 'modules', group: 'system', label: 'وحدات النظام', hint: 'إتاحة وحدات العمل والميزات حسب المحطات والأقسام', icon: Settings },
  { id: 'cg', group: 'system', label: 'إدارة الجرافيك', hint: 'اتصال محطات الجرافيك ورمز API واختبار الاتصال وإتاحة البث', icon: Tv },
  { id: 'system', group: 'system', label: 'حالة النظام', hint: 'الخادم والأمان والنسخ الاحتياطي', icon: Settings },
  { id: 'storage', group: 'system', label: 'التخزين', hint: 'Dropbox وGoogle Drive والمجلد المشترك وجسر مدار', icon: Cloud },
  { id: 'data', group: 'system', label: 'البيانات', hint: 'التصدير والاستعادة والبيانات التجريبية', icon: HardDrive },
  { id: 'preferences', group: 'device', label: 'تفضيلات هذا الجهاز', hint: 'المظهر وحجم الخط وتقليل الحركة', icon: Palette },
];

export const SETTINGS_SECTION_KEY = 'nrcs-settings-section';
export const SETTINGS_SECTION_SCOPE: Partial<Record<SettingsSection, string>> = {
  system: 'خادم المؤسسة · الأمان والنسخ والنشر تؤثر في كل المحطات المتصلة بهذا الخادم.',
  station: 'المؤسسة · الاسم وهوية البث والتوقيت الموحد مشتركة بين المحطات.',
  stations: 'المحطات · تعديلات سجل المحطة تنطبق على المحطة المختارة.',
  departments: 'المؤسسة · تحدد هنا بنية الأقسام الإدارية التي تستخدمها المحطات.',
  preferences: 'هذا الجهاز · يتغير العرض في هذا المتصفح.',
};
export const GENERAL_LABEL = 'block font-bold text-slate-700 mb-1';
export const GENERAL_INPUT = 'block w-full min-h-11 px-3 bg-white border border-slate-300 rounded-lg text-sm text-slate-900';
export const isSettingsSection = (value: unknown): value is SettingsSection => SECTIONS.some(({ id }) => id === value);

interface SettingsNavProps {
  section: SettingsSection;
  onChange: (section: SettingsSection) => void;
  counts: Record<string, number>;
  canManageWorkLog?: boolean;
  workLogOnly?: boolean;
  query: string;
  onQuery: (query: string) => void;
}

/** Searchable, responsive navigation for the independent settings areas. */
export const SettingsNav: React.FC<SettingsNavProps> = ({ section, onChange, counts, query, onQuery, canManageWorkLog = false, workLogOnly = false }) => {
  const searching = Boolean(query.trim());
  const groups = GROUPS.map((group) => ({
    ...group,
    items: SECTIONS.filter((item) => item.group === group.id &&
      (item.id === 'workLog' ? canManageWorkLog : !workLogOnly) &&
      (!searching || matchesQuery(query, item.label, item.hint))),
  })).filter(({ items }) => items.length);
  return (
    <div className="space-y-3 lg:sticky lg:top-4">
      <div role="search">
        <label htmlFor="settings-search" className="sr-only">البحث في الإعدادات</label>
        <div className="relative">
          <input id="settings-search" type="search" value={query} onChange={(e) => onQuery(e.target.value)} className="w-full min-h-11 border border-slate-300 rounded-lg px-3 bg-white text-sm text-slate-800" placeholder="البحث في الإعدادات" />
        </div>
      </div>
      <nav aria-label="أقسام الإعدادات" className="space-y-3">
        {!searching && <div className="lg:hidden">
          <label htmlFor="settings-section" className={GENERAL_LABEL}>قسم الإعدادات</label>
          <select id="settings-section" value={section} onChange={(e) => { if (isSettingsSection(e.target.value)) onChange(e.target.value); }} className={GENERAL_INPUT}>
            {groups.map(({ id, label, items }) => <optgroup key={id} label={label}>{items.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</optgroup>)}
          </select>
        </div>}
        {!groups.length && <p role="status" className="text-sm text-slate-600 px-1">لا توجد إعدادات مطابقة</p>}
        <div className={`space-y-3 ${searching ? '' : 'hidden lg:block'}`}>
          {groups.map((group) => <div key={group.id}>
            <h2 className="text-2xs font-bold text-slate-500 px-1 mb-1">{group.label}</h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-1 gap-1">
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = item.id === section;
                return <button key={item.id} type="button" aria-current={active ? 'page' : undefined} title={item.hint} onClick={() => onChange(item.id)} className={`text-right min-h-11 lg:min-h-9 px-2.5 py-1.5 rounded-lg border transition-colors flex items-center gap-2 text-sm ${active ? 'bg-blue-50 border-blue-600 text-blue-900 font-bold' : 'bg-white border-slate-200 lg:border-transparent lg:bg-transparent text-slate-700 hover:bg-white hover:border-slate-300'}`}>
                  <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-blue-700' : 'text-slate-500'}`} aria-hidden={true} />
                  <span className="min-w-0 flex-1 leading-snug">{item.label}</span>
                  {counts[item.id] !== undefined && <span className="text-xs tabular-nums text-slate-600">{counts[item.id]}</span>}
                </button>;
              })}
            </div>
          </div>)}
        </div>
      </nav>
    </div>
  );
};

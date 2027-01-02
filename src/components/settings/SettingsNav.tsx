import React from 'react';
import { Activity, BrainCircuit, Building2, CalendarClock, Cloud, FileText, HardDrive, Layers, Network, NotebookPen, Palette, Rss, Settings, Tv, Users, Workflow, Search, X } from 'lucide-react';
import { matchesRecordQuery } from '../../shared/search';
import { useUiStyle } from '../../hooks/useUiStyle';

import { isSettingsSection, type SettingsSection } from '../../shared/settingsNavigation';
export { isSettingsSection, type SettingsSection };
type SectionGroup = 'org' | 'news' | 'system' | 'device';

const GROUPS: { id: SectionGroup; label: string }[] = [
  { id: 'org', label: 'المؤسسة' },
  { id: 'news', label: 'التحرير والهواء' },
  { id: 'system', label: 'النظام والبيانات' },
  { id: 'device', label: 'هذا الجهاز' },
];

const SECTIONS: { id: SettingsSection; group: SectionGroup; label: string; hint: string; keywords?: string; icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }> }[] = [
  { id: 'station', group: 'org', label: 'المؤسسة والفريق', hint: 'اسم القناة والمنطقة الزمنية والفريق', keywords: 'اسم المؤسسة بالإنجليزية توقيت المحطة لوحة الألوان الهوية نمط الواجهة الحديثة الكلاسيكية الأصلية العادية', icon: Tv },
  { id: 'stations', group: 'org', label: 'المحطات والتكليفات', hint: 'المحطة الرئيسية والفروع ومجموعات المحطات وارتباطها وأنواع المهام وأوزانها', icon: Network },
  { id: 'departments', group: 'org', label: 'الأقسام الإدارية', hint: 'أقسام المؤسسة ورؤساؤها ومحطاتها (غرفة التحرير، الإنتاج، المونتاج…)', icon: Building2 },
  { id: 'structure', group: 'org', label: 'الهيكل التنظيمي', hint: 'المحطات والمجموعات والأقسام ورؤساؤها وعدد الزملاء', icon: Workflow },
  { id: 'project-types', group: 'org', label: 'أنواع المشاريع', hint: 'تسمية الأنواع وترتيبها وتحديد قوالب اللوحات', keywords: 'مشروع مراحل أعمال الفرق', icon: Layers },
  { id: 'workLog', group: 'org', label: 'إعدادات سجل العمل', hint: 'نماذج الإنجاز ومهلة التسجيل واعتماد مدير القسم', keywords: 'قوالب الانجازات حقول مخصصة سجل الأعمال', icon: NotebookPen },
  { id: 'editorial', group: 'news', label: 'الأخبار والتحرير', hint: 'قوالب الأخبار وأولوية الخبر ومدة العاجل ومدة الفقرة', keywords: 'مساعد المحرر الذكاء الاصطناعي دليل الأسلوب الوسوم قاموس النطق العبارات الممنوعة استعادة عنوان مسودة موروث المحطة التخصيص', icon: FileText },
  { id: 'bulletins', group: 'news', label: 'النشرات', hint: 'حالات التحرير للأخبار والبرامج وأنواع النشرات ومسميات الفقرات والشارات', keywords: 'الحالة التحريرية الحالات التحريرية حالة القصة حالة الفقرة حالة الحلقة إضافة حالة تعديل حالة أرشفة حالة', icon: Tv },
  { id: 'categories', group: 'news', label: 'تصنيفات الأخبار', hint: 'تصنيفات المواد الإخبارية وألوانها (غير الأقسام الإدارية)', icon: Layers },
  { id: 'sources', group: 'news', label: 'الوكالات والمصادر', hint: 'المصادر وخلاصات المصادر', icon: Rss },
  { id: 'production', group: 'news', label: 'قوائم الإنتاج', hint: 'مصمم مسارات العمل وقوائم الإنتاج', keywords: 'نوع الخبر أنواع الأخبار نوع المادة أنواع المواد تصنيفات المهام', icon: Users },
  { id: 'programme-types', group: 'news', label: 'أنواع البرامج', hint: 'إضافة أنواع تُستخدم في البرامج والفلترة', keywords: 'حواري أسبوعي شهري حصري', icon: Layers },
  { id: 'airDisplay', group: 'news', label: 'عرض الهواء', hint: 'العرض التشغيلي ونص المذيع', icon: Tv },
  { id: 'datetime', group: 'news', label: 'التاريخ والوقت', hint: 'التوقيت الموحد والتقويم والساعة', icon: CalendarClock },
  { id: 'monitor', group: 'system', label: 'مراقبة النظام', hint: 'الجلسات النشطة والتخزين والمهام الدورية وما يحتاج تدخلاً', icon: Activity },
  { id: 'modules', group: 'system', label: 'وحدات النظام', hint: 'إتاحة وحدات العمل والميزات حسب المحطات والأقسام', keywords: 'وضع الهواء قفل البث المباشر', icon: Settings },
  { id: 'cg', group: 'system', label: 'إدارة الجرافيك', hint: 'اتصال محطات الجرافيك ورمز API واختبار الاتصال وإتاحة البث', icon: Tv },
  { id: 'ograf', group: 'system', label: 'استوديو OGraf', hint: 'محرّر الجرافيك وفحص القوالب واعتمادها', keywords: 'الشارات البنر اعتماد القالب التصديق مراجعة مستقلة مراجع آخر اعتماد ذاتي أوغراف OGraf Studio ربط جهاز كنترول الجرافيك الشبكة المحلية', icon: Layers },
  { id: 'ai', group: 'system', label: 'الذكاء الاصطناعي', hint: 'المزوّدون ومفاتيح API والنماذج وحصص الاستخدام', keywords: 'إعدادات خدمة الذكاء الاصطناعي اتصال مفتاح مفاتيح API OpenAI Gemini OpenRouter ChatGPT', icon: BrainCircuit },
  { id: 'system', group: 'system', label: 'حالة النظام', hint: 'الأمان والنسخ الاحتياطي والمراسلات', keywords: 'تحديث الإصدار نشر النسخة ترقية البرنامج سياسة المراسلات تعديل حذف الرسائل', icon: Settings },
  { id: 'storage', group: 'system', label: 'التخزين', hint: 'Dropbox وGoogle Drive والمجلد المشترك وجسر مدار', keywords: 'دروب بوكس دروببوكس قوقل جوجل درايف NAS تخزين سحابي AQ Tasks ربط اكيو تاسكس الأرشيف MediaDB مشهد', icon: Cloud },
  { id: 'data', group: 'system', label: 'البيانات', hint: 'التصدير والاستعادة والبيانات التجريبية', icon: HardDrive },
  { id: 'preferences', group: 'device', label: 'تفضيلات هذا الجهاز', hint: 'المظهر ونمط الواجهة وحجم الخط وتقليل الحركة', keywords: 'الوضع الليلي النهاري الألوان تكبير النص نمط الواجهة الحديثة الكلاسيكية الأصلية العادية', icon: Palette },
];

export const SETTINGS_SECTION_KEY = 'nrcs-settings-section';
export function settingsSectionLabel(section: SettingsSection) {
  return SECTIONS.find(item => item.id === section)?.label ?? '';
}

export const GENERAL_LABEL = 'block font-bold text-slate-700 mb-1';
export const GENERAL_INPUT = 'block w-full min-h-11 px-3 bg-white border border-slate-300 rounded-lg text-sm text-slate-900';

interface SettingsNavProps {
  section: SettingsSection;
  onChange: (section: SettingsSection, focusContent?: boolean) => void;
  counts: Record<string, number>;
  canManageWorkLog?: boolean;
  canManageAi?: boolean;
  canManageOgraf?: boolean;
  canManageProjectTypes?: boolean;
  workLogOnly?: boolean;
  query: string;
  onQuery: (query: string) => void;
}

/** Searchable, responsive navigation for the independent settings areas. */
export const SettingsNav: React.FC<SettingsNavProps> = ({ section, onChange, counts, query, onQuery, canManageWorkLog = false, canManageAi = false, canManageOgraf = false, canManageProjectTypes = false, workLogOnly = false }) => {
  const { isClassic } = useUiStyle();
  const searching = Boolean(query.trim());
  const groups = GROUPS.map((group) => ({
    ...group,
    items: SECTIONS.filter((item) => item.group === group.id &&
      (item.id === 'workLog' ? canManageWorkLog : !workLogOnly) &&
      (item.id !== 'ai' || canManageAi) &&
      (item.id !== 'ograf' || canManageOgraf) &&
      (item.id !== 'project-types' || canManageProjectTypes) &&
      (!searching || matchesRecordQuery(query, item.id, item.label, item.hint, item.keywords ?? '', group.label))),
  })).filter(({ items }) => items.length);
  const matching = groups.flatMap(group => group.items);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const list = listRef.current;
    const active = list?.querySelector('[aria-current="page"]');
    if (!list) return;
    if (searching) {
      list.scrollTop = 0;
      return;
    }
    if (!active) return;
    const revealSection = () => {
      if (!list.clientHeight) return;
      const row = active.getBoundingClientRect();
      const viewport = list.getBoundingClientRect();
      if (row.bottom > viewport.bottom || row.top < viewport.top) {
        list.scrollTop += row.top - viewport.top - (viewport.height - row.height) / 2;
      }
    };
    revealSection();
    // The mobile picker becomes a scrollable rail as the workspace widens.
    const observer = new ResizeObserver(revealSection);
    observer.observe(list);
    return () => observer.disconnect();
  }, [section, searching]);
  const clear = () => { onQuery(''); inputRef.current?.focus(); };
  const resultButtons = () => Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
  const navigateResults = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!searching || event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      clear();
      return;
    }
    const buttons = resultButtons();
    const index = buttons.findIndex(button => button === document.activeElement);
    if (index === -1) return;
    let next: number;
    switch (event.key) {
      case 'ArrowDown': next = (index + 1) % buttons.length; break;
      case 'ArrowUp': next = (index - 1 + buttons.length) % buttons.length; break;
      case 'Home': next = 0; break;
      case 'End': next = buttons.length - 1; break;
      default: return;
    }
    event.preventDefault();
    buttons[next].focus();
  };

  return (
    <div data-midone-settings-nav className={(isClassic
      ? 'grid min-w-0 gap-2 rounded-xl border border-slate-200 bg-white p-2 @3xl/settings:sticky @3xl/settings:top-[calc(var(--workspace-toolbar-height)+0.75rem)] @3xl/settings:p-3 '
      : 'grid min-w-0 gap-2.5 rounded-2xl border border-slate-200 bg-white p-2.5 @3xl/settings:sticky @3xl/settings:top-[calc(var(--workspace-toolbar-height)+0.75rem)] @3xl/settings:p-3 ') +
      (searching ? '' : '@md/settings:grid-cols-2 @3xl/settings:grid-cols-1')}>
      <div role="search" className="min-w-0">
        <label htmlFor="settings-search" className="sr-only">البحث في الإعدادات</label>
        <div className="relative">
          <Search size={17} aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-slate-500" />
          <input ref={inputRef} id="settings-search" type="search" value={query}
            onChange={(event) => onQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Escape' && searching) { event.preventDefault(); clear(); }
              if (searching && matching.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
                event.preventDefault();
                resultButtons().at(event.key === 'ArrowDown' ? 0 : -1)?.focus();
              }
              if (event.key === 'Enter' && searching && matching.length === 1) {
                event.preventDefault();
                onChange(matching[0].id, true);
              }
            }}
            className={isClassic
              ? 'min-h-11 @3xl/settings:pointer-fine:min-h-9 w-full rounded-lg border border-slate-300 bg-white ps-9 pe-11 text-sm text-slate-900 placeholder:text-slate-600 focus-visible:outline-2 focus-visible:outline-blue-600 [&::-webkit-search-cancel-button]:hidden'
              : 'min-h-11 @3xl/settings:pointer-fine:min-h-9 w-full rounded-lg border border-slate-300 bg-slate-50 ps-9 pe-11 text-sm text-slate-900 placeholder:text-slate-600 focus:bg-white focus-visible:outline-2 focus-visible:outline-blue-600 [&::-webkit-search-cancel-button]:hidden'}
            placeholder="البحث في الإعدادات" />
          {searching && <button type="button" onClick={clear} aria-label="مسح البحث" title="مسح البحث"
            className="absolute end-0 top-0 inline-flex size-11 @3xl/settings:pointer-fine:size-9 items-center justify-center rounded-lg text-slate-600 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600">
            <X size={16} aria-hidden="true" />
          </button>}
        </div>
      </div>
      <nav aria-label="أقسام الإعدادات" className="min-w-0 space-y-2">
        {!searching && <div className="@3xl/settings:hidden">
          <label htmlFor="settings-section" className="sr-only">قسم الإعدادات</label>
          <select id="settings-section" value={section} onChange={(e) => { if (isSettingsSection(e.target.value)) onChange(e.target.value, true); }} className={(isClassic ? GENERAL_INPUT : 'min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:bg-white focus-visible:outline-2 focus-visible:outline-blue-600') + " font-semibold"}>
            {groups.map(({ id, label, items }) => <optgroup key={id} label={label}>{items.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</optgroup>)}
          </select>
        </div>}
        {searching && <p role="status" className="px-1 text-xs text-slate-700">
          {matching.length ? `الأقسام المطابقة (${matching.length.toLocaleString('ar')})` : 'لا توجد إعدادات مطابقة. جرّب اسم القسم أو كلمة من وصفه.'}
        </p>}
        <div ref={listRef} onKeyDown={navigateResults} className={`space-y-3 max-h-[max(12rem,45dvh)] overflow-y-auto overscroll-contain p-0.5 @3xl/settings:max-h-[max(12rem,calc(100dvh-23rem))] ${searching ? '' : 'hidden @3xl/settings:block'}`}>
          {groups.map((group) => <div key={group.id} data-midone-settings-group>
            <h2 className={isClassic ? 'text-2xs font-bold text-slate-500 px-1 mb-1' : 'text-xs font-bold text-slate-600 px-2 mb-1'}>{group.label}</h2>
            <div data-madar-tabs className={`grid gap-1 ${searching ? 'grid-cols-1' : 'grid-cols-2 sm:grid-cols-3 @3xl/settings:grid-cols-1'}`}>
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = item.id === section;
                const btnClass = isClassic
                  ? `text-start min-h-11 px-2.5 py-1.5 @3xl/settings:pointer-fine:min-h-9 rounded-lg border transition-colors flex items-center gap-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600 ${active ? 'bg-blue-50 border-blue-600 text-blue-900 font-bold' : 'bg-white border-slate-200 @3xl/settings:border-transparent @3xl/settings:bg-transparent text-slate-700 hover:bg-white hover:border-slate-300'}`
                  : `text-start min-h-11 px-2.5 py-1.5 @3xl/settings:pointer-fine:min-h-9 rounded-lg border transition-colors flex items-center gap-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-blue-600 ${active ? 'bg-blue-50 border-blue-500 text-blue-900 font-bold' : 'bg-white border-slate-200 @3xl/settings:border-transparent text-slate-700 hover:bg-slate-50 hover:text-slate-900'}`;
                return <button key={item.id} type="button" aria-current={active ? 'page' : undefined} aria-describedby={searching ? `settings-hint-${item.id}` : undefined} onClick={() => onChange(item.id, searching)} className={btnClass}>
                  <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-blue-700' : 'text-slate-500'}`} aria-hidden={true} />
                  <span className="min-w-0 flex-1 leading-snug">
                    {item.label}
                    {searching && <span id={`settings-hint-${item.id}`} aria-hidden="true" className="mt-0.5 block text-xs font-normal text-slate-700">{item.hint}</span>}
                  </span>
                  {counts[item.id] !== undefined && <span className={`text-xs tabular-nums ${isClassic ? 'text-slate-600' : active ? 'rounded-md bg-white/80 px-1.5 py-0.5 font-bold text-blue-800' : 'text-slate-500'}`}>{counts[item.id]}</span>}
                </button>;
              })}
            </div>
          </div>)}
        </div>
      </nav>
    </div>
  );
};

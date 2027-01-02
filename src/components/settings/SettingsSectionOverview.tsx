import { ArrowDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { settingsSectionLabel, type SettingsSection } from './SettingsNav';
import { useUiStyle } from '../../hooks/useUiStyle';

const context: Record<SettingsSection, string> = {
  station: 'بيانات المؤسسة مشتركة بين المحطات. راجع الحسابات من إدارة المستخدمين والأدوار.',
  stations: 'عدّل بيانات كل محطة وروابطها، واضبط أنواع خطوات التكليفات المستخدمة في المؤسسة.',
  departments: 'اضبط تبعية القسم ومحطاته ورئيسه. اختر قسمًا في المخطط لعرض تفاصيله وتعديلها.',
  structure: 'اختر محطة أو قسمًا من المخطط لعرض التفاصيل وإجراءات النقل والترتيب والحذف.',
  workLog: 'اختر قسمًا أو قالبًا مؤسسيًا لإدارة نماذج الإنجاز والحقول والمهلة والاعتماد.',
  editorial: 'خصّص افتراضات التحرير لكل محطة. تبقى القوالب ودليل الأسلوب وقاموس النطق مشتركة.',
  bulletins: 'خصّص حالات التحرير للأخبار والبرامج، وأنواع النشرات ومسميات الفقرات والشارات.',
  categories: 'اجمع المواضيع المتقاربة تحت تصنيف رئيسي. تساعد ألوان التصنيفات على تمييزها في مكتب الأخبار.',
  sources: 'حرّر بيانات الوكالة أو افتح إعدادات RSS في صفها لاختبار الخلاصة.',
  'project-types': 'حدّد الأنواع المتاحة للفريق وترتيبها والقالب الأولي لكل لوحة. تبقى أعمدة المشاريع السابقة كما أعدّها أصحابها.',
  'programme-types': 'أضف أنواع البرامج التي تستخدمها القناة في نماذج الإعداد وتصفية قائمة البرامج.',
  production: 'صمّم مسارات العمل ضمن القواعد المعتمدة، واضبط قوائم الإنتاج المستخدمة في البرامج والنشرات.',
  airDisplay: 'تسري افتراضات الكنترول والاستديو على العرض التشغيلي. مراجعة تعديلات النص المحلي تتم عند عودة الاتصال.',
  datetime: 'اضبط تنسيق التاريخ والتقويم والساعة للمحطة. المنطقة الزمنية في قسم المؤسسة والفريق.',
  monitor: 'راجع حالة الخادم والتخزين والجلسات النشطة والمهام الدورية.',
  modules: 'راجع نطاق الإتاحة قبل الحفظ. يمكن تطبيق القاعدة على المؤسسة أو تخصيصها لمحطة أو قسم.',
  cg: 'اختر المحطة قبل ضبط جسر الجرافيك. اختبار الاتصال يستخدم بيانات الربط المحفوظة.',
  ograf: 'اضبط محرّر OGraf الخارجي وخدمة فحص القوالب. بعد نجاح الفحص يراجع القالب شخص آخر من المحطة والقسم قبل استخدامه في الأخبار.',
  system: 'اضبط سياسة المراسلات وراجع أمان الخادم والنسخ الاحتياطي.',
  ai: 'أضف مفاتيح المزوّدين، واضبط سياسة المساعد وحدود استخدامه عبر المؤسسة.',
  storage: 'أدر حسابات التخزين ووجهات تصفّح الملفات، واضبط الحفظ والنسخ وروابط الرفع.',
  data: 'اضبط الاحتفاظ بالمحذوفات. راجع ملف التصدير والبيانات التجريبية قبل أي إجراء حذف أو استيراد.',
  preferences: 'تُطبّق تفضيلات العرض فورًا في هذا المتصفح.',
};

const scope: Partial<Record<SettingsSection, string>> = {
  preferences: 'هذا المتصفح',
  station: 'إعداد مشترك للمؤسسة',
  stations: 'حسب المحطة',
  departments: 'حسب القسم',
  workLog: 'حسب القسم أو قالب المؤسسة',
  modules: 'المؤسسة أو المحطة أو القسم',
  cg: 'حسب المحطة',
  ograf: 'المؤسسة',
  editorial: 'المؤسسة أو محطة محدّدة',
  system: 'خادم مدار',
  ai: 'المؤسسة',
};

type Target = readonly [id: string, label: string];
const destinations: Partial<Record<SettingsSection, readonly Target[]>> = {
  station: [['identity', 'بيانات البث'], ['directory', 'الفريق والصلاحيات']],
  editorial: [['identity', 'الافتراضات التحريرية'], ['news-templates', 'قوالب الأخبار'], ['stylebook', 'دليل الأسلوب والنشر'], ['pronunciation', 'قاموس النطق']],
  production: [['workflow', 'مصمم مسارات العمل'], ['production-lists', 'الموارد والأسماء']],
  system: [['security', 'الأمان والخادم'], ['messages', 'سياسة المراسلات'], ['backup', 'النسخ والاستعادة'], ['updates', 'تحديثات مدار']],
  ai: [['ai-workspace-assistant', 'مساعد مساحة العمل'], ['ai-providers', 'مزوّدو الذكاء الاصطناعي'], ['ai-service', 'إعدادات خدمة الذكاء الاصطناعي'], ['ai-workspace-local', 'نماذج المحادثة'], ['ai-connection', 'فحص الاتصال'], ['ai-accounts', 'ربط حسابات الذكاء الاصطناعي'], ['ai-quality', 'الأسلوب والتعليمات وجودة المساعد']],
  data: [['trash', 'مدد الاحتفاظ'], ['import-export', 'التصدير والاستعادة'], ['demo-data', 'البيانات التجريبية']],
};

export function SettingsSectionOverview({ section, omit = [], actions }: { section: SettingsSection; omit?: string[]; actions?: ReactNode }) {
  const { isClassic, style } = useUiStyle();
  const targets = destinations[section]?.filter(([id]) => !omit.includes(id));
  const jump = (id: string) => {
    const target = document.getElementById('settings-panel-' + id);
    if (!target) return;
    target.scrollIntoView({ block: 'start' });
    target.focus({ preventScroll: true });
  };
  if (isClassic) {
    return <div className="grid min-w-0 gap-2 border-b border-slate-200 pb-3">
      {scope[section] && <p className="text-xs text-slate-700"><strong className="me-1">نطاق الإعداد</strong>{scope[section]}</p>}
      <p className="max-w-prose text-sm leading-relaxed text-slate-700">{context[section]}</p>
      {actions && <div className="workspace-actions flex min-w-0 flex-wrap items-center gap-2 pt-1">{actions}</div>}
      {targets && targets.length > 1 && <nav aria-label="الانتقال داخل القسم" className="workspace-actions flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        {targets.map(([id, label]) => <button type="button" key={id} onClick={() => jump(id)}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-600">
          {label}<ArrowDown size={14} aria-hidden="true" className="shrink-0" />
        </button>)}
      </nav>}
    </div>;
  }
  return <div data-midone-settings-overview className="grid min-w-0 gap-2.5 rounded-2xl border border-slate-200 bg-white p-3 sm:p-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 flex-[1_1_17rem] space-y-1">
        {style === 'midone' && <h2 data-midone-current-section className="text-lg font-bold text-slate-900">إعدادات: {settingsSectionLabel(section)}</h2>}
        {scope[section] && (
          <p className="inline-flex max-w-full flex-wrap items-center gap-1.5 text-xs font-medium text-slate-600">
            <span>نطاق الإعداد:</span>
            <span className="font-semibold text-slate-900">{scope[section]}</span>
          </p>
        )}
        <p className="max-w-prose text-sm leading-relaxed text-slate-700">{context[section]}</p>
      </div>
      {actions && <div className="workspace-actions flex min-w-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
    {targets && targets.length > 1 && (
      <nav aria-label="الانتقال داخل القسم" className="workspace-actions flex min-w-0 flex-wrap items-center gap-2 border-t border-slate-200 pt-2.5">
        {targets.map(([id, label]) => (
          <button
            type="button"
            key={id}
            onClick={() => jump(id)}
            className="inline-flex min-h-11 flex-auto sm:flex-initial items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs font-bold text-blue-800 transition-colors hover:border-blue-300 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-600"
          >
            <span>{label}</span>
            <ArrowDown size={14} aria-hidden="true" className="shrink-0" />
          </button>
        ))}
      </nav>
    )}
  </div>;
}

export function SettingsPanelTarget({ id, children }: { id: string; children: ReactNode }) {
  return <div id={'settings-panel-' + id} tabIndex={-1} className="min-w-0 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-600">
    {children}
  </div>;
}

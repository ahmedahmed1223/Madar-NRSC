/** Screens captured on the demo workspace with seeded records. */
interface GuideFigure {
  file: string;
  caption: string;
  layout?: 'mobile';
}

export const GUIDE_FIGURES: Partial<Record<string, GuideFigure[]>> = {
  'start-rail': [
    { file: 'shortcuts-mobile.png', caption: 'تخصيص القائمة المبسّطة على الهاتف. ابحث باسم الصفحة أو القسم، اسحب الاختصارات من المقبض ثم احفظ الترتيب.', layout: 'mobile' },
  ],
  'journey-assignment': [
    { file: 'tasks-desktop.png', caption: 'المهام على الحاسوب. ابدأ بـ«إسناد مهمة جديدة» أو افتح «الموحّد» لمراجعة أنواع العمل المسندة إليك.' },
    { file: 'cards-desktop.png', caption: 'التكليفات على الحاسوب. استخدم «تكليف من قالب» للإنشاء، و«متابعة اليوم» لمراجعة العمل المتعطل والمتأخر.' },
  ],
  'journey-work-log': [
    { file: 'work-log-mobile.png', caption: 'سجل العمل على الجوال. تظهر «إضافة إنجاز» و«الإنجازات السابقة» و«تقرير إنجازي» أعلى مساحة العمل.', layout: 'mobile' },
  ],
  'journey-news': [
    { file: 'news-desktop.png', caption: 'الأخبار على الحاسوب. ابدأ من «إنشاء خبر جديد»، ثم تابع الحالة من تبويبات المسودات والمراجعة والنشر.' },
  ],
  'journey-program': [
    { file: 'episodes-desktop.png', caption: 'الحلقات على الحاسوب. يعرض الجدول الموعد وعدد الفقرات والضيوف وحالة الجاهزية. افتح مساحة العمل لإعداد حلقة محددة.' },
  ],
  'journey-air': [
    { file: 'air-desktop.png', caption: 'وضع الهواء في محطة الاختبار. اختر الحلقة أو النشرة وراجع الجاهزية. زر «بدء البث» معطّل هنا لأن الحلقة بلا فقرات.' },
  ],
  'journey-field-offline': [
    { file: 'offline-mobile.png', caption: 'خيارات الحماية عند تجهيز سجل العمل يدويًا على الجوال.', layout: 'mobile' },
  ],
};

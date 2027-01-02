import { useState, type ReactNode } from 'react';
import { ArrowLeft, Check, ChevronDown, Clapperboard, Copy, Download, Layers, MonitorDown, MonitorUp } from 'lucide-react';
import { PrompterSetup } from '../components/rundown/PrompterControl';
import { action, surface } from '../components/monitorRoom/styles';
import { copyTextToClipboard } from '../services/clipboard';
import { studioAccess, studioInstaller, studioVersion, playoutDownload, previousStudioRelease, previousStudioVersion, studioArchives } from '../services/studioApps';
import { GRAPHICS_CONTROL_NAV } from '../shared/navigation';
import type { User } from '../types';

const link = 'inline-flex items-center gap-2 min-h-11 text-sm font-bold text-teal-800 hover:underline dark:text-teal-300';
const external = { target: '_blank', rel: 'noopener noreferrer' };

function AppRow({ icon: Icon, title, screenshot, description, tools, children }: {
  icon: typeof Layers; title: string; screenshot: string; description: string; tools: ReactNode; children: ReactNode;
}) {
  return <article className="grid min-w-0 gap-x-4 px-4 pt-3 pb-1 sm:grid-cols-[1fr_auto] sm:px-5">
    <div className="flex min-w-0 items-start gap-3">
      <Icon className="mt-0.5 shrink-0 text-teal-800 dark:text-teal-300" size={22} aria-hidden />
      <div>
        <h2 className="font-bold">{title}</h2>
        <p className="mt-1 text-sm leading-6 text-slate-600">{description}</p>
      </div>
    </div>
    <div className="mt-3 flex max-w-full flex-wrap items-center gap-2 max-sm:flex-col max-sm:items-stretch sm:mt-1 sm:max-w-64 sm:justify-end sm:self-start xl:max-w-lg">
      {tools}
    </div>
    <details className="group min-w-0 sm:col-span-2 sm:ms-9">
      <summary aria-label={'خطوات التثبيت — ' + title} className={link + ' cursor-pointer list-none [&::-webkit-details-marker]:hidden'}>
        <ChevronDown size={16} aria-hidden className="group-open:rotate-180" />خطوات التثبيت
      </summary>
      <ol className="mb-3 list-decimal space-y-1 ps-5 text-sm leading-7 text-slate-700 [overflow-wrap:anywhere] [&_bdi]:inline-block [&_bdi]:max-w-full">{children}</ol>
      <a className={link} {...external} href={'/studio-help/' + screenshot + '.png'}>صورة توضيحية من التدريب — {title}</a>
    </details>
  </article>;
}

export function StudioAppsView({currentUser, onNavigate}: {currentUser: User; onNavigate: (path: string) => void}) {
  const {playout, graphics, prompter} = studioAccess(currentUser);
  const [copied, setCopied] = useState<boolean>();
  const origin = window.location.origin;
  if (!playout && !graphics && !prompter) return null;
  return <section className="mx-auto max-w-5xl space-y-4 py-2" aria-labelledby="studio-apps-title">
    <header>
      <h1 className="text-xl font-bold text-slate-900" id="studio-apps-title">تطبيقات الاستوديو</h1>
      <p className="mt-1 text-sm leading-6 text-slate-600">ثبّت برامج ويندوز معًا أو نزّل نسخة محمولة من كل برنامج تحتاجه.</p>
    </header>
    <div className={surface + ' flex flex-wrap items-center justify-between gap-x-6 px-4 pt-3 pb-1 sm:px-5 sm:py-3'}>
      <div className="min-w-0 flex-1 basis-72">
        <h2 className="font-bold">مدير الاستوديو <bdi dir="ltr">{studioVersion}</bdi> لويندوز 64 بت</h2>
        <p className="mt-1 text-sm leading-6 text-slate-600">اختر البرامج ومجلد التثبيت. يمكنك تحديث برنامج واحد أو إصلاحه أو استعادة نسخته السابقة. قبل التحديث أنهِ البرنامج من أيقونته بجوار الساعة.</p>
        <a className={link} href={previousStudioRelease + 'MadarStudioSetup-Windows-x64.exe'} {...external}>
          المثبّت السابق <bdi dir="ltr">{previousStudioVersion}</bdi> عند تعذّر التنزيل
        </a>
      </div>
      <div className="mt-2 flex items-center max-sm:w-full max-sm:flex-col sm:mt-0 sm:gap-4">
        <a href={studioInstaller} {...external} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-teal-800 px-4 py-2 text-sm font-bold text-white hover:bg-teal-900 max-sm:w-full">
          <MonitorDown size={18} aria-hidden /> تنزيل المثبّت
        </a>
        <a href={studioInstaller + '.sha256'} {...external} className={link + ' text-xs'}>بصمة الملف <bdi>SHA-256</bdi></a>
      </div>
    </div>
    <div className={surface + ' divide-y divide-slate-200'}>
      {playout && <AppRow screenshot="playout" title="تشغيل المواد" icon={Clapperboard}
        description="رتّب قائمة التشغيل وعاين الفيديو والصوت ثم شغّل يدويًا أو بموعد."
        tools={<a href={playoutDownload} {...external} className={action}><Download size={17} aria-hidden />تنزيل Playout</a>}>
        <li>فكّ ضغط الحزمة كاملة وشغّل <bdi>MadarPlayout.exe</bdi>. افتح «المتطلبات» لفحص تجهيزات الجهاز.</li>
        <li>اختر «من مدار» وأدخل عنوان الموقع، ثم اختر النشرة أو الحلقة بتاريخها وجهّز الملفات محليًا.</li>
        <li>للتدريب دون إرسال شغّل <bdi>MadarTraining.cmd</bdi> من المجلد نفسه. تأكد من ظهور «تدريب محلي». زر × يخفي النافذة ويُبقي البرنامج قيد التشغيل.</li>
      </AppRow>}
      {graphics && <AppRow screenshot="graphics" title="كنترول الجرافيك" icon={Layers}
        description="جهّز البنرات وعاين طبقات الجرافيك وتحكّم بدخول كل طبقة وخروجها."
        tools={<>
          <a href="/api/v1/graphics-control/ograf/installer" {...external} className={action}>
            <Download size={17} aria-hidden />تنزيل الجرافيك مع OGraf
          </a>
          <button type="button" className={link} onClick={() => onNavigate('/' + GRAPHICS_CONTROL_NAV)}>كنترول النشرات <ArrowLeft size={16} aria-hidden /></button>
        </>}>
        <li>فكّ ضغط الحزمة واترك الملفات معًا. افتح <bdi>MadarGraphics.exe</bdi> للكنترول أو <bdi>OGraf/MadarStudio.exe</bdi> لقوالب OGraf.</li>
        <li>اربط البرنامج بحسابك أو جهاز الاستوديو، ثم اختر القائمة وراجع الطبقات في المعاينة قبل عرضها.</li>
        <li><a className={link} href={studioArchives.Graphics.url} {...external}>حزمة الجرافيك الأصلية للمدير دون اتصال</a></li>
      </AppRow>}
      {prompter && <AppRow screenshot="prompter" title="ملقّن مدار" icon={MonitorUp}
        description="اعرض النص للمذيع وتَحكّم في السرعة وحجم الخط والانتقال بين الفقرات."
        tools={<>
          <PrompterSetup hideHint />
          <button type="button" className={link} onClick={() => onNavigate('/prompter-control')}>فتح الملقّن <ArrowLeft size={16} aria-hidden /></button>
        </>}>
        <li>على الهاتف أو الحاسوب اختر «تثبيت الملقّن» واتبع إرشادات المتصفح. يمكنك القراءة من الويب مباشرة.</li>
        <li>لويندوز فكّ الضغط واترك <bdi dir="ltr">MadarPrompter.exe</bdi> بجوار <bdi dir="ltr">madar-origin.json</bdi> ليتعرّف على الموقع.</li>
        <li>اضبط سرعة القراءة وحجم الخط وعرض النص وتباعد السطور. في «إعدادات العرض» افتح «تخطيطات محفوظة» واكتب اسم المذيع ثم اضغط «حفظ الحالي».</li>
        <li>اختر التخطيط ثم «تعيين افتراضي» للجلسة المقبلة. للتبديل الآن أوقف التمرير وافصل المزامنة ثم اختر «تطبيق على الشاشات».</li>
        <li><a className={link} href={studioArchives.Prompter.url} {...external}>حزمة الملقّن الأصلية للمدير دون اتصال</a></li>
      </AppRow>}
    </div>
    <details className={surface + ' px-4 text-sm leading-6 sm:px-5'}>
      <summary className="min-h-11 cursor-pointer py-3 font-bold">كيف أزامن الفقرات بين البرامج؟</summary>
      <ol className="list-decimal space-y-2 pb-4 ps-5">
        <li>افتح النشرة نفسها في البرامج المطلوبة. تحتاج المتابعة إلى تطابق معرّفات النشرة والقصص.</li>
        <li>من «مزامنة الاستوديو» في Playout اختر الجهاز نفسه أو مجلدًا مشتركًا. استخدم المصدر ذاته في «ربط التشغيل» بالملقّن و«ربط الاستوديو» بالجرافيك.</li>
        <li>فعّل «متابعة الفقرات» في الملقّن وابدأ القراءة. جرّب الانتقال إلى قصة تالية، وراجع عناصرها في معاينة الجرافيك قبل عرضها. لا يبدأ البث بمجرد الربط.</li>
      </ol>
    </details>
    <footer className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-700">
      <span>عنوان الربط</span><bdi className="break-all font-mono" dir="ltr">{origin}</bdi>
      <button type="button" className={link} onClick={async () => {
        try { setCopied(await copyTextToClipboard(origin)); } catch { setCopied(false); }
      }}>
        {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />} نسخ العنوان
      </button>
      <span role="status">{copied === undefined ? '' : copied ? 'نُسخ العنوان' : 'حدّد العنوان وانسخه يدويًا'}</span>
      <p className="basis-full">للتثبيت دون اتصال، ضع ملفات ZIP الأصلية في مجلد باسم <bdi dir="ltr">{studioVersion}</bdi> بجوار المدير. اضغط <bdi>F1</bdi> في البرنامج لفتح المساعدة. تبقى صلاحيات الحساب والمحطة كما هي.</p>
    </footer>
  </section>;
}

import { ExternalLink, FileText, Newspaper, Tv } from 'lucide-react';
import { PrompterSetup, webPath } from '../components/rundown/PrompterControl';
import { RbacService } from '../services/rbacService';
import type { User } from '../types';

export function PrompterView({ currentUser }: { currentUser: User }) {
  const sources = [
    { kind: 'bulletin', label: 'فتح قائمة النشرات', icon: Newspaper },
    { kind: 'episode', label: 'فتح قائمة الحلقات', icon: Tv },
  ] as const;
  return <section aria-labelledby="prompter-title" className="mx-auto max-w-4xl space-y-5 py-2">
    <header className="flex items-center gap-3">
      <img src="/prompter/prompter.svg" width="56" height="56" alt="" />
      <div>
        <h1 id="prompter-title" className="text-xl font-bold text-slate-900">ملقّن مدار</h1>
        <p className="mt-1 text-sm text-slate-600">افتح النص المعتمد في تبويب مستقل وتحكّم بشاشة المذيع.</p>
      </div>
    </header>
    <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6">
      <h2 className="font-bold text-slate-900">ابدأ القراءة</h2>
      <div className="flex flex-wrap gap-3">
        {sources.map(({ kind, label, icon: Icon }) => RbacService.canOpenPrompter(currentUser, kind) &&
          <a key={kind} href={webPath + '?catalog=' + kind} target="_blank" rel="noopener noreferrer"
            className="inline-flex min-h-16 flex-1 basis-60 items-center gap-3 rounded-xl bg-teal-800 px-4 py-3 font-bold text-white hover:bg-teal-900">
            <Icon aria-hidden size={22} />{label}<ExternalLink className="ms-auto" aria-hidden size={16} />
          </a>)}
      </div>
      {!currentUser.stationId && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
        يتطلب عرض القوائم ربط حسابك بمحطة. يمكنك فتح ملف محلي أو استخدام «تحكم القارئ» من داخل الملقّن في الرانداون.
      </p>}
      <a href={webPath} target="_blank" rel="noopener noreferrer"
        className="inline-flex min-h-11 items-center gap-2 text-sm font-bold text-blue-800 hover:underline">
        <FileText size={18} aria-hidden /> فتح الملقّن لاستيراد ملف أو لصق نص
      </a>
    </div>
    <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6">
      <h2 className="font-bold text-slate-900">الملقّن على جهازك</h2>
      <p className="text-sm text-slate-600">ثبّت نسخة الويب إذا أتاح المتصفح ذلك، أو نزّل برنامج ويندوز المرتبط بهذا الموقع.</p>
      <div className="flex flex-wrap gap-3 max-sm:flex-col"><PrompterSetup /></div>
    </div>
  </section>;
}

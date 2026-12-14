import { useState } from 'react';
import { ArrowDownToLine, CornerDownLeft, X } from 'lucide-react';

export type StepContext = {
  screen: string;
  sources: number;
  domain?: 'news' | 'programmes';
  draft: string;
  answer?: string;
};

// Never interpolate a document, a draft or the previous answer in a starter.
export function suggestedStep({ screen, sources, domain, draft, answer }: StepContext) {
  const text = (draft.trim() || answer || '').slice(0, 12000);
  if (sources > 1) return ['قارن المصادر', 'قارن ما أرفقته فقط. اعرض الاختلافات مع الإسناد والتوقيت وميّز التصحيحات اللاحقة.'];
  if (domain === 'programmes' && /ضيف|ضيوف|مقابلة|حوار/.test(text))
    return ['جهّز أسئلة متابعة', 'اقترح سؤال متابعة لكل محور. اترك معلومات الضيف غير المثبتة كأسئلة للتحقق.'];
  if (domain === 'programmes' && (screen === 'rundown' || /دقيق|ثوان|مدة|فقرات/.test(text)))
    return ['راجع توقيت الفقرات', 'تحقّق من مجموع مدد الفقرات وحدّد الفراغ أو التجاوز. اسأل عن المدة المستهدفة إن لم أذكرها.'];
  if (/[0-9٠-٩]/.test(text))
    return ['دقّق الأرقام', 'اعرض الأرقام مع مصادرها كما وردت وحدّد ما يحتاج إلى توثيق. لا تستنتج أرقامًا جديدة.'];
  if (sources || screen === 'wires') return ['راجع الإسناد', 'حدّد الادعاءات التي تحتاج إلى مصدر ثان وافصلها عن الوقائع الموثقة.'];
  if (screen === 'bulletins') return ['جهّز نسخة للمذيع', 'اقترح نصًا سهل القراءة على الهواء، مع مواضع الوقف والحفاظ على المعنى والإسناد.'];
  if (domain === 'programmes') return ['ابنِ خطة الحلقة', 'اسألني عن الجمهور والمدة والهدف ثم اقترح محاور موزّعة على زمن الحلقة.'];
  if (domain === 'news') return ['راجع قبل التسليم', 'راجع وضوح المقدمة والإسناد، ثم اقترح عنوانًا محايدًا دون إضافة وقائع.'];
  return answer ? ['راجع النتيجة', 'ما النقاط التي تحتاج إلى تأكيد؟ اقترح خطوة عملية واحدة للمتابعة.']
    : ['ابدأ من الهدف', 'ساعدني في تحديد الهدف بسؤال واحد ثم اقترح خطوات عملية مختصرة.'];
}

export function NextStep({ context, disabled, insert }: {
  context: StepContext; disabled: boolean; insert: (text: string) => void;
}) {
  const [label, prompt] = suggestedStep(context);
  const [dismissed, setDismissed] = useState('');
  if (dismissed === label || context.draft.includes(prompt)) return null;
  return <div className="aiw-next-step" role="group" aria-label="اقتراح استباقي">
    <button type="button" title={prompt} disabled={disabled || context.draft.length + prompt.length + 1 > 12000}
      onClick={() => insert(prompt)}>
      {context.draft ? <ArrowDownToLine size={16} aria-hidden /> : <CornerDownLeft size={16} aria-hidden />}
      {label}
    </button>
    <span>اقتراح محلي · يُضاف للمسودة فقط</span>
    <button type="button" aria-label="إخفاء الاقتراح" onClick={() => setDismissed(label)}><X size={16} aria-hidden /></button>
  </div>;
}

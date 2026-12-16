import { useEffect, useRef, useState } from 'react';
import type { AiServiceTextRoute } from '../../shared/aiServicePreferences';
import type { WorkspaceDisclosureReview } from '../../shared/aiWorkspaceGeneration';

export const providerName = {
  gemini: 'Gemini', openai: 'OpenAI', openrouter: 'OpenRouter', anthropic: 'Anthropic',
  deepseek: 'DeepSeek', custom: 'مزوّد مخصص', ollama: 'محلي',
};
export const routeKey = ({ provider, model }: AiServiceTextRoute) => provider + '/' + model;

export function WorkspaceDisclosure({ route, data, decide, canRemember }: {
  canRemember?: boolean;
  route: AiServiceTextRoute; data: WorkspaceDisclosureReview; decide: (accept: boolean, remember?: boolean) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [remember, setRemember] = useState(false);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const last = data.messages.at(-1);
  return <dialog dir="rtl" ref={ref} className="aiw-disclosure" aria-labelledby="aiw-disclosure-title"
    onCancel={event => { event.preventDefault(); decide(false, false); }}>
    <header>
      <h2 id="aiw-disclosure-title" className="text-lg font-bold">مراجعة الإرسال إلى {providerName[route.provider]}</h2>
      <bdi className="text-sm text-slate-600">{route.model}</bdi>
      <p className="mt-2 text-sm">سيُرسل النص المعروض إلى المزوّد. للمواد الحساسة اختر نموذجًا محليًا.</p>
    </header>
    <div className="aiw-review-body">
      {data.webSearch && <p className="mb-3 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm leading-6 text-blue-900">
        {data.requireWebSearch
          ? <><strong>بحث الويب الآن</strong> · سيطلب مدار من OpenAI البحث عبر الإنترنت لهذه الرسالة فقط. قد تُضاف رسوم البحث. </>
          : <><strong>بحث الويب التلقائي</strong> · قد يستخدم OpenAI رسالتك للبحث عبر الإنترنت بتكلفة إضافية. </>}
        {data.providerBilling && ' تطبّق تعرفة المزوّد، وقد تتجاوز التكلفة تقدير مدار. '}
        لن نرسل سجل المحادثة أو الذاكرة أو بيانات المشروع أو المرفقات. احذف أي بيانات حساسة من رسالتك قبل التأكيد.
      </p>}
      <strong>رسالتك</strong>
      <p dir="auto">{last?.content}</p>
      {data.messages.length > 2 && <details open>
        <summary>الرسائل السابقة ({data.messages.length - 2})</summary>
        {data.messages.slice(1, -1).map((message, i) => <div key={i}>
          <strong>{message.role === 'assistant' ? 'المساعد' : 'أنت'}</strong>
          <p dir="auto">{message.content}</p>
        </div>)}
      </details>}
      <details open={data.instructionLabels.length > 1}>
        <summary>{data.instructionLabels.join('، ')}</summary>
        <p dir="auto">{data.messages[0].content}</p>
      </details>
      {canRemember && <label className="mt-2 flex min-h-11 cursor-pointer items-center gap-2 text-xs text-slate-700">
        <input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)} />
        {data.sessionScope ? <span>موافقة واحدة للجلسة مع هذا النموذج في مساحة العمل الحالية. أرسل رسائلي التالية وسياق كل محادثة مفعّل دون تكرار السؤال.
          {data.sessionWeb && ' يشمل بحث الويب بالسؤال الحالي فقط وقد تضاف رسوم.'}
          {data.sessionContext && ' يشمل ما أختار إرفاقه من مصادر وتعليمات وذاكرة.'}
          {' يمكنك إلغاء الموافقة من خيارات المحادثة.'}</span> : 'تثبيت الموافقة لهذه المحادثة طالما لم يتغيّر السياق أو المزوّد'}
      </label>}
    </div>
    <footer>
      <button className="border border-slate-300" type="button" onClick={() => decide(false, false)}>إلغاء</button>
      <button type="button" className="bg-blue-700 text-white" onClick={() => decide(true, remember)}>تأكيد الإرسال</button>
    </footer>
  </dialog>;
}

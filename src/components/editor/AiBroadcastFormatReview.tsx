import { useEffect, useRef, useState } from 'react';
import { Clipboard, FileText, Film, Mic, Sparkles } from 'lucide-react';
import { bulletinStoryChoices, bulletinStoryOptionLabel, readSeconds, type BulletinTypeSettings } from '../../shared/bulletins';
import { plainText } from '../../shared/newsWorkflow';
import { buildCopilotRequest, type AiEditorPatch, type AiProviderId } from '../../shared/aiReview';
import { checkEditorialStyleCompliance } from '../../shared/editorialStyleCheck';
import type { StylebookRules } from '../../shared/editorialStylebook';
import { createCopilotCaller } from '../../services/copilot';
import { apiFetch } from '../../services/http';
import { AiEditComparison } from './AiEditComparison';

const field = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900';
const button = 'inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-semibold disabled:opacity-50';

function scriptHtml(text: string) {
  const paragraph = document.createElement('p');
  paragraph.textContent = text;
  return paragraph.outerHTML;
}

type BroadcastAiDraft = {
  formatCode: string;
  title: string;
  anchorIntro: string;
  voiceOver: string[];
  soundbiteCue: string;
  estimatedSeconds: number;
  notes: string[];
  content: string;
};

export function AiBroadcastFormatReview({ original, settings, stylebook, current, onApply }: {
  original: Required<Pick<AiEditorPatch, 'title' | 'summary' | 'content'>>;
  settings?: BulletinTypeSettings;
  stylebook?: StylebookRules;
  current: () => boolean;
  onApply: (patch: AiEditorPatch) => void;
}) {
  const options = bulletinStoryChoices(settings).filter(item => ['VO', 'SOT', 'PKG', 'VOSOT'].includes(item.base));
  const [choiceId, choose] = useState(options[0]?.id ?? '');
  const [lead, setLead] = useState(plainText(original.summary) || plainText(original.content).split(/\n+/)[0]?.slice(0, 600) || '');
  const [media, setMedia] = useState('');
  const [quote, setQuote] = useState('');
  const [inPoint, setInPoint] = useState('');
  const [outPoint, setOutPoint] = useState('');
  const [targetSeconds, setTargetSeconds] = useState(45);
  const [notice, setNotice] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiDraft, setAiDraft] = useState<BroadcastAiDraft | null>(null);
  const aiAbort = useRef<AbortController | null>(null);
  const [callCopilot] = useState(createCopilotCaller);
  useEffect(() => () => aiAbort.current?.abort(), []);

  const choice = options.find(item => item.id === choiceId);
  if (!choice) return null;
  const voiceover = choice.base === 'VO' || choice.base === 'VOSOT';
  const soundbite = choice.base === 'SOT' || choice.base === 'VOSOT';
  const timecode = /^(?:[0-9]{1,2}:)?[0-5]?[0-9]:[0-5][0-9](?:[.,][0-9]{1,3})?$/;
  const clock = (value: string) => value.trim().replace(/[٠-٩۰-۹]/g,
    digit => String(digit.charCodeAt(0) - (digit >= '۰' ? 0x6f0 : 0x660))).replace(/[،٫,]/g, '.');
  const seconds = (value: string) => value.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
  const markIn = clock(inPoint), markOut = clock(outPoint);
  const validTime = timecode.test(markIn) && timecode.test(markOut) && seconds(markOut) > seconds(markIn);
  const intro = lead.trim();
  const body = plainText(original.content);
  const narration = voiceover ? (intro && body.startsWith(intro) ? body.slice(intro.length).trim() : body) : '';
  const spoken = [intro, narration].filter(Boolean);
  const needs = [
    ...(!lead.trim() ? ['نص المذيع'] : []),
    ...(!media.trim() ? ['مرجع المادة المصوّرة'] : []),
    ...(soundbite && !quote.trim() ? ['نص التصريح من المصدر'] : []),
    ...(soundbite && !validTime ? ['نقطتا الدخول والخروج بترتيب صحيح'] : []),
  ];
  const patch = { content: spoken.map(scriptHtml).join('') };
  const aiStyleReport = aiDraft && stylebook ? checkEditorialStyleCompliance(plainText(aiDraft.content), stylebook) : null;
  const beforeSeconds = readSeconds(plainText(original.content));

  const generateWithAi = async () => {
    if (aiAbort.current || !current()) {
      if (!current()) setNotice('تغيّرت نسخة التحرير. أعد فتح القالب قبل التوليد.');
      return;
    }
    const controller = new AbortController();
    aiAbort.current = controller;
    setAiBusy(true);
    setNotice('');
    try {
      const status = await apiFetch<{
        defaultProvider: AiProviderId | null;
        providers: { id: AiProviderId; model: string }[];
        featureProviders?: Record<string, { provider: AiProviderId; model: string } | null | undefined>;
        featurePolicyRevision?: string;
      }>('/api/v1/ai/status?workspace=newsroom', { signal: controller.signal });
      const route = status.featureProviders?.BROADCAST_FORMAT;
      if (route === null) {
        setNotice('توليد قوالب البث معطّل في إعدادات الخدمة.');
        return;
      }
      const provider = route?.provider ?? status.defaultProvider ?? '';
      if (!provider) {
        setNotice('لا يوجد مزوّد ذكاء اصطناعي مفعّل لتوليد قالب البث.');
        return;
      }
      const payload = buildCopilotRequest({
        mode: 'BROADCAST_FORMAT',
        provider,
        localOnly: false,
        title: original.title,
        summary: original.summary,
        content: original.content,
        formatCode: choice.base as 'VO' | 'SOT' | 'VOSOT' | 'PKG',
        targetSeconds,
      });
      if (!payload) return;
      const response = await callCopilot<{ data: BroadcastAiDraft & { type: string } }>({
        ...payload,
        workspace: 'newsroom',
        featurePolicyRevision: status.featurePolicyRevision,
      }, controller.signal);
      if (controller.signal.aborted) return;
      if (response.data?.type !== 'BROADCAST_FORMAT') {
        setNotice('تعذّر قراءة صيغة البث المقترحة.');
        return;
      }
      setAiDraft(response.data);
    } catch (err) {
      if (!controller.signal.aborted) {
        setNotice(err instanceof Error ? err.message : 'تعذّر توليد قالب البث بالذكاء الاصطناعي.');
      }
    } finally {
      if (aiAbort.current === controller) {
        aiAbort.current = null;
        setAiBusy(false);
      }
    }
  };

  return <section className="space-y-4 rounded-lg border border-slate-200 p-3" aria-label="قوالب الصياغة للبث">
    <div className="flex min-w-0 items-baseline justify-between gap-3">
      <h3 className="font-bold text-slate-900">قالب الصياغة للبث</h3>
      <span className="shrink-0 text-sm text-slate-600">قراءة تقديرية {readSeconds(spoken.join(' '))} ث</span>
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="grid gap-1 text-sm font-semibold">نوع القالب
        <select className={field} value={choiceId} onChange={event => { choose(event.target.value); setNotice(''); setAiDraft(null); }}>
          {options.map(option => <option key={option.id} value={option.id}>{bulletinStoryOptionLabel(option)}
            {option.id === 'VO' && option.code === 'VO' ? ' / OOV' : ''}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-sm font-semibold">المدة المستهدفة (بالثواني)
        <input className={field} type="number" min={10} max={300} step={5} value={targetSeconds}
          onChange={event => setTargetSeconds(Math.max(10, Math.min(300, Number(event.target.value) || 45)))} />
      </label>
    </div>
    <p className="text-sm text-slate-600">{choice.hint}</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={button + ' border-blue-300 bg-blue-50 text-blue-900'} disabled={aiBusy} onClick={() => void generateWithAi()}>
        <Sparkles size={16} aria-hidden="true" />{aiBusy ? 'جارٍ صياغة القالب بالذكاء الاصطناعي…' : `توليد صيغة ${choice.base} بالذكاء الاصطناعي`}
      </button>
    </div>
    {aiDraft && (
      <div className="space-y-2 rounded-xl border border-blue-200 bg-blue-50/60 p-3 text-sm" aria-label="معاينة صيغة البث المقترحة">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-blue-950">
          <span>المقترح لصيغة <bdi>{aiDraft.formatCode}</bdi></span>
          <span>قبل: {beforeSeconds} ث ← بعد: {readSeconds(plainText(aiDraft.content))} ث (تقدير: {aiDraft.estimatedSeconds} ث)</span>
        </div>
        {aiDraft.anchorIntro && <p className="font-semibold text-slate-900">مقدمة المذيع: {aiDraft.anchorIntro}</p>}
        {aiDraft.voiceOver.length > 0 && (
          <ul className="list-disc space-y-1 ps-5 text-slate-800">
            {aiDraft.voiceOver.map((line, i) => <li key={i}>{line}</li>)}
          </ul>
        )}
        {aiDraft.soundbiteCue && <p className="text-xs text-slate-700">إشارة الصوت/المصدر: {aiDraft.soundbiteCue}</p>}
        {aiDraft.notes.length > 0 && <p className="text-xs text-slate-600">ملاحظات: {aiDraft.notes.join(' · ')}</p>}
        {aiStyleReport && (
          <p className={`text-xs font-semibold ${aiStyleReport.count > 0 ? 'text-amber-800' : 'text-emerald-700'}`}>
            {aiStyleReport.count > 0 ? `تنبيهات الدليل الأسلوبي: ${aiStyleReport.count}` : '✓ متوافق مع الدليل الأسلوبي'}
          </p>
        )}
        <AiEditComparison before={original} patch={{ content: aiDraft.content }} />
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button + ' border-blue-700 bg-blue-700 text-white'}
            onClick={() => current() ? onApply({ content: aiDraft.content }) : setNotice('تغيّرت نسخة التحرير. أعد فتح القالب قبل الإدراج.')}>
            اعتماد الصيغة في المسودة
          </button>
          <button type="button" className={button + ' bg-white text-slate-700'} onClick={() => {
            if (aiDraft.anchorIntro) setLead(aiDraft.anchorIntro);
            if (aiDraft.soundbiteCue && soundbite && !quote.trim()) setQuote(aiDraft.soundbiteCue);
          }}>تعبئة حقول القالب</button>
          <button type="button" className={button + ' bg-white text-slate-600'} onClick={() => setAiDraft(null)}>إلغاء المقترح</button>
        </div>
      </div>
    )}
    <label className="grid gap-1 text-sm font-semibold"><span className="flex items-center gap-2"><Mic size={16} aria-hidden="true" />نص المذيع</span>
      <textarea aria-label="نص المذيع" className={field} rows={3} maxLength={4000} value={lead} onChange={event => setLead(event.target.value)} />
    </label>
    <label className="grid gap-1 text-sm font-semibold"><span className="flex items-center gap-2"><Film size={16} aria-hidden="true" />مرجع المادة المصوّرة</span>
      <input aria-label="مرجع المادة المصوّرة" value={media} onChange={event => setMedia(event.target.value)} maxLength={300} className={field} placeholder="عنوان المادة أو معرفها في الأرشيف" />
    </label>
    {soundbite && <div className="space-y-3">
      <label className="grid gap-1 text-sm font-semibold">نص التصريح من المصدر
        <textarea className={field} rows={2} maxLength={3000} value={quote} onChange={event => setQuote(event.target.value)} />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="grid gap-1 text-sm font-semibold">نقطة الدخول
          <input className={field} dir="ltr" inputMode="decimal" placeholder="00:12" value={inPoint} maxLength={16} onChange={event => setInPoint(event.target.value)} />
        </label>
        <label className="grid gap-1 text-sm font-semibold">نقطة الخروج
          <input className={field} dir="ltr" inputMode="decimal" placeholder="00:26" value={outPoint} maxLength={16} onChange={event => setOutPoint(event.target.value)} />
        </label>
      </div>
    </div>}
    {needs.length > 0 && <p className="text-sm text-amber-900">يحتاج القالب إلى {needs.join('، ')}.</p>}
    {spoken.length > 0 && <AiEditComparison before={original} patch={patch} />}
    {notice && <p role="status" className="text-sm text-slate-700">{notice}</p>}
    <div className="flex flex-wrap gap-2">
      <button type="button" className={button + ' border-blue-700 bg-blue-700 text-white'} disabled={!!needs.length}
        onClick={() => current() ? onApply(patch) : setNotice('تغيّرت نسخة التحرير. أعد فتح القالب قبل الإدراج.')}>
        <FileText size={16} aria-hidden="true" />إدراج نص المذيع في المتن
      </button>
      <button type="button" className={button} disabled={!!needs.length} onClick={() => {
        if (!current()) { setNotice('تغيّرت نسخة التحرير. أعد فتح القالب قبل النسخ.'); return; }
        const notes = [bulletinStoryOptionLabel(choice), ...spoken, 'المادة المصوّرة · ' + media.trim(),
          ...(soundbite ? [inPoint + ' – ' + outPoint, quote.trim()] : [])];
        void navigator.clipboard.writeText(notes.join('\n\n')).then(() => setNotice('نُسخ مخطط القالب.'))
          .catch(() => setNotice('تعذّر الوصول إلى الحافظة.'));
      }}><Clipboard size={16} aria-hidden="true" />نسخ مخطط القالب</button>
    </div>
  </section>;
}

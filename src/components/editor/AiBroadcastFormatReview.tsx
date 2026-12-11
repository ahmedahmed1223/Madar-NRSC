import { useState } from 'react';
import { Clipboard, FileText, Film, Mic } from 'lucide-react';
import { bulletinStoryChoices, bulletinStoryOptionLabel, readSeconds, type BulletinTypeSettings } from '../../shared/bulletins';
import { plainText } from '../../shared/newsWorkflow';
import type { AiEditorPatch } from '../../shared/aiReview';
import { AiEditComparison } from './AiEditComparison';

const field = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900';
const button = 'inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-semibold disabled:opacity-50';

function scriptHtml(text: string) {
  const paragraph = document.createElement('p');
  paragraph.textContent = text;
  return paragraph.outerHTML;
}

export function AiBroadcastFormatReview({ original, settings, current, onApply }: {
  original: Required<Pick<AiEditorPatch, 'title' | 'summary' | 'content'>>;
  settings?: BulletinTypeSettings;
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
  const [notice, setNotice] = useState('');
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

  return <section className="space-y-4 rounded-lg border border-slate-200 p-3" aria-label="قوالب الصياغة للبث">
    <div className="flex min-w-0 items-baseline justify-between gap-3">
      <h3 className="font-bold text-slate-900">قالب الصياغة للبث</h3>
      <span className="shrink-0 text-sm text-slate-600">قراءة تقديرية {readSeconds(spoken.join(' '))} ث</span>
    </div>
    <label className="grid gap-1 text-sm font-semibold">نوع القالب
      <select className={field} value={choiceId} onChange={event => { choose(event.target.value); setNotice(''); }}>
        {options.map(option => <option key={option.id} value={option.id}>{bulletinStoryOptionLabel(option)}
          {option.id === 'VO' && option.code === 'VO' ? ' / OOV' : ''}</option>)}
      </select>
    </label>
    <p className="text-sm text-slate-600">{choice.hint}</p>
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

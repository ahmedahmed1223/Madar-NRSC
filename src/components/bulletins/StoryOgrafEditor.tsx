import { useState } from 'react';
import { Captions, Download, ExternalLink, Film, Plus, X } from 'lucide-react';
import { ografCueError, storyOgrafTemplates, type StoryOgrafCue } from '../../shared/ografStory';
import { StoryOgrafPreview } from './StoryOgrafPreview';
import { parseOgrafTimeMs } from '../../shared/ografTime';

interface Props {
  cue?: StoryOgrafCue;
  duration?: number;
  hasClip: boolean;
  mediaUrl?: string;
  editable: boolean;
  disabled: boolean;
  onChange: (cue?: StoryOgrafCue) => void;
  onExport?: () => Promise<void>;
  designer?: { url?: string };
}

const fieldClass = 'mt-1 min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900';
const actionClass = 'inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-300 px-3 text-xs font-bold text-blue-700 disabled:opacity-50';

function OgrafTimeInput({ value, editable, onChange }: {
  value: number; editable: boolean; onChange: (ms: number) => void;
}) {
  const [entry, setEntry] = useState<{ value: number; text: string }>();
  const text = entry?.value === value ? entry.text : value < 0 ? '' : String(value / 1000);
  return <input className={fieldClass} dir="ltr" type="text" readOnly={!editable}
    autoComplete="off" placeholder="00:00" value={text} onChange={event => {
      const text = event.target.value;
      const next = parseOgrafTimeMs(text) ?? -1;
      setEntry({ value: next, text });
      onChange(next);
    }} />;
}

export function StoryOgrafEditor({ cue, duration, hasClip, mediaUrl, editable, disabled, onChange, onExport, designer }: Props) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const template = storyOgrafTemplates.find(item => item.id === cue?.templateId) ?? storyOgrafTemplates[0];
  const issue = ografCueError(cue && { ...cue, title: cue.title.trim(), subtitle: cue.subtitle.trim() }, duration, hasClip);
  const set = (patch: Partial<StoryOgrafCue>) => { if (cue) onChange({ ...cue, ...patch }); };
  return <fieldset id="story-ograf" className="min-w-0 space-y-3 rounded-xl border border-slate-200 p-3" disabled={disabled}>
    <legend className="px-1 text-xs font-bold text-slate-700"><Captions aria-hidden className="me-1 inline size-4 text-blue-700" />جرافيك OGraf للقصة</legend>
    {designer && <div className="flex flex-wrap items-center gap-2">
      {designer.url ? <a className={actionClass} href={designer.url} target="_blank" rel="noopener noreferrer">
        <ExternalLink aria-hidden className="size-4" />فتح مصمّم قوالب OGraf
      </a> : <p className="text-xs text-slate-600">مصمّم OGraf Studio غير مهيّأ لهذه البيئة. تبقى القوالب الافتراضية متاحة.</p>}
    </div>}
    {!cue ? (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-slate-600">قالب اختياري يعرض شارةً مرتبطة بوقت الفيديو. لا يغيّر الشارات الحالية.</p>
        {editable && <button type="button" className={actionClass} onClick={() => onChange({
          templateId: template.id, title: '', subtitle: '', inMs: 0, outMs: Math.min(5000, Math.floor((duration || 5) * 1000)),
        })}><Plus aria-hidden className="size-4" />إضافة قالب OGraf</button>}
      </div>
    ) : <>
      <div className="grid min-w-0 gap-2 sm:grid-cols-2">
        <label className="min-w-0 text-xs font-bold text-slate-700 sm:col-span-2">قالب OGraf
          <select className={fieldClass} value={cue.templateId} disabled={!editable} onChange={e => set({ templateId: e.target.value })}>
            {storyOgrafTemplates.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        {(['title', 'subtitle'] as const).map(key => <label key={key} className="min-w-0 text-xs font-bold text-slate-700">
          {template.schema.properties[key].title}
          <input className={fieldClass} dir="auto" value={cue[key]} maxLength={template.schema.properties[key].maxLength} readOnly={!editable}
            onChange={e => set({ [key]: e.target.value })} />
        </label>)}
        <label className="min-w-0 text-xs font-bold text-slate-700">بداية الظهور (ثوانٍ)
          <OgrafTimeInput value={cue.inMs} editable={editable} onChange={inMs => set({ inMs })} />
        </label>
        <label className="min-w-0 text-xs font-bold text-slate-700">نهاية الظهور (ثوانٍ)
          <OgrafTimeInput value={cue.outMs} editable={editable} onChange={outMs => set({ outMs })} />
        </label>
        <p className="text-xs text-slate-600 sm:col-span-2">أدخل الثواني أو الدقائق والثواني، مثل 04:30.</p>
      </div>
      {issue && <p id="story-ograf-hint" className="text-xs text-amber-800">{issue}</p>}
      {!mediaUrl && <p className="text-xs text-slate-600">المعاينة فوق الفيديو متاحة لملفات مكتبة مدار المحلية فقط. لا يجلب OGraf رابط فيديو خارجيًا.</p>}
      <div className="flex flex-wrap gap-2">
        {mediaUrl && <button type="button" className={actionClass} disabled={!!issue} aria-expanded={previewOpen && !issue}
          onClick={() => setPreviewOpen(open => !open)}><Film aria-hidden className="size-4" />
          {previewOpen ? 'إخفاء معاينة OGraf' : 'معاينة فوق الفيديو'}
        </button>}
        {editable && <button type="button" className={actionClass} onClick={() => { setPreviewOpen(false); onChange(undefined); }}>
          <X aria-hidden className="size-4" />إزالة قالب OGraf
        </button>}
        {onExport && <button type="button" className={actionClass} disabled={exporting}
          onClick={() => {
            if (exporting) return;
            setExporting(true); setExportError('');
            void onExport().catch((error: unknown) => setExportError(error instanceof Error ? error.message : 'تعذّر تنزيل حزمة OGraf.')).finally(() => setExporting(false));
          }}><Download aria-hidden className="size-4" />{exporting ? 'جارٍ تجهيز الحزمة…' : 'تنزيل حزمة OGraf المعتمدة'}</button>}
      </div>
      {exportError && <p role="alert" className="text-xs text-rose-700">{exportError}</p>}
      {previewOpen && mediaUrl && !issue && <StoryOgrafPreview key={mediaUrl} mediaUrl={mediaUrl} cue={cue} />}
    </>}
  </fieldset>;
}

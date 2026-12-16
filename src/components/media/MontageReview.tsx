import { useEffect, useRef, useState } from 'react';
import { montageTimecode } from './montageTime';
import { reviewMontage, type MontageDraft, type MergeChoices, type MergeField } from './mediaProjectMerge';

const labels: Partial<Record<MergeField, string>> = { title: 'اسم المشروع', description: 'الوصف', clips: 'ترتيب المقاطع وتوقيتاتها', order: 'ترتيب المقاطع' };
function detail(draft: MontageDraft, key: MergeField) {
  if (key === 'title') return draft.title;
  if (key === 'description') return draft.shared?.description || 'بلا وصف';
  return draft.clips.length ? <ol className="max-h-48 overflow-y-auto">
    {draft.clips.filter(clip => !key.startsWith('cut:') || key === 'cut:' + clip.mediaId).map((clip, i) => <li key={clip.id}>
      {i + 1}. {clip.source === 'archive' && clip.label} <bdi dir="ltr">{montageTimecode(clip.startMs)} – {montageTimecode(clip.endMs)}</bdi>
    </li>)}
  </ol> : 'بلا مقاطع';
}

export function MontageReview({ baseline, local, latest, apply }: {
  baseline: string; local: MontageDraft; latest: MontageDraft; apply: (draft: MontageDraft) => void;
}) {
  const [choices, setChoices] = useState<MergeChoices>({});
  const panel = useRef<HTMLElement>(null);
  useEffect(() => { panel.current?.focus(); }, []);
  const result = reviewMontage(JSON.parse(baseline), local, latest, choices);
  if (!result) return <p role="alert">تعذّرت مطابقة نسختَي المشروع. احتفظ بتعديلاتك وراجع المقاطع في مَشهد.</p>;
  return <section ref={panel} tabIndex={-1} className="space-y-3 rounded-lg border border-blue-300 bg-blue-50 p-3 text-sm text-slate-900" aria-label="مراجعة تعديلات الفريق">
    <h3 className="font-bold">مراجعة تعديلات الفريق</h3>
    <p>جمعنا التعديلات المستقلة. {result.conflicts.length > 0 && 'اختر النسخة المطلوبة لكل تعارض. '}تُطبّق النتيجة في المحرّر فقط حتى تضغط «حفظ المشروع».</p>
    {result.conflicts.map(key => <fieldset key={key}>
      <legend className="font-semibold">{labels[key] || 'توقيت المقطع'}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {(['local', 'latest'] as const).map(choice => <div className="min-w-0 rounded border border-slate-300 bg-white px-3 pb-2 wrap-anywhere" key={choice}>
          <label className="flex min-h-11 cursor-pointer items-center gap-2 font-semibold">
            <input type="radio" name={'resolve-' + key} checked={choices[key] === choice}
              onChange={() => setChoices({ ...choices, [key]: choice })} />
            {choice === 'local' ? 'تعديلاتي' : 'نسخة الفريق'}
          </label>
          {detail(choice === 'local' ? local : latest, key)}
        </div>)}
      </div>
    </fieldset>)}
    {result.resolved && <details>
      <summary className="cursor-pointer py-2 font-semibold">معاينة نتيجة الدمج</summary>
      {(['title', 'description', 'clips'] as const).map(key => <div key={key} className="wrap-anywhere"><strong>{labels[key]}</strong> {detail(result.draft, key)}</div>)}
    </details>}
    <button type="button" disabled={!result.resolved} onClick={() => apply(result.draft)}
      className="min-h-11 rounded-lg bg-blue-700 px-3 font-bold text-white disabled:opacity-50">تطبيق الدمج في المحرّر</button>
  </section>;
}

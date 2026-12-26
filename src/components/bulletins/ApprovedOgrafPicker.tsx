import { useEffect, useState } from 'react';
import { listApprovedGraphics, type GraphicsLibraryItem } from '../../services/graphicsStudioDraftsApi';
import type { ApprovedOgrafReference } from '../../shared/ografStory';
import { OgrafInstancesEditor, type InstancesProps } from './OgrafInstancesEditor';

export function ApprovedOgrafPicker({ value, onChange, editable, instances }: {
  value: ApprovedOgrafReference | null;
  onChange: (ref: ApprovedOgrafReference | null) => void;
  editable: boolean;
  instances?: InstancesProps;
}) {
  const [list, setList] = useState<GraphicsLibraryItem[]>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!editable) return;
    const controller = new AbortController();
    setFailed(false);
    setList(undefined);
    void listApprovedGraphics(controller.signal).then(result => {
      if (!controller.signal.aborted) setList(result.items);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [editable, retry]);

  const selected = list?.find(item => item.id === value?.candidateId && item.revision === value.revision);
  return <><fieldset className={'min-w-0 space-y-2 rounded-xl border border-slate-200 p-3 ' + (instances?.workspace ? 'order-last' : '')}>
    <legend className="px-1 text-xs font-bold text-slate-700">قوالب استوديو الجرافيك</legend>
    {editable && <label className="block text-xs font-bold text-slate-700">
      قالب من مكتبة الجرافيك المعتمدة
      <select className="mt-1 min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal text-slate-900"
        value={value?.candidateId ?? ''} disabled={!list}
        onChange={event => {
          if (!event.target.value) { onChange(null); return; }
          const item = list?.find(template => template.id === event.target.value);
          if (item) onChange({ candidateId: item.id, revision: item.revision });
        }}>
        <option value="">دون قالب من الاستوديو</option>
        {value && !selected && <option value={value.candidateId} disabled>النسخة المثبتة · مراجعة {value.revision}</option>}
        {list?.filter(item => item.id !== value?.candidateId || item.revision === value.revision)
          .map(item => <option key={item.id} value={item.id}>{item.name} · مراجعة {item.revision}</option>)}
      </select>
    </label>}
    {editable && failed && <p role="alert" className="text-xs text-rose-700">
      تعذّر فتح القائمة. لا يتغيّر القالب المحفوظ.
      {' '}<button type="button" className="text-blue-700 underline" onClick={() => setRetry(attempt => attempt + 1)}>إعادة المحاولة</button>
    </p>}
    {editable && !failed && !list && <p role="status" className="text-xs text-slate-600">جارٍ تحميل القوالب المعتمدة…</p>}
    {editable && list?.length === 0 && <p className="text-xs text-slate-600">لا توجد قوالب معتمدة في نطاقك.</p>}
    {!editable && value && <p className="text-xs text-slate-600">قالب مثبت · مراجعة {value.revision}</p>}
    <p className="text-xs text-slate-600">يحفظ الاختيار إصدار القالب ثابتًا ولا يعرضه على الهواء.</p>
  </fieldset>
  {instances && (editable || instances.items.length > 0 || instances.primaryCue) &&
    <OgrafInstancesEditor {...instances} editable={editable} list={list} />}
  </>;
}

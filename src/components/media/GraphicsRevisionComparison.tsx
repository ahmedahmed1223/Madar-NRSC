import { useEffect, useState } from 'react';
import { getApprovedGraphicsFields, listGraphicsRevisions, type GraphicsLibraryItem } from '../../services/graphicsStudioDraftsApi';
import { ografEditorialFieldsSchema, type OgrafEditorialFields } from '../../shared/ografEditorialFields';
import { GraphicsPreview } from './GraphicsCanvas';

type Revision = Awaited<ReturnType<typeof getApprovedGraphicsFields>> & { fields: OgrafEditorialFields };

export function GraphicsRevisionComparison({ left, right }: { left: GraphicsLibraryItem; right: GraphicsLibraryItem }) {
  const [pair, setPair] = useState<Revision[]>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setPair(undefined);
    setError(false);
    const load = async (item: GraphicsLibraryItem) => {
      const details = await getApprovedGraphicsFields(item.id, controller.signal);
      if (details.revision !== item.revision) throw new Error('Revision mismatch');
      return { ...details, fields: ografEditorialFieldsSchema.parse(details.fields) };
    };
    void Promise.all([load(left), load(right)]).then(result => {
      if (!controller.signal.aborted) setPair(result);
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [left.id, left.revision, right.id, right.revision]);

  if (error) return <p role="alert">تعذّر التحقق من حقول إحدى المراجعتين. حدّث قائمة القوالب.</p>;
  if (!pair) return <p role="status">جارٍ قراءة المراجعتين…</p>;
  const [previous, next] = pair;
  const keys = new Set([...previous.fields, ...next.fields].map(field => field.key));
  const describe = (field?: OgrafEditorialFields[number]) => field
    ? field.label + ' · ' + (field.required ? 'مطلوب' : 'اختياري') + ' · ' + field.minLength + ' إلى ' + field.maxLength + ' حرفًا' : 'غير موجود';
  return <section aria-label="فروق المراجعات" className="min-w-0 space-y-2 text-sm">
    <div className="grid gap-3 sm:grid-cols-2">{[left, right].map((item, index) => <div key={item.id} className="min-w-0 break-words">
      <p className="font-bold">{item.name} · مراجعة {item.revision}</p>
      {pair[index].document && <GraphicsPreview document={pair[index].document} />}
    </div>)}</div>
    {keys.size === 0 ? <p>لا توجد حقول تحرير في المراجعتين.</p> : <ul className="divide-y divide-slate-200">
      {[...keys].map(key => {
        const a = previous.fields.find(field => field.key === key);
        const b = next.fields.find(field => field.key === key);
        const state = !a ? 'مضاف' : !b ? 'محذوف' : describe(a) !== describe(b) ? 'معدّل' : 'مطابق';
        return <li className="break-words py-2" key={key}>
          <strong>{state} · <bdi dir="ltr">{key}</bdi></strong>
          <p>مراجعة {left.revision} · {describe(a)}</p>
          <p>مراجعة {right.revision} · {describe(b)}</p>
        </li>;
      })}
    </ul>}
    <p className="text-xs text-slate-600">المقارنة للقراءة فقط. تبقى المواد مرتبطة بالمراجعة التي اختارها المحرّر.</p>
  </section>;
}

export function GraphicsRevisionHistory({ item }: { item: GraphicsLibraryItem }) {
  const [options, setOptions] = useState<GraphicsLibraryItem[]>();
  const [choice, setChoice] = useState('');
  useEffect(() => {
    if (!item.templateId) return;
    const controller = new AbortController();
    void listGraphicsRevisions(item.templateId, controller.signal).then(items => {
      if (!controller.signal.aborted) setOptions(items.filter(other => other.id !== item.id));
    }).catch(() => { if (!controller.signal.aborted) setOptions([]); });
    return () => controller.abort();
  }, [item.id, item.templateId]);
  if (!options) return <p role="status">جارٍ تحميل سجل المراجعات…</p>;
  if (!options.length) return <p role="status">تعذّر الوصول إلى مراجعات أخرى. حدّث القائمة.</p>;
  const other = options.find(entry => entry.id === choice) ?? options[0];
  return <div className="w-full min-w-0 space-y-2 rounded-lg bg-slate-50 p-3">
    <label className="block text-sm">مقارنة المراجعة {item.revision} مع
      <select className="block min-h-11 max-w-full rounded-lg border border-slate-300 bg-white px-2" value={other.id} onChange={event => setChoice(event.target.value)}>
        {options.map(entry => <option key={entry.id} value={entry.id}>{entry.name} · مراجعة {entry.revision}{entry.folder === 'archive' && ' · مؤرشفة'}</option>)}
      </select>
    </label>
    <GraphicsRevisionComparison key={other.id} left={item.revision < other.revision ? item : other}
      right={item.revision < other.revision ? other : item} />
  </div>;
}

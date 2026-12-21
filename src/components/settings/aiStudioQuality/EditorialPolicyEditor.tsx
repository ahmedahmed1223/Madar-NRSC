import { useMemo, useState } from 'react';
import {
  editorialRules, policyActions, policyKinds, suggestedPolicyTerms,
  type EditorialRule, type StationPolicy,
} from '../../../shared/aiEditorialPolicy';
import { useSettingsFormGuard } from '../../../hooks/useSettingsFormGuard';

const control = 'min-h-11 min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 disabled:opacity-50';

export function EditorialPolicyEditor({ policy, examples, busy, publish }: {
  policy: StationPolicy;
  examples: { domain: string; material: string }[];
  busy: boolean;
  publish: (payload: StationPolicy & { action: 'publish-policy' }) => void;
}) {
  const [draft, setDraft] = useState(policy.rules);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(policy.rules);
  const suggestions = useMemo(() => suggestedPolicyTerms(examples.filter(item => item.domain === policy.domain)
    .map(item => item.material)), [examples, policy.domain]);
  function change(next: EditorialRule[]) {
    setConfirmed(false);
    setDraft(next);
    setError('');
  }
  useSettingsFormGuard(dirty, busy || loading, () => change(policy.rules));
  function update(index: number, patch: Partial<EditorialRule>) {
    change(draft.map((item, i) => i === index ? { ...item, ...patch } : item));
  }
  async function importFile(file: File) {
    setLoading(true);
    try {
      if (!/\.json$/i.test(file.name) || file.size > 32768) throw new Error();
      const imported = editorialRules.parse(JSON.parse(await file.text()));
      change(editorialRules.parse([...draft, ...imported]));
    } catch { setError('اختر ملف JSON صالحًا حتى 32 كيلوبايت. راجع تكرار العبارات والحد الأقصى 16 قاعدة.'); }
    finally { setLoading(false); }
  }
  const valid = editorialRules.safeParse(draft);
  const add = (phrase: string) => change([...draft, { phrase, action: 'warn', kind: 'term' }]);
  return <details className="min-w-0 rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-900">
    <summary className="cursor-pointer py-3 font-bold">
      سياسات المحطة · {policy.domain === 'news' ? 'الأخبار' : 'البرامج'} · {policy.rules.length} قاعدة نافذة
    </summary>
    <fieldset disabled={busy || loading} className="min-w-0 space-y-3">
      <p>المحطة <bdi>{policy.stationId}</bdi> · الإصدار {policy.revision}. تُرفق القواعد بطلبات التوليد في هذا المجال. تجنّب إدخال معلومات سرية.</p>
      {draft.map((rule, i) => <div key={i} className="grid min-w-0 gap-2 md:grid-cols-[1fr_9rem_12rem_auto]">
        <input className={control} dir="auto" aria-label={'عبارة القاعدة ' + (i + 1)} maxLength={70} value={rule.phrase}
          placeholder="مصطلح أو موضوع أو اسم مصدر" onChange={e => update(i, { phrase: e.target.value })} />
        <select className={control} aria-label={'نوع القاعدة ' + (i + 1)} value={rule.kind}
          onChange={e => update(i, { kind: e.target.value as EditorialRule['kind'] })}>
          {Object.entries(policyKinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <select className={control} aria-label={'إجراء القاعدة ' + (i + 1)} value={rule.action}
          onChange={e => update(i, { action: e.target.value as EditorialRule['action'] })}>
          {Object.entries(policyActions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <button type="button" className={control} onClick={() => change(draft.filter((_, n) => n !== i))}>إزالة</button>
      </div>)}
      <button type="button" className={control} disabled={draft.length >= 16} onClick={() => add('')}>إضافة قاعدة</button>
      <details>
        <summary className="cursor-pointer py-3">استيراد ملف سياسات أو اقتراح عبارات من أمثلة معتمدة</summary>
        <p>أضف ملف JSON إلى المسودة وفق المثال التالي. الأنواع المتاحة term وsensitive وsource والإجراء warn أو supervisor.</p>
        <code dir="ltr" className="block break-all">{'[{"phrase":"مصدر مجهول","kind":"source","action":"supervisor"}]'}</code>
        <input className="my-3 block w-full" aria-label="استيراد ملف سياسات" type="file" accept=".json,application/json"
          onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void importFile(file); }} />
        <p>عبارات متكررة في مثالين معتمدين على الأقل من قسمك. اختر لمراجعتها في المسودة.</p>
        <div className="flex flex-wrap gap-2">{suggestions.map(word => <button key={word} type="button" className={control}
          disabled={draft.length >= 16 || draft.some(item => item.phrase === word)} onClick={() => add(word)}>{word}</button>)}
          {!suggestions.length && <span>لا توجد اقتراحات بعد.</span>}</div>
      </details>
      {error && <p role="alert" className="text-rose-800">{error}</p>}
      {!valid.success && <p role="status" className="text-amber-800">اكتب عبارة من حرفين إلى 70 حرفًا دون تكرار أو رموز خاصة.</p>}
      {dirty && <>
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={confirmed}
          onChange={event => setConfirmed(event.target.checked)} />راجعتُ التعديلات وأوافق على تطبيقها في المحطة</label>
        <div className="flex flex-wrap gap-2">
          <button className="min-h-11 rounded-lg bg-blue-700 px-3 text-white disabled:opacity-50" type="button"
            disabled={!valid.success || !confirmed} onClick={() => publish({ ...policy, rules: draft, action: 'publish-policy' })}>
            نشر السياسة
          </button>
          <button className={control} type="button" onClick={() => change(policy.rules)}>إلغاء التعديلات</button>
        </div>
      </>}
    </fieldset>
  </details>;
}

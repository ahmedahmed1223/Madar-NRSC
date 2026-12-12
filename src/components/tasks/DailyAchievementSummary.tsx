import { useEffect, useLayoutEffect, useId, useRef, useState } from 'react';
import { apiFetch } from '../../services/http';
import { copyTextToClipboard } from '../../services/clipboard';
import { dailyAchievementText, type DailyAchievementFact } from '../../shared/dailyAchievementSummary';

const button = 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50';
const endpoint = '/api/v1/work-log/daily-summary';
type Suggestion = { day: string; facts: DailyAchievementFact[]; partial: boolean; token?: string };
type Summary = Suggestion & { text: string; original: string; token: string };
type Action = 'accepted' | 'edited' | 'rejected';

export function DailyAchievementSummary() {
  const label = useId();
  const editor = useRef<HTMLTextAreaElement>(null);
  const panel = useRef<HTMLElement>(null);
  const generateButton = useRef<HTMLButtonElement>(null);
  const restoreFocusOnClose = useRef(false);
  const active = useRef<AbortController | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  useEffect(() => () => active.current?.abort(), []);
  const hasSummary = summary !== null;
  useEffect(() => {
    if (hasSummary) editor.current?.focus();
  }, [hasSummary]);
  useLayoutEffect(() => {
    if (hasSummary || !restoreFocusOnClose.current) return;
    restoreFocusOnClose.current = false;
    // The button now exists. Preserve focus if the employee moved elsewhere while saving.
    const focused = document.activeElement;
    if (focused === document.body || panel.current?.contains(focused)) generateButton.current?.focus();
  }, [hasSummary]);

  async function generate() {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setError('');
    setMessage('');
    setLoading(true);
    try {
      const suggestion = await apiFetch<Suggestion>(endpoint, { cache: 'no-store', signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!suggestion.facts.length || !suggestion.token) {
        setMessage(suggestion.partial ? 'لم نجد عملاً مؤكداً في السجلات المقروءة. راجع سجل العمل لبقية النتائج.' : 'لا توجد أعمال مؤكدة في سجل يومك بعد.');
        return;
      }
      const text = dailyAchievementText(suggestion.facts, suggestion.day, suggestion.partial);
      setSummary({ ...suggestion, token: suggestion.token, text, original: text });
    } catch {
      if (!controller.signal.aborted) setError('تعذّر إعداد الملخص من سجل العمل. يمكنك المحاولة مجددًا.');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  function close(message: string) {
    restoreFocusOnClose.current = true;
    setSummary(null);
    setError('');
    setMessage(message);
  }

  async function decide(action: Action, trigger?: HTMLButtonElement) {
    if (!summary || sending) return;
    const snapshot = summary;
    setSending(true);
    setError('');
    setMessage('');
    try {
      const receipt = await apiFetch<{ recorded?: boolean } | null>(endpoint, { method: 'POST', json: { token: snapshot.token, action } });
      if (receipt?.recorded !== true) throw new Error('لم يؤكد الخادم توثيق القرار.');
      if (action === 'rejected') {
        close('وثّق مدار رفض الاقتراح. لم يُسجّل أي إنجاز.');
      } else if (await copyTextToClipboard(snapshot.text, trigger)) {
        setMessage('وثّق مدار قرار الاستخدام ونُسخ النص. لم يُسجّل أي إنجاز.');
      } else {
        setMessage('وثّق مدار قرار الاستخدام. تعذّر النسخ التلقائي؛ يمكنك نسخ النص يدويًا.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذّر توثيق قرار الملخص.');
    } finally {
      setSending(false);
    }
  }

  return <section ref={panel} className="grid min-w-0 gap-3 rounded-xl border border-slate-200 bg-white p-3 sm:p-4" aria-labelledby={label}>
    <header className="workspace-actions flex flex-wrap items-start justify-between gap-2">
      <div className="grid min-w-0 gap-1">
        <h2 id={label} className="text-base font-semibold">اقتراح ملخص إنجاز اليوم</h2>
        <p className="text-xs text-slate-700">من أعمالك المؤكدة في سجل اليوم بتوقيت المحطة. يمكنك تعديل النص أو رفضه. يوثَّق قرارك فقط، ولا يُسجّل أو يُعتمد أي إنجاز.</p>
      </div>
      {!summary && <button type="button" ref={generateButton} disabled={loading} className={button} onClick={() => void generate()}>
        {loading ? 'جارٍ إعداد الملخص…' : 'اقتراح ملخص اليوم'}
      </button>}
    </header>
    {loading && <p role="status" className="text-xs text-slate-700">جارٍ قراءة سجل اليوم…</p>}
    {error && <p role="alert" className="text-xs text-rose-800">{error}</p>}
    {message && <p role="status" className="text-xs text-slate-700">{message}</p>}
    {summary && <>
      <label className="grid min-w-0 gap-1 text-xs font-semibold text-slate-800">
        نص الملخص المقترح
        <textarea ref={editor} rows={5} maxLength={16000} readOnly={sending}
          className="min-h-28 w-full min-w-0 rounded-lg border border-slate-300 bg-white p-3 text-sm font-normal text-slate-900"
          value={summary.text} onChange={event => {
            const text = event.currentTarget.value;
            setSummary(value => value && ({ ...value, text }));
          }} />
      </label>
      <p className="text-xs text-slate-700">لا يحفظ مدار نص المسودة أو تعديلاتك. انسخ النص إذا أردت الاحتفاظ به.</p>
      <details className="text-xs text-slate-700">
        <summary className="min-h-11 cursor-pointer py-2 font-semibold">مصادر الاقتراح ({summary.facts.length}) · <bdi>{summary.day}</bdi></summary>
        {summary.partial && <p className="text-amber-800">قُرئ جزء من السجل لكثرة النتائج. راجع سجل العمل للعرض الكامل.</p>}
        <ul className="grid gap-1 border-s-2 border-slate-200 ps-3">
          {summary.facts.map(fact => <li key={fact.key} className="break-words">{fact.title} <span className="text-slate-600">· {fact.label}</span></li>)}
        </ul>
      </details>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={sending || !summary.text.trim()} onClick={event =>
          void decide(summary.text === summary.original ? 'accepted' : 'edited', event.currentTarget)}>
          {summary.text === summary.original ? 'استخدام الملخص ونسخه' : 'استخدام النص المعدّل ونسخه'}
        </button>
        <button type="button" className={button} disabled={sending} onClick={() => void decide('rejected')}>رفض الاقتراح</button>
        {error && <button type="button" className={button} disabled={sending}
          onClick={() => close('أُغلقت المسودة دون توثيق القرار. لم يُسجّل أي إنجاز.')}>إغلاق المسودة دون توثيق</button>}
      </div>
    </>}
  </section>;
}

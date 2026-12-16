import { useState } from 'react';
import { HELP_ARTICLES } from '../../content/help';

const guide = HELP_ARTICLES.find(article => article.id === 'write-story')?.sections[0];
const button = 'min-h-11 rounded-lg border border-blue-200 bg-white px-3 font-bold text-blue-800 hover:bg-blue-50';
type Decision = { actor: string; action: string; seconds: number };

// A shared screen exercise. Neither participant needs to sign in as the other role.
export function HandoffPractice() {
  const [names, setNames] = useState(['', '']);
  const [start, setStart] = useState(0);
  const [log, setLog] = useState<Decision[]>([]);
  const [step, setStep] = useState(0);
  const [source, setSource] = useState('');
  const [blocked, setBlocked] = useState(false);
  const desk = step === 1 || step === 3;
  const actor = desk ? 'الديسك · ' + names[1] : 'المراسل · ' + names[0];
  function record(action: string, failed = false) {
    const now = performance.now();
    setLog(rows => [...rows, { actor, action, seconds: +((now - start) / 1000).toFixed(1) }]);
    setBlocked(failed);
    if (!failed) {
      setStart(now);
      setStep(step + 1);
    }
  }
  return <details className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-800">
    <summary className="cursor-pointer py-2 font-bold">بروفة تسليم بلاغ بين المراسل والديسك</summary>
    <p>تناوبا على الجهاز نفسه بأسماء تدريبية. يُحفظ التقرير في هذه الشاشة فقط ولا يُرسل خبر أو إشعار.</p>
    {!start ? <form className="mt-3 flex flex-wrap items-end gap-3" onSubmit={event => {
      event.preventDefault();
      setStart(performance.now());
    }}>
      {['المراسل', 'الديسك'].map((role, i) => <label key={role}>اسم {role}
        <input className="block min-h-11 rounded-lg border px-2" maxLength={40} value={names[i]} required
          onChange={event => setNames(names.map((name, index) => index === i ? event.target.value : name))} />
      </label>)}
      <button type="submit" disabled={!names.every(name => name.trim()) || names[0].trim() === names[1].trim()} className={button + ' disabled:opacity-50'}>بدء البروفة</button>
    </form> : <>
      {step < 4 && <div className="mt-3 space-y-2 rounded-lg bg-slate-50 p-3">
        <strong aria-live="polite">الدور الآن مع {actor}</strong>
        <p>بلاغ تدريبي · إعادة فتح الطريق صباحًا · المصدر {step < 3 ? 'غير مسجل' : source}</p>
        {step === 0 && <button type="button" className={button} onClick={() => record('التسليم الأول')}>تسليم البلاغ للديسك</button>}
        {step === 1 && <div className="flex flex-wrap gap-2">
          <button type="button" className={button} onClick={() => record('تعطل القرار بسبب غياب المصدر', true)}>اعتماد البلاغ</button>
          <button type="button" className={button} onClick={() => record('استلام وإعادة لنقص المصدر')}>إعادة للمراسل لاستكمال المصدر</button>
        </div>}
        {step === 2 && <>
          <label className="block">استعد البلاغ وأدخل مصدره من بطاقة التدريب «بلدية المدينة»
            <input className="block min-h-11 w-full rounded-lg border px-3" value={source} onChange={e => setSource(e.target.value)} />
          </label>
          <button type="button" className={button} onClick={() => source.trim() === 'بلدية المدينة'
            ? record('تصحيح المصدر والتسليم الثاني') : record('تعطل التسليم لعدم مطابقة المصدر', true)}>تصحيح وإعادة التسليم</button>
        </>}
        {step === 3 && <button type="button" className={button} onClick={() => record('استلام البلاغ المصحح')}>تأكيد استلام البلاغ المصحح</button>}
        {blocked && <div role="alert" className="rounded-lg bg-amber-50 p-3 text-amber-950">
          راجع المصدر قبل المتابعة.
          {guide && <details><summary className="cursor-pointer py-2 font-bold">الدليل · {guide.heading}</summary>
            <ol>{guide.steps.map(step => <li key={step}>{step}</li>)}</ol></details>}
        </div>}
      </div>}
      <h3 className="mt-3 font-bold">سجل التسليم والتعطل · الزمن منذ بدء الدور</h3>
      <ol>{log.map((entry, i) => <li key={i}>{entry.actor} · {entry.action} · {entry.seconds} ث</li>)}</ol>
      <button className={button} type="button" onClick={() => {
        setStep(0); setSource(''); setNames(['', '']); setBlocked(false); setLog([]); setStart(0);
      }}>مسح التقرير وإعادة البروفة</button>
    </>}
  </details>;
}

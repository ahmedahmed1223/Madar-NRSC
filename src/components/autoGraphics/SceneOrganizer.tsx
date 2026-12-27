import { useEffect, useState } from 'react';
import { ChevronsDown, ChevronsUp, Copy, ListChecks, Trash2 } from 'lucide-react';
import { confirmDialog } from '../../services/dialogs';
import { normalizeSceneText, sceneKinds, type Project, type timeline } from './project';
import { editScenes, sceneMatches, type SceneAction } from './sceneBatch';

type Props = {
  project: Project;
  items: ReturnType<typeof timeline>;
  current: number;
  seek: (time: number) => void;
  apply: (result: ReturnType<typeof editScenes>) => void;
};

export function SceneOrganizer({ project, items, current, seek, apply }: Props) {
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState<number[]>([]);
  const [seconds, setSeconds] = useState('4');
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ shots: Project['shots']; text: string }>();
  // Never keep hidden or stale checkmarks after a search, an edit or opening a different project.
  useEffect(() => {
    setSelection([]);
    setError('');
  }, [project, query]);
  const matches = items.map(({ shot }, i) => sceneMatches(shot, query) ? i : -1).filter(i => i >= 0);
  const duration = selection.reduce((n, i) => n + (items[i]?.shot.seconds ?? 0), 0);
  const choose = (indexes: number[]) => {
    setError('');
    setResult(undefined);
    setSelection(indexes);
  };
  async function edit(action: SceneAction) {
    setError('');
    setResult(undefined);
    try {
      const next = editScenes(items.map(item => item.shot), selection, action);
      if (action.type === 'delete' && !await confirmDialog({
        title: 'حذف المشاهد المحدّدة؟',
        message: 'سيُحذف ' + selection.length + ' من المشاهد بمدّة ' + duration + ' ثانية. ستصبح مدة الفيديو ' + next.duration +
          ' ثانية. تبقى مسارات الصوت كما هي. يمكنك التراجع عن الحذف.',
        danger: true, confirmLabel: 'حذف المحدد', cancelLabel: 'إلغاء', focusCancel: true,
      })) return;
      apply(next);
      setResult({ shots: next.shots, text: 'أصبح عدد المشاهد ' + next.shots.length + ' ومدة الفيديو ' + next.duration +
        ' ثانية. راجع توقيت الصوت. يمكنك التراجع بخطوة واحدة.' });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'راجع المشاهد المحددة ومددها.');
    }
  }
  return <details className="ag-options ag-organizer">
    <summary><ListChecks size={17} aria-hidden /><span>تنظيم المشاهد</span><small>بحث وتعديل جماعي</small></summary>
    <section className="ag-body" aria-label="تنظيم المشاهد">
      <input type="search" aria-label="بحث في المشاهد" placeholder="ابحث في العنوان أو النص أو الترجمة" value={query}
        onChange={e => { setQuery(e.target.value); setResult(undefined); }} />
      <div className="ag-row">
        <button type="button" disabled={!matches.length} onClick={() => choose(matches)}>{query.trim() ? 'تحديد النتائج' : 'تحديد الكل'}</button>
        <button type="button" disabled={!selection.length} onClick={() => choose([])}>إلغاء التحديد</button>
        <strong aria-live="polite">المحدّد {selection.length} من {matches.length} · {duration} ث</strong>
      </div>
      {!matches.length ? <p>لا توجد مشاهد مطابقة.</p> : <ol className="ag-scene-list">
        {matches.map(i => {
          const { shot, start, end } = items[i];
          const checked = selection.includes(i);
          const label = shot.heading || sceneKinds[shot.kind];
          const detail = shot.text || shot.caption || shot.photo?.image.credit || sceneKinds[shot.kind];
          return <li key={i} data-selected={checked}>
            <label><input type="checkbox" aria-label={'تحديد المشهد ' + (i + 1)} checked={checked}
              onChange={e => choose(e.target.checked ? [...selection, i] : selection.filter(n => n !== i))} /></label>
            <button type="button" aria-current={i === current ? 'step' : undefined}
              onClick={() => seek((start + end) / 2)} title={'معاينة المشهد ' + (i + 1) + ' · ' + label}>
              <b>{i + 1}</b><span><strong>{label}</strong>{detail !== label && <small>{detail}</small>}</span>
              <small><bdi dir="ltr">{start} – {end}</bdi> ث</small>
            </button>
          </li>;
        })}
      </ol>}
      <fieldset disabled={!selection.length} className="ag-scene-actions">
        <div className="ag-row">
          <button type="button" onClick={() => void edit({ type: 'start' })}><ChevronsUp size={15} />إلى البداية</button>
          <button type="button" onClick={() => void edit({ type: 'end' })}><ChevronsDown size={15} />إلى النهاية</button>
          <button type="button" onClick={() => void edit({ type: 'duplicate' })}><Copy size={15} />تكرار المحدد</button>
          <button type="button" onClick={() => void edit({ type: 'delete' })}><Trash2 size={15} />حذف المحدد</button>
        </div>
        <div className="ag-row">
          <label>ثوانٍ لكل مشهد<input type="text" dir="ltr" inputMode="numeric" maxLength={2} value={seconds}
            onChange={e => setSeconds(e.target.value)} /></label>
          <button type="button" className="ag-primary" onClick={() => void edit({ type: 'duration',
            seconds: /^\d+$/.test(normalizeSceneText(seconds)) ? Number(normalizeSceneText(seconds)) : NaN })}>تطبيق المدة</button>
        </div>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {result && result.shots === project.shots && <p role="status">{result.text}</p>}
    </section>
  </details>;
}

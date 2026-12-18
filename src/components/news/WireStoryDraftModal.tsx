import { useEffect, useRef, useState } from 'react';
import { Modal } from '../common/Modal';
import type { User, WireItem } from '../../types';
import { isApprover } from '../../shared/bulletins';
import { appendWireScript, prepareWireScript, wireWordCount } from '../../shared/wireStoryDraft';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { apiFetch } from '../../services/http';
import { RbacService } from '../../services/rbacService';
import { useLiveData } from '../../hooks/useLiveData';

interface Props {
  wire: WireItem;
  user: User;
  bulletinId?: string;
  onClose(): void;
  onSaved(bulletinId: string, storyId: string): void;
}
const control = 'block w-full rounded-lg border border-slate-300 bg-white p-2.5 text-sm';
const action = 'min-h-11 rounded-lg border border-blue-300 px-3 font-semibold text-blue-800 disabled:opacity-50';

export function WireStoryDraftModal({ wire, user, bulletinId, onClose, onSaved }: Props) {
  const scope = useRef(dataStore.workspaceEntryScope(user.id));
  const controller = useRef<AbortController | null>(null);
  const pending = useRef<{ bulletinId: string; storyId: string; script: string } | null>(null);
  const savingRef = useRef(false);
  const body = wire.summary?.trim() === wire.title.trim() ? '' : wire.summary?.trim() || '';
  const isCompleteFeed = wire.feedTextKind === 'content' && !wire.feedTextTruncated && !!body;
  const [text, setText] = useState(body);
  const [script, setScript] = useState(() => prepareWireScript(body));
  const [origin, setOrigin] = useState<'feed' | 'article' | 'article-excerpt'>('feed');
  const [target, setTarget] = useState(bulletinId || '');
  const [storyId, setStoryId] = useState('');
  const [loadingTarget, setLoadingTarget] = useState(false);
  useLiveData(['bulletins', 'bulletinStories']);
  const [retrieving, setRetrieving] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (!target || dataStore.collectionContextComplete('bulletins', target)) { setLoadingTarget(false); return; }
    let active = true;
    setLoadingTarget(true);
    void dataStore.loadCollectionContext('bulletins', target).catch(() => {
      if (active) setError('تعذّر تحميل قصص النشرة. اختر النشرة مجددًا بعد استقرار الاتصال.');
    }).finally(() => { if (active) setLoadingTarget(false); });
    return () => { active = false; };
  }, [target]);
  const currentScope = () => !!scope.current && scope.current === dataStore.workspaceEntryScope(user.id);
  const canEdit = RbacService.hasPermission(user, 'bulletins.edit');
  const actor = { id: user.id, role: user.role, canEdit, canApprove: RbacService.hasPermission(user, 'bulletins.approve') };
  const bulletins = apiService.getBulletins().filter(b => !b.deletedAt && (!bulletinId || b.id === bulletinId) && (canEdit || isApprover(b, actor)));
  const choices = target ? apiService.getBulletinStories(target).filter(s => s.status === 'DRAFT' && !s.killed && !s.deletedAt &&
    !s.newsId && (!s.wireId || s.wireId === wire.id)) : [];
  const existing = choices.find(s => s.id === storyId);
  const count = wireWordCount(script);
  const mayFetch = canEdit && !wire.manual && !!wire.link && !isCompleteFeed;
  const sourceUrl = wire.link && /^https?:\/\//i.test(wire.link) ? wire.link : undefined;

  const fetchArticle = async () => {
    if (!mayFetch || !currentScope() || controller.current) return;
    const request = new AbortController();
    controller.current = request;
    setRetrieving(true);
    setError('');
    try {
      const { data } = await apiFetch<{ data: { text: string; truncated: boolean } }>('/api/v1/wires/' + encodeURIComponent(wire.id) + '/article-text', {
        method: 'POST', signal: request.signal, json: {},
      });
      if (request.signal.aborted || !currentScope()) return;
      setText(data.text);
      setOrigin(data.truncated ? 'article-excerpt' : 'article');
      // Don't overwrite a text that the employee has already edited.
      setScript(current => current === prepareWireScript(text) ? prepareWireScript(data.text) : current);
    } catch (cause) {
      if (!request.signal.aborted && currentScope()) setError(cause instanceof Error ? cause.message : 'تعذّر جلب نص المصدر.');
    } finally {
      if (!request.signal.aborted) setRetrieving(false);
      if (controller.current === request) controller.current = null;
    }
  };

  const save = async () => {
    if (savingRef.current || retrieving || loadingTarget || !dataStore.collectionContextComplete('bulletins', target) || !currentScope() || !target || !script.trim()) return;
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      let attempt = pending.current;
      if (!attempt) {
        if (!bulletins.some(b => b.id === target)) throw new Error('اختر نشرة متاحة.');
        const base = storyId ? dataStore.confirmedRow('bulletinStories', storyId) : null;
        if (storyId && (!existing || !base || base.d.bulletinId !== target || base.d.status !== 'DRAFT' || base.d.deletedAt ||
          base.d.killed || base.d.newsId || (base.d.wireId && base.d.wireId !== wire.id) || base.d.script !== existing.script)) {
          throw new Error('تغيّرت المسودة؛ أعد فتح المعاينة قبل الإضافة.');
        }
        const nextScript = appendWireScript(base?.d.script || '', script);
        if (nextScript.length > 20_000) throw new Error('النص الناتج يتجاوز حد القصة. اختصره قبل الإضافة.');
        const sourceLine = 'المصدر: ' + wire.sourceName + (sourceUrl ? ' · ' + sourceUrl : '');
        const previousNotes: string = base?.d.directorNotes || '';
        const directorNotes = previousNotes.includes(sourceLine) ? previousNotes : appendWireScript(previousNotes, sourceLine);
        const saved = apiService.saveBulletinStory({ bulletinId: target, ...(storyId ? { id: storyId } : { slug: wire.title.slice(0, 200), type: 'READER' }),
          script: nextScript, directorNotes, wireId: wire.id, status: 'DRAFT' }, base || undefined);
        attempt = { bulletinId: target, storyId: saved.id, script: nextScript };
        pending.current = attempt;
      }
      const result = await dataStore.awaitWrite('bulletinStories', attempt.storyId);
      if (!result.ok) {
        if (!result.pending) pending.current = null;
        throw new Error(result.message || 'لم يؤكد مدار حفظ المسودة بعد. أعد التحقق.');
      }
      const row = dataStore.confirmedRow('bulletinStories', attempt.storyId);
      if (row?.d.deletedAt || row?.d.status !== 'DRAFT' || row?.d.script !== attempt.script || row?.d.wireId !== wire.id)
        throw new Error('لم تتطابق النسخة المحفوظة مع معاينتك. افتح القصة للتحقق قبل إعادة المحاولة.');
      pending.current = null;
      if (currentScope()) onSaved(attempt.bulletinId, attempt.storyId);
    } catch (cause) {
      if (currentScope()) setError(cause instanceof Error ? cause.message : 'تعذّر حفظ القصة.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return <Modal isOpen onClose={() => { if (!savingRef.current) onClose(); }} title="أضف للقصة · نحو ٧٠ كلمة"
    subtitle="راجع نص المذيع قبل إضافته. لا اعتماد أو نشر تلقائي." maxWidth="lg">
    <div className="space-y-3 text-sm text-slate-700">
      <h4 className="font-bold text-slate-900">{wire.title}</h4>
      <p>المصدر: {wire.sourceName}{sourceUrl && <> · <a className="text-blue-700 underline" href={sourceUrl} target="_blank" rel="noreferrer">فتح المصدر</a></>}</p>
      <p role="status">{origin === 'article' ? 'المتن من صفحة المصدر' : origin === 'article-excerpt' ? 'مقتطف من صفحة المصدر؛ تجاوز المتن حد العرض'
        : isCompleteFeed ? 'المتن كما أرسله المصدر في الخلاصة' : body ? 'النص الكامل غير متاح في الخلاصة؛ المعاينة من المقتطف' : 'وصل العنوان فقط. اجلب المتن أو أضف النص يدويًا.'}</p>
      {mayFetch && <button type="button" className={action} onClick={() => void fetchArticle()} disabled={retrieving || saving || !!pending.current}>
        {retrieving ? 'جارٍ جلب النص…' : 'جلب النص من المصدر'}
      </button>}
      {text && <details className="rounded-lg bg-slate-50 p-2">
        <summary className="cursor-pointer font-semibold">عرض النص المرجعي</summary>
        <p className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap wrap-anywhere" dir="auto">{text}</p>
      </details>}
      <label className="block font-semibold">نص المذيع المقترح
        <textarea className={control} rows={5} maxLength={20_000} dir="auto" value={script} disabled={saving || !!pending.current}
          onChange={e => setScript(e.target.value)} />
      </label>
      <p role="status">{count} كلمة · الهدف ٦٠–٨٠ كلمة؛ لا نضيف معلومات لاستكمال نص قصير.</p>
      {!bulletinId && <label className="block font-semibold">النشرة
        <select aria-label="النشرة" className={control} value={target} disabled={saving || !!pending.current} onChange={e => { setTarget(e.target.value); setStoryId(''); }}>
          <option value="">اختر نشرة</option>
          {bulletins.map(b => <option key={b.id} value={b.id}>{b.date} · {b.title}</option>)}
        </select>
      </label>}
      {target && <label className="block font-semibold">القصة
        <select aria-label="القصة" className={control} value={storyId} disabled={saving || loadingTarget || !!pending.current} onChange={e => setStoryId(e.target.value)}>
          <option value="">قصة جديدة كمسودة</option>
          {choices.map(s => <option key={s.id} value={s.id}>{s.slug}</option>)}
        </select>
      </label>}
      {loadingTarget && <p role="status">جارٍ تحميل قصص النشرة…</p>}
      {existing && <p>سيُضاف النص في نهاية المسودة، دون استبدال ما كتبه المحرر.</p>}
      {error && <p role="alert" className="text-rose-700">{error}</p>}
      <button type="button" className={action} disabled={saving || retrieving || loadingTarget || !script.trim() || !target || !dataStore.collectionContextComplete('bulletins', target)} onClick={() => void save()}>
        {saving ? 'جارٍ تأكيد الحفظ…' : pending.current ? 'أعد التحقق من الحفظ' : existing ? 'أضف إلى المسودة' : 'أنشئ مسودة قصة'}
      </button>
    </div>
  </Modal>;
}

import { useEffect, useState } from 'react';
import { Link2 } from 'lucide-react';
import { writeBrowserHistory } from '../../services/browserHistory';
import { notify } from '../../services/notify';
import { readWorkspaceView, workspaceViewLink, type SharedViewKind } from '../../services/workspaceViewLinks';
import type { SavedNewsFilterDefinition } from '../../shared/savedNewsFilters';
import type { SavedTaskFilterDefinition } from '../../services/savedTaskFilters';

type Views = { news: SavedNewsFilterDefinition; tasks: SavedTaskFilterDefinition };
const action = 'inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50';

export function ListViewSharing<Kind extends SharedViewKind>({ kind, current, onApply, canCopy = true }: {
  kind: Kind; current: Views[Kind]; onApply: (view: Views[Kind]) => void; canCopy?: boolean;
}) {
  const [shared, setShared] = useState(() => typeof window === 'undefined'
    ? null
    : readWorkspaceView(kind, window.location.hash));
  const [manualLink, setManualLink] = useState('');
  useEffect(() => {
    const read = () => setShared(readWorkspaceView(kind, window.location.hash));
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, [kind]);

  const clear = () => {
    setShared(null);
    writeBrowserHistory('replace', window.history.state, window.location.pathname + window.location.search);
  };

  async function copy() {
    const link = workspaceViewLink(window.location.origin, kind, current);
    try {
      await navigator.clipboard.writeText(link);
      notify({ type: 'success', message: 'نُسخ رابط العرض. يفتح المستلم السجلات وفق صلاحياته.' });
    } catch { setManualLink(link); }
  }

  if (!shared && !canCopy) return null;
  return <div className="flex min-w-0 flex-wrap items-center gap-2">
    {shared ? <div className="flex w-full min-w-0 flex-wrap items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 p-2" role="group" aria-label="عرض مشترك">
      <p className="grow px-1 text-sm text-blue-900">يمكنك تطبيق الأعمدة والكثافة والفلاتر المشتركة على السجلات المتاحة لحسابك.</p>
      <button type="button" className={action} onClick={() => { onApply(shared); clear(); }}>تطبيق العرض المشترك</button>
      <button type="button" className={action} onClick={clear}>تجاهل العرض</button>
    </div> : canCopy && <button type="button" className={action} onClick={() => void copy()}>
      <Link2 size={16} aria-hidden="true" /><span>نسخ رابط<span className="list-share-caption"> العرض الحالي</span></span>
    </button>}
    {manualLink && <label className="grid min-w-0 gap-1 text-xs">انسخ رابط العرض
      <input readOnly dir="ltr" className="min-h-11 w-full rounded-lg border border-slate-300 px-2" value={manualLink}
        onFocus={event => event.target.select()} />
    </label>}
  </div>;
}

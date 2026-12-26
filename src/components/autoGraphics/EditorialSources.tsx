import { useState } from 'react';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { dataStore } from '../../services/dataStore';
import { useLiveData } from '../../hooks/useLiveData';
import { matchesQuery } from '../../shared/search';
import { canCreateInfographics } from '../media/graphicsStudioNavigation';
import { eligibleArticle, eligibleStory, sourceCopy } from './sourcePolicy';

type Props = { choose: (text: string, source: string, valid: () => boolean) => Promise<void> };
function access() {
  const user = apiService.getCurrentUser();
  const scope = dataStore.foregroundScope(user.id);
  if (!scope || !user.stationId || !canCreateInfographics(user)) return;
  const news = RbacService.canOpenScreen(user,'news') && RbacService.hasPermission(user,'news.view');
  const stories = RbacService.canOpenScreen(user,'bulletins') && RbacService.hasPermission(user,'bulletins.view') &&
    RbacService.hasPermission(user,'rundown.view');
  return news || stories ? { news, stories, station:user.stationId, key:JSON.stringify([scope,user.stationId,user.departmentId]) } : undefined;
}

type Option = { label: string; id: string; revision: string; copy: string };
function sources(auth: NonNullable<ReturnType<typeof access>>, kind: 'news'|'story') {
  const rows: Option[] = [];
  const articles = auth.news ? apiService.getNews() : [];
  if (kind === 'news') {
    for (const n of articles) {
      if (!eligibleArticle(n,auth.station) || dataStore.hasPendingWrite('news',n.id)) continue;
      rows.push({ id:n.id, label:n.title, revision:n.updatedAt, copy:n.summary?.trim() || n.content });
    }
  } else if (auth.stories) {
    const lookup = new Map(articles.filter(n => !dataStore.hasPendingWrite('news',n.id)).map(n => [n.id,n]));
    const bulletins = new Map(apiService.getBulletins().filter(b => !dataStore.hasPendingWrite('bulletins',b.id)).map(b => [b.id,b]));
    for (const story of apiService.getBulletinStories()) {
      const b = bulletins.get(story.bulletinId);
      if (!b || dataStore.hasPendingWrite('bulletinStories',story.id) ||
        !eligibleStory(story,b,auth.station,story.newsId ? lookup.get(story.newsId) : undefined)) continue;
      rows.push({ id:story.id, label:story.slug + ' · ' + b.title + ' · ' + b.date,
        revision:JSON.stringify([b.updatedAt,story.updatedAt]), copy:story.script });
    }
  }
  return rows;
}

export function EditorialSources({ choose }: Props) {
  const [kind,setKind] = useState<'news'|'story'>();
  const auth = access();
  if (!auth) return null;
  return <>
    <div className="ag-row">
      {auth.news && <button type="button" aria-expanded={kind === 'news'} onClick={() => setKind(kind === 'news' ? undefined : 'news')}>خبر معتمد</button>}
      {auth.stories && <button type="button" aria-expanded={kind === 'story'} onClick={() => setKind(kind === 'story' ? undefined : 'story')}>قصة نشرة معتمدة</button>}
    </div>
    {kind && <SourceList key={auth.key + kind} kind={kind} choose={choose}/>}
  </>;
}

function SourceList({ kind, choose }: Props & { kind:'news'|'story' }) {
  useLiveData(['news','bulletins','bulletinStories','settings','roles','users']);
  const [query,setQuery] = useState('');
  const [error,setError] = useState('');
  const auth = access();
  if (!auth) return null;
  const rows = sources(auth,kind).filter(row => matchesQuery(query, row.label));
  const add = async (row: Option) => {
    setError('');
    const valid = () => {
      const now = access();
      return !!now && now.key === auth.key && sources(now,kind).some(item => item.id === row.id &&
        item.revision === row.revision && item.label === row.label && item.copy === row.copy);
    };
    try {
      if (!valid()) throw Error('تغيّرت المادة أو صلاحيات الوصول. أعد الاختيار.');
      await choose(sourceCopy(row.copy),row.label.slice(0,94),valid);
    } catch (e) { setError(e instanceof Error ? e.message : 'تعذّر اختيار المادة.'); }
  };
  return <div className="min-w-0 space-y-2">
    <label>بحث في المواد المعتمدة<input type="search" value={query} onChange={e => setQuery(e.target.value)}/></label>
    <small>تظهر المواد المتاحة من محطتك. ينقل الاختيار النص إلى مسودة المشروع المحلي فقط. راجع حق استخدامه قبل التصدير.</small>
    <div className="max-h-48 space-y-1 overflow-y-auto">
      {rows.slice(0,60).map(row => <button type="button" key={row.id} className="w-full text-start [overflow-wrap:anywhere]"
        onClick={() => void add(row)}>{row.label}</button>)}
    </div>
    {!rows.length && <small>لا توجد مادة معتمدة مطابقة في البيانات المتاحة.</small>}
    {rows.length > 60 && <small>تظهر أول ٦٠ نتيجة. استخدم البحث للتضييق.</small>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

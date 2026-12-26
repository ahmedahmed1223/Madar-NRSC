import { lazy, Suspense, useState } from 'react';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { dataStore } from '../../services/dataStore';
import { useLiveData } from '../../hooks/useLiveData';
import { matchesQuery } from '../../shared/search';
import { canCreateInfographics } from '../media/graphicsStudioNavigation';
import { eligibleArticle, eligibleStory, sourceCopy } from './sourcePolicy';
import { transcriptTimecode } from '../archive/archiveTranscriptCue';
import { confirmDialog } from '../../services/dialogs';

const ArchiveSearch = lazy(async () => ({ default:(await import('../aiWorkspace/AiWorkspaceTranscriptSearch')).AiWorkspaceTranscriptSearch }));

type Props = { choose: (text: string, source: string, valid: () => boolean) => Promise<void> };
function access() {
  let user;
  try { user = apiService.getCurrentUser(); } catch { return; }
  const scope = dataStore.foregroundScope(user.id);
  if (!scope || !canCreateInfographics(user)) return;
  // Local editorial records require a station. Mashhad uses its own
  // per-session capability and archive binding, exactly as in workspace search.
  const news = !!user.stationId && RbacService.canOpenScreen(user,'news') && RbacService.hasPermission(user,'news.view');
  const stories = !!user.stationId && RbacService.canOpenScreen(user,'bulletins') && RbacService.hasPermission(user,'bulletins.view') &&
    RbacService.hasPermission(user,'rundown.view');
  const archive = RbacService.canOpenScreen(user,'media-archive') && dataStore.workspaceEntryScope(user.id);
  return news || stories || archive ? { news, stories, archive, userId:user.id, station:user.stationId, key:JSON.stringify([scope,user.stationId,user.departmentId]) } : undefined;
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
  useLiveData(['settings','roles','users'],15000);
  const [kind,setKind] = useState<'news'|'story'>();
  const [search,setSearch] = useState(false);
  const auth = access();
  if (!auth) return null;
  return <>
    <div role="group" aria-label="مصادر مدار" className="ag-row ag-source-switch">
      {auth.news && <button type="button" aria-expanded={kind === 'news'} onClick={() => {setSearch(false);setKind(kind === 'news' ? undefined : 'news');}}>خبر معتمد</button>}
      {auth.stories && <button type="button" aria-expanded={kind === 'story'} onClick={() => {setSearch(false);setKind(kind === 'story' ? undefined : 'story');}}>قصة نشرة معتمدة</button>}
      {auth.archive && <button type="button" aria-expanded={search} onClick={() => {setKind(undefined);setSearch(!search);}}>اقتباس من مَشهد</button>}
    </div>
    {kind && <SourceList key={auth.key + kind} kind={kind} choose={choose}/>}
    {search && auth.archive && <TranscriptPicker key={auth.key + auth.archive} choose={choose}/>}
  </>;
}

function TranscriptPicker({choose}:Props) {
  useLiveData(['settings','roles','users']);
  const [notice,setNotice] = useState('');
  const auth = access();
  if (!auth?.archive) return null;
  const valid = () => {
    const now = access();
    return now?.key === auth.key && now.archive === auth.archive;
  };
  return <Suspense fallback={<small>جارٍ تجهيز البحث…</small>}>
    <small>يعالج موصل مَشهد عبارة البحث عند الطلب. اختر «إرفاق» لمراجعة نقل الاقتباس إلى مسودة الفيديو فقط.</small>
    <ArchiveSearch userId={auth.userId} entry={auth.archive}
      onOpen={path => { if (valid() && path.startsWith('/media-archive/')) window.open(path,'_blank','noopener,noreferrer'); }}
      onAttachTranscript={async item => {
        setNotice('');
        try {
          const reference = 'مَشهد · ' + (item.startMs === null ? '' : transcriptTimecode(item.startMs)+' · ') + item.title;
          if (!valid()) throw Error();
          if (!await confirmDialog({title:'نقل مقتطف التفريغ إلى مسودة الفيديو؟',
            message:reference+'\n'+item.quote+'\nراجع الأصل وحق استخدام المقتطف قبل التصدير.',
            confirmLabel:'نقل المقتطف',cancelLabel:'إلغاء',focusCancel:true})) return;
          if (!valid()) throw Error();
          await choose(sourceCopy(item.quote),reference.slice(0,94),valid);
        } catch { setNotice('تعذّر نقل المقتطف. راجع الصلاحية وابحث مجددًا.'); }
      }} />
    {notice && <p role="alert">{notice}</p>}
  </Suspense>;
}

function SourceList({ kind, choose }: Props & { kind:'news'|'story' }) {
  useLiveData(['news','bulletins','bulletinStories','settings','roles','users']);
  const [query,setQuery] = useState('');
  const [limit,setLimit] = useState(20);
  const [open,setOpen] = useState('');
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
    <label>بحث في المواد المعتمدة<input type="search" value={query} placeholder={kind==='news'?'عنوان الخبر':'اسم القصة أو النشرة'} onChange={e => {setQuery(e.target.value); setLimit(20); setOpen('');setError('');}}/></label>
    <small>تظهر المواد المتاحة من محطتك. ينقل الاختيار النص إلى مسودة المشروع المحلي فقط. راجع حق استخدامه قبل التصدير.</small>
    {!!rows.length && <div className="ag-source-candidates max-h-64 space-y-1 overflow-y-auto">
      <small role="status">المواد المطابقة · {rows.length}</small>
      {rows.slice(0,limit).map(row => <div key={row.id}>
        <button type="button" className="w-full text-start [overflow-wrap:anywhere]" aria-expanded={open===row.id}
          onClick={() => {setOpen(open===row.id?'':row.id);setError('');}}>{row.label}</button>
        {open===row.id && <div className="ag-fragment"><p dir="auto" className="max-h-32 overflow-auto">
          {previewText(row.copy)}</p><button type="button" className="ag-primary" onClick={()=>void add(row)}>نسخ إلى مسودة المشاهد</button></div>}
      </div>)}
      {rows.length > limit && <button type="button" className="w-full" onClick={()=>setLimit(limit+20)}>عرض المزيد</button>}
    </div>}
    {!rows.length && <div className="ag-source-empty">{query.trim()?<>
      لا توجد نتائج مطابقة. <button type="button" onClick={()=>setQuery('')}>مسح البحث</button></> :
      kind==='news'?'لا يظهر خبر معتمد متاح لمحطتك. يمكنك اختيار ملف نصي أو كتابة المسودة أدناه.':'لا توجد قصة مكتملة الاعتماد بنص متاح. جرّب خبرًا أو ملفًا نصيًا.'}</div>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

function previewText(copy:string) {
  try {return sourceCopy(copy);}
  catch {return 'تعذّرت معاينة المادة كاملة. راجع طول النص قبل نسخه.';}
}

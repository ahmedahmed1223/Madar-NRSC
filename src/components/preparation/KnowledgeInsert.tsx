import { useEffect, useRef, useState } from 'react';
import { BookOpen, FilePlus2 } from 'lucide-react';
import type { User } from '../../types';
import type { IdeaBankDomain, IdeaBankList, IdeaBankRead } from '../../shared/editorialIdeaBank';
import { canInsertKnowledge, knowledgeLines, knowledgeNames, type KnowledgeLink } from '../../shared/editorialKnowledge';
import { matchesQuery } from '../../shared/search';
import { dataStore } from '../../services/dataStore';
import { apiFetch } from '../../services/http';
import { RbacService } from '../../services/rbacService';
import { KnowledgeReferences } from './KnowledgeFields';

const button = 'inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50';
const field = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900';
const areas = { news: 'الأخبار', programmes: 'البرامج' };

export function KnowledgeInsert({ user, preferred, links, onInsert, onUnlink, disabled }: {
  user: User; preferred: IdeaBankDomain; links: KnowledgeLink[];
  onInsert: (copy: string, link: KnowledgeLink) => void;
  onUnlink: (id: string) => void; disabled: boolean;
}) {
  const available = (Object.keys(areas) as IdeaBankDomain[]).filter(domain =>
    RbacService.canOpenScreen(user, domain + '-preparation') && RbacService.canUseModule(user, domain === 'news' ? 'editorialAi' : 'programmeAi'));
  const [domain, setDomain] = useState<IdeaBankDomain>(available.includes(preferred) ? preferred : available[0]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const [excluded, setExcluded] = useState<number[]>([]);
  const [list, setList] = useState<IdeaBankList>();
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const latest = useRef({ disabled, links, onInsert });
  latest.current = { disabled, links, onInsert };
  const entry = dataStore.workspaceEntryScope(user.id);
  useEffect(() => () => controller.current?.abort(), [entry]);
  if (!available.length) return null;

  const refresh = async (area: IdeaBankDomain, link?: KnowledgeLink, insert?: string) => {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setNotice('');
    setPending(true);
    const current = () => !request.signal.aborted && !!entry && dataStore.workspaceEntryScope(user.id) === entry;
    try {
      const endpoint = '/api/v1/editorial-ideas/' + area;
      const options = { signal: request.signal, cache: 'no-store' as const };
      if (!link) {
        setList(undefined); setSelected(''); setExcluded([]); setDomain(area); setQuery('');
        const { data } = await apiFetch<{ data: IdeaBankList }>(endpoint, options);
        if (current() && data.scope.userId === user.id && data.scope.dbId === dataStore.workspaceDatabase(user.id)) setList(data);
        return;
      }
      // Re-read the exact approved version immediately before appending. No source URLs enter the prompter.
      const { data } = await apiFetch<{ data: IdeaBankRead }>(endpoint + '/' + encodeURIComponent(link.id), options);
      if (!current() || data.scope.userId !== user.id || data.scope.dbId !== dataStore.workspaceDatabase(user.id)) return;
      const { idea } = data;
      if (idea.id !== link.id || idea.version !== link.version || !canInsertKnowledge(idea)) {
        setList(undefined);
        setNotice('تغيّرت نسخة القالب أو حالة اعتماده. حدّث القائمة وراجع النسخة الجديدة.');
        return;
      }
      if (insert === undefined) {
        setDomain(area); setQuery(''); setList({ scope: data.scope, ideas: [idea], canCreate: false }); setSelected(idea.id); setExcluded([]);
      } else if (!latest.current.disabled && !latest.current.links.some(row => row.id === link.id)) {
        latest.current.onInsert(insert, link);
        setNotice('أُضيف النص إلى المسودة. راجعه قبل الحفظ.');
      }
    } catch {
      if (current()) { setList(undefined); setNotice('تعذّر التحقق من القالب. راجع الاتصال وصلاحية الوصول.'); }
    } finally { if (!request.signal.aborted) setPending(false); }
  };

  const items = list?.ideas.filter(canInsertKnowledge).filter(item => matchesQuery(query, item.title, item.angle, item.reason)) ?? [];
  const idea = items.find(item => item.id === selected) ?? items[0];
  const lines = idea ? knowledgeLines(idea.knowledge) : [];
  const copy = lines.filter((_, i) => !excluded.includes(i)).join('\n');
  const attached = links.some(link => link.id === idea?.id);
  return <div className="min-w-0 text-sm">
    <button type="button" className={button} aria-expanded={open} onClick={() => {
      setOpen(!open);
      if (!open) void refresh(domain);
      else { controller.current?.abort(); setList(undefined); }
    }}><BookOpen size={15} aria-hidden />القوالب المعرفية{links.length ? ' · ' + links.length : ''}</button>
    {open && <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-slate-800">
      <div className="flex flex-wrap gap-1">
        {available.map(area => <button key={area} type="button" aria-pressed={domain === area} className={button + ' aria-pressed:bg-blue-100'}
          onClick={() => void refresh(area)}>{areas[area]}</button>)}
        <button type="button" className={button + ' ms-auto'} disabled={pending} onClick={() => void refresh(domain)}>تحديث القائمة</button>
      </div>
      {links.map((link, index) => <div key={link.id} className="flex flex-wrap items-center justify-between">
        <button type="button" className={button} disabled={pending || !available.includes(link.domain)}
          onClick={() => void refresh(link.domain, link)}>مرجع {index + 1} · {areas[link.domain]} · نسخة {link.version}</button>
        <button type="button" className={button} disabled={disabled || pending} onClick={() => onUnlink(link.id)}>فك الربط مع إبقاء النص</button>
      </div>)}
      {(pending || notice) && <p role="status">{pending ? 'جارٍ التحقق من القوالب…' : notice}</p>}
      {list && <>
        <input className={field} type="search" aria-label="بحث في القوالب المقبولة" placeholder="بحث في القوالب المقبولة"
          value={query} onChange={e => { setQuery(e.target.value); setExcluded([]); }} />
        {!idea ? <p>لا توجد قوالب مقبولة مطابقة. أنشئ قالبًا من بنك الأفكار في الإعداد الذكي.</p> : <>
          <select aria-label="القالب المقبول" className={field} value={idea.id} onChange={e => { setSelected(e.target.value); setExcluded([]); }}>
            {items.map(row => <option key={row.id} value={row.id}>{knowledgeNames[row.knowledge.kind]} · {row.title}</option>)}
          </select>
          {lines.map((line, i) => <label className="flex min-h-10 items-start gap-2 py-1" key={i}>
            <input type="checkbox" className="mt-1" checked={!excluded.includes(i)} disabled={pending || attached}
              onChange={e => setExcluded(e.target.checked ? excluded.filter(index => index !== i) : [...excluded, i])} />
            <span className="wrap-anywhere">{line}</span>
          </label>)}
          <KnowledgeReferences value={idea.knowledge} />
          {!attached && <button type="button" className={button + ' border border-blue-300'} disabled={pending || disabled || !copy || links.length >= 12}
            onClick={() => void refresh(domain, { domain, id: idea.id, version: idea.version }, copy)}>
            <FilePlus2 size={16} aria-hidden />إدراج المحدد في نهاية النص وربط المصدر
          </button>}
          <p className="text-xs text-slate-600">النص المُدرج يراه فريق المادة. تبقى المراجع خاضعة لصلاحيات بنك الأفكار.</p>
        </>}
      </>}
    </div>}
  </div>;
}

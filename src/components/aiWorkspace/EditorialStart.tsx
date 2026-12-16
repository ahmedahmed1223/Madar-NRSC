import { BookOpenCheck, ClipboardCheck, FolderOpen, MessagesSquare, Newspaper, Radio, Settings } from 'lucide-react';
import type { AiWorkspaceArea } from './AiWorkspaceDock';
import type { StudioEvidenceHit } from '../../shared/studioEvidence';
import './EditorialStart.css';
import type { AssistantMode } from './AssistantEntry';

type Domain = 'news' | 'programmes';

export function EditorialStart({ free, newsroom, programmes, reviews, project, domain, changeArea }: {
  free: boolean; newsroom: boolean; programmes: boolean; reviews: boolean; project: boolean;
  domain?: Domain; changeArea: (area: AiWorkspaceArea) => void;
}) {
  const actions = [
    { area: 'reviews', label: 'المراجعات المعلّقة', icon: ClipboardCheck, allowed: reviews },
    { area: 'projects', label: programmes ? 'مشاريعي وحلقاتي' : 'مشاريعي', icon: FolderOpen, allowed: true },
    { area: 'newsroom', label: 'أخبار المناوبة', icon: Newspaper, allowed: newsroom && domain !== 'programmes' },
    { area: 'programmes', label: 'إعداد حلقة', icon: Radio, allowed: programmes && !newsroom },
    { area: 'knowledge', label: 'مقارنة المصادر', icon: BookOpenCheck, allowed: (programmes || newsroom) && !reviews },
  ] as const;
  const first = domain === 'programmes' ? 'projects' : domain === 'news' ? 'newsroom'
    : reviews ? 'reviews' : newsroom ? 'newsroom' : 'projects';
  return <div className="aiw-welcome aiw-start">
    <h2>{free ? 'ما الذي يشغل بالك؟' : project ? 'ما الذي تريد إعداده في هذا المشروع؟' : 'بماذا نبدأ؟'}</h2>
    <p>{free ? 'اسأل بحرّية دون قالب أو ذاكرة أو مرفقات. تبقى سياسة المؤسسة سارية.' : project ? 'اختر الذاكرة التي تحتاجها لهذا الحوار، ثم راجع المخرجات قبل إدراجها.'
      : 'اختر اقتراحًا وعدّله قبل الإرسال، أو ابدأ محادثة من اختيارك.'}</p>
    {!project && !free && <div className="aiw-start-actions">
      {actions.filter(a => a.allowed).sort((a,b) => Number(b.area === first) - Number(a.area === first))
        .map(({area, label, icon: Icon}) => <button key={area} type="button" onClick={() => changeArea(area)}>
          <Icon aria-hidden size={17}/>{label}</button>)}
    </div>}
  </div>;
}

export function TurnContext(props: {
  free: boolean; proactive: boolean; selectMode?: (mode: AssistantMode) => void; sending: boolean;
  optionsOpen: boolean; toggleOptions: () => void;
  model: string; remote: boolean; temporary: boolean; include: boolean; history: boolean;
  onFollow?: () => void; following?: boolean; localHistory?: boolean; webEnabled?: boolean;
  starting?: boolean; historyAvailable?: boolean; webAvailable?: boolean;
  personal: boolean; shared: boolean; project: boolean; agent?: string; domain?: Domain;
  activeRecordAttached?: boolean; useTools?: boolean; transcriptCount?: number;
  evidence: readonly StudioEvidenceHit[];
}) {
  const { model, remote, temporary, personal, shared, project, evidence, activeRecordAttached, useTools, transcriptCount } = props;
  const memory = [personal && 'شخصية', shared && 'مشتركة', project && 'المشروع'].filter(Boolean);
  const refs = evidence.filter(item => (item.kind === 'news' || item.kind === 'wire') && item.publishedExcerpt);
  const totalRefs = refs.length + (transcriptCount ?? 0);
  const summary = [
    temporary && (!memory.length ? 'مؤقتة دون ذاكرة' : 'مؤقتة'), !model ? 'دون توليد' : remote ? 'خارجي' : 'محلي',
    model && memory.length && 'ذاكرة ' + memory.join('، '),
    props.webEnabled && 'بحث تلقائي',
    props.include && props.agent, remote && props.history && !props.following && 'آخر الرسائل',
    props.starting && props.webAvailable && 'بحث الويب متاح',
    props.starting && (props.historyAvailable || props.localHistory) && 'متابعة السياق متاحة',
    model && !props.starting && !props.onFollow && (props.localHistory ? 'سياق المحادثة' : 'الرسالة فقط'),
    props.include && activeRecordAttached && 'السجل المفتوح',
    props.include && useTools && 'أدوات مدار',
    totalRefs > 0 && (props.include ? totalRefs + ' مصادر' : 'المصادر غير مرفقة'),
  ].filter(Boolean).join(' · ');
  const active = props.free ? 'free' : props.proactive ? 'proactive' : 'editorial';
  return <div className="aiw-turn-context" role="group" aria-label="خيارات الطلب التالي">
    {props.selectMode && <div className="aiw-mode-list" role="group" aria-label="وضع المساعد">
      {([['editorial', 'الإعداد'], ['free', 'الوضع الحر'], ['proactive', 'الوضع الاستباقي']] as const).map(([mode, label]) =>
        <button type="button" key={mode} className="aiw-mode-toggle" disabled={props.sending}
          aria-pressed={mode === active}
          onClick={() => { if (mode !== active || mode !== 'editorial') props.selectMode?.(mode === active ? 'editorial' : mode); }}>{label}</button>)}
    </div>}
    <span title={model}>{summary}</span>
    {props.onFollow && <button type="button" aria-label="متابعة سياق المحادثة" aria-pressed={props.following}
      title={props.following ? 'إيقاف متابعة السياق' : 'إرفاق آخر الرسائل مع أسئلة المتابعة. يُستثنى السجل من بحث الويب.'}
      disabled={props.sending} onClick={props.onFollow}>
      <MessagesSquare size={16} aria-hidden/>{props.following ? 'متابعة مفعّلة' : 'متابعة السياق'}
    </button>}
    <button type="button" title={model ? 'خيارات المحادثة · ' + model : 'خيارات المحادثة'} aria-label="خيارات المحادثة"
      aria-expanded={props.optionsOpen} onClick={props.toggleOptions}>
      <Settings size={18} aria-hidden/>{model && <bdi>{model}</bdi>}
    </button>
  </div>;
}

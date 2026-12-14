import { useEffect, useRef, useState } from 'react';
import { Activity, Archive, Check, Filter, FlaskConical, FolderOpen, Mail, MessageSquare, Newspaper,
  Pause, Play, RefreshCw, Reply, Search, Send, ShieldCheck, Video, X, Zap, type LucideIcon } from 'lucide-react';
import { confirmDialog } from '../../services/dialogs';
import { ApiError, apiFetch } from '../../services/http';
import { followTriggers, type FollowChoice, type FollowDesk, type FollowInput, type FollowRule,
  type FollowScope, type FollowTrigger } from '../../shared/followRules';
import { matchesQuery } from '../../shared/search';
import { SearchableSelect } from '../common/SearchableSelect';
import { taskFilterButton, taskFilterInput } from './TaskFilterToolbar';

const endpoint = '/api/v1/follow-rules';
const secondary = taskFilterButton + ' disabled:opacity-50';
const primary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-blue-600 px-3 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50';
const field = 'grid min-w-0 gap-1 text-sm font-medium text-slate-800';
const scopes = {
  personal: ['أتمتتي', 'للمتابعة الشخصية ضمن المصادر المتاحة لك. تصلك النتائج وحدك.'],
  team: ['أتمتة الفريق', 'اختر زميلًا له حق الوصول إلى المصدر ضمن نطاق تكليفك.'],
  system: ['أتمتة النظام', 'تحتاج القاعدة إلى اعتماد مسؤول آخر في المحطة قبل بدء التنفيذ.'],
} as const;
const triggers: Record<FollowTrigger, [string, LucideIcon, string]> = {
  news: ['خبر محدّد', Newspaper, 'عند تغيّر حالة الخبر المحدّد، حتى لو تغيّر عنوانه.'],
  keyword: ['كلمة مفتاحية', Search, 'عند ورود مادة تطابق العبارة في المصدر المحدّد.'],
  folder: ['مجلد وسائط', FolderOpen, 'تبدأ المتابعة بعد إضافة الملف إلى مجلد مكتبة الوسائط. يجب إدخال ملفات الشبكة إلى المكتبة أولًا.'],
  message: ['رسالة جديدة', Mail, 'عند وصول رسالة تطابق العبارة في المحادثة المحدّدة.'],
  reply: ['ردّ على رسالة', Reply, 'اختر الرسالة الأصلية والشخص الذي تنتظر ردّه.'],
  x: ['منصة X', X, 'عند رصد منشور للحساب في شاشة المصادر.'],
  telegram: ['تيليجرام', Send, 'عند رصد منشور للقناة في شاشة المصادر.'],
  youtube: ['يوتيوب', Video, 'عند وصول مادة من خلاصة القناة العامة.'],
  whatsapp: ['واتساب يدوي', MessageSquare, 'تتبع المنشورات المُدخلة يدويًا فقط. لا تُقرأ محادثات واتساب.'],
};
const actions = { notify: 'إرسال تنبيه', personalTask: 'إنشاء مهمة شخصية', task: 'إسناد مهمة', suggest: 'اقتراح تكليف للمراجعة' };
const states = { active: 'نشطة', paused: 'متوقفة مؤقتًا', pending: 'بانتظار الاعتماد', rejected: 'مرفوضة' };
const conditions: Partial<Record<FollowTrigger, Record<string, string>>> = {
  news: { APPROVED: 'اعتماد الخبر', NEEDS_REVISION: 'إعادته للتعديل', PUBLISHED: 'نشر الخبر' },
  folder: { any: 'أي ملف', video: 'فيديو', image: 'صورة', audio: 'صوت' },
  reply: { missing: 'انتهاء المهلة دون ردّ', received: 'وصول ردّ' },
};
const commands = {
  pause: ['إيقاف مؤقت', Pause], resume: ['استئناف', Play], approve: ['اعتماد', Check],
  reject: ['رفض', X], archive: ['أرشفة', Archive],
} as const;
type Command = keyof typeof commands;
type Review = { input: FollowInput; matches: number; examples: string[] };
const label = (items: FollowChoice[], id?: string) => items.find(item => item.id === id)?.label;
const apiMessage = (error: unknown) => error instanceof ApiError ? error.message : 'تعذّر الاتصال بالخادم. تحقّق من الاتصال وأعد التحديث.';

function ruleDescription(rule: FollowInput, source: string, desk: FollowDesk) {
  const condition = conditions[rule.trigger]?.[rule.condition] ?? rule.condition;
  const reply = rule.trigger === 'reply' ? [label(desk.users, rule.replyUserId),
    rule.condition === 'missing' ? rule.minutes + ' دقيقة من إرسال الرسالة' : ''] : [];
  return [triggers[rule.trigger][0], source, condition, ...reply, actions[rule.action],
    rule.scope === 'personal' ? 'لي فقط' : label(desk.users, rule.recipientId),
    label(desk.stations, rule.stationId)].filter(Boolean).join(' · ');
}

function Picker({ title, items, value, change }: {
  title: string; items: FollowChoice[]; value: string; change: (value: string) => void;
}) {
  return <div className={field}>
    <span>{title}</span>
    <SearchableSelect label={title} aria-label={title} className={taskFilterInput} value={value}
      onChange={change} disabled={!items.length} options={[
        { value: '', label: items.length ? 'اختر من القائمة' : 'لا توجد خيارات متاحة', fixed: true },
        ...items.map(item => ({ value: item.id, label: item.label })),
      ]} />
  </div>;
}

function Step({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: React.ReactNode }) {
  return <div className="flex min-w-0 gap-2.5">
    <div className="flex shrink-0 flex-col items-center">
      <span className="grid size-8 place-items-center rounded-lg bg-blue-50 text-blue-700"><Icon size={17} aria-hidden /></span>
      <span className="mt-1 grow border-s border-dashed border-slate-300" />
    </div>
    <div className="min-w-0 flex-1 space-y-2 pb-3">
      <h4 className="font-bold leading-8 text-blue-800">{title}</h4>{children}
    </div>
  </div>;
}

function initialInput(scope: FollowScope, trigger: FollowTrigger, stationId = ''): FollowInput {
  return { scope, trigger, stationId, name: '', sourceId: '', condition: Object.keys(conditions[trigger] ?? {})[0] ?? '',
    action: 'notify', recipientId: '', ...(trigger === 'reply' && { replyUserId: '', minutes: 15 }) };
}

export function FollowRules({ canConfigureSystem }: { canConfigureSystem: boolean }) {
  const [scope, setScope] = useState<FollowScope>('personal');
  const [desk, setDesk] = useState<FollowDesk>();
  const [input, setInput] = useState(() => initialInput('personal', 'keyword'));
  const [review, setReview] = useState<Review>();
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const current = useRef<AbortController | null>(null);

  async function load(next: FollowScope, reset = false, outcome = '', warning = '') {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setReview(undefined);
    setNotice(outcome);
    setError(warning);
    if (next !== scope) {
      setDesk(undefined);
      setQuery('');
      setScope(next);
    }
    try {
      const { data } = await apiFetch<{ data: FollowDesk }>(endpoint + '?scope=' + next,
        { cache: 'no-store', signal: controller.signal });
      if (controller.signal.aborted) return;
      setDesk(data);
      if (reset || input.scope !== next) {
        setInput(initialInput(next, 'keyword', next !== 'personal' && data.stations.length === 1 ? data.stations[0].id : ''));
        setQuery('');
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      setDesk(undefined);
      setError([warning, apiMessage(err)].filter(Boolean).join(' '));
    } finally {
      if (!controller.signal.aborted) {
        current.current = null;
        setBusy(false);
      }
    }
  }

  useEffect(() => {
    void load('personal', true);
    return () => current.current?.abort();
  }, []);

  function update(change: Partial<FollowInput>) {
    setReview(undefined);
    setInput(previous => ({ ...previous, ...change }));
    setError('');
    setNotice('');
  }

  async function submit(kind: 'preview' | 'create' | Command, rule?: FollowRule) {
    if (busy || current.current || !desk || (kind === 'create' && !review)) return;
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (kind === 'preview') {
        const body = { ...input, name: input.name.trim(), condition: input.condition.trim() };
        const { data } = await apiFetch<{ data: Omit<Review, 'input'> }>(endpoint + '/preview',
          { method: 'POST', json: body, signal: controller.signal });
        if (!controller.signal.aborted) setReview({ ...data, input: body });
        return;
      }
      if (rule && (kind === 'archive' || kind === 'approve' || kind === 'reject')) {
        const ok = await confirmDialog({
          title: commands[kind][0] + ' قاعدة «' + rule.name + '»',
          message: ruleDescription(rule, rule.sourceLabel, desk),
          confirmLabel: kind === 'archive' ? 'تأكيد الأرشفة' : kind === 'approve' ? 'تأكيد الاعتماد' : 'تأكيد الرفض',
          danger: kind !== 'approve', focusCancel: true,
        });
        if (!ok || controller.signal.aborted) return;
      }
      await apiFetch(rule ? endpoint + '/' + encodeURIComponent(rule.id) : endpoint, {
        method: 'POST', signal: controller.signal, json: rule ? { version: rule.version, action: kind } : review!.input,
      });
      if (controller.signal.aborted) return;
      const result = scope === 'system' && (kind === 'create' || kind === 'resume')
        ? 'أُرسلت القاعدة للاعتماد.' : kind === 'create' ? 'تم تفعيل القاعدة.' : 'تم تحديث القاعدة.';
      await load(scope, kind === 'create', result);
    } catch (err) {
      if (controller.signal.aborted) return;
      setReview(undefined);
      if (kind === 'preview') setError(apiMessage(err));
      else await load(scope, false, '', err instanceof ApiError ? err.message : 'تعذّر تأكيد النتيجة. راجع قائمة القواعد قبل المحاولة مجددًا.');
    } finally {
      if (current.current === controller) {
        current.current = null;
        setBusy(false);
      }
    }
  }

  const { trigger, stationId, sourceId, condition } = input;
  const targetStation = scope === 'personal' ? desk?.stations[0]?.id : stationId;
  const byStation = (choice: FollowChoice) => !choice.stationId || choice.stationId === targetStation;
  const sources = desk?.sources[trigger].filter(byStation) ?? [];
  const selected = sources.find(item => item.id === sourceId);
  const users = desk?.users.filter(item => item.assignable !== false && byStation(item)) ?? [];
  const responders = desk?.users.filter(item => !selected?.userIds || selected.userIds.includes(item.id)) ?? [];
  const allowed = input.scope === scope && desk?.scopes.includes(scope) && (scope !== 'system' || canConfigureSystem);
  const canPreview = !!selected && input.name.trim().length >= 2 &&
    (conditions[trigger] ? !!conditions[trigger][condition] : condition.trim().length >= 2) &&
    (scope === 'personal' || (desk?.stations.some(item => item.id === stationId) && users.some(item => item.id === input.recipientId))) &&
    (trigger !== 'reply' || (responders.some(item => item.id === input.replyUserId) && Number.isInteger(input.minutes) &&
      input.minutes! >= 1 && input.minutes! <= 1440));
  const visible = desk?.rules.filter(rule => matchesQuery(query, rule.name, rule.ownerName, rule.sourceLabel,
    states[rule.state], ruleDescription(rule, rule.sourceLabel, desk))) ?? [];
  const availableActions: FollowInput['action'][] = scope === 'personal' ? ['notify', 'personalTask'] : ['notify', 'task', 'suggest'];

  return <section dir="rtl" aria-label="قواعد المتابعة" aria-busy={busy}
    className="min-w-0 rounded-xl border border-slate-200 bg-white text-sm text-slate-800 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-3">
      <h2 className="text-base font-bold text-slate-900">قواعد المتابعة</h2>
      <button type="button" className={secondary} disabled={busy} onClick={() => void load(scope)}>
        <RefreshCw size={16} aria-hidden /> تحديث القواعد
      </button>
    </div>
    <div className="flex flex-wrap gap-x-3 border-b border-slate-200 px-3" role="group" aria-label="نطاق القاعدة">
      {(Object.keys(scopes) as FollowScope[]).map(item => <button key={item} type="button" aria-pressed={scope === item}
        disabled={busy || (!!desk && !desk.scopes.includes(item))}
        onClick={() => { if (item !== scope) void load(item, true); }}
        className={'min-h-11 border-b-2 text-sm font-bold disabled:opacity-50 ' +
          (item === scope ? 'border-blue-600 text-blue-800' : 'border-transparent text-slate-600 hover:text-blue-700')}>
        {scopes[item][0]}
      </button>)}
    </div>
    {busy && <p role="status" className="p-3 text-slate-600">جارٍ التحقق من القواعد…</p>}
    {notice && <p role="status" className="bg-emerald-50 p-3 text-emerald-800">{notice}</p>}
    {error && <p role="alert" className="bg-rose-50 p-3 text-rose-800">{error}</p>}
    {desk && <>
      <p className="flex items-start gap-2 px-3 py-2 text-xs leading-relaxed text-slate-600">
        <ShieldCheck size={16} className="shrink-0 text-blue-700" aria-hidden />
        {allowed ? scopes[scope][1] : 'إنشاء القواعد غير متاح في هذا النطاق. يمكنك مراجعة طلبات الاعتماد المسندة إليك أدناه.'}
      </p>
      {allowed && <fieldset disabled={busy} aria-label="بناء القاعدة"
        className="grid min-w-0 border-y border-slate-200 lg:grid-cols-[11rem_minmax(0,1fr)] xl:grid-cols-[11rem_minmax(0,1fr)_minmax(15rem,29%)]">
        <div className="min-w-0 border-b border-slate-200 p-2 lg:border-b-0 lg:border-e">
          <h3 className="mb-1 px-2 font-bold">مصدر المتابعة</h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-1">
            {followTriggers.map(key => {
              const [text, Icon] = triggers[key];
              return <button type="button" key={key} aria-pressed={trigger === key}
                className={'inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-start ' + (trigger === key ?
                  'bg-blue-50 font-bold text-blue-800' : 'text-slate-700 hover:bg-slate-50')}
                onClick={() => { if (trigger !== key) {
                  setInput({ ...initialInput(scope, key, stationId), name: input.name, action: input.action, recipientId: input.recipientId });
                  setReview(undefined); setError(''); setNotice('');
                } }}>
                <Icon size={17} className="shrink-0" aria-hidden /> {text}
              </button>;
            })}
          </div>
        </div>
        <div className="min-w-0 p-3">
          <label className={field + ' mb-3'}>اسم القاعدة
            <input className={taskFilterInput} placeholder="متابعة معرض الكتاب" value={input.name} maxLength={80}
              onChange={e => update({ name: e.target.value })} />
          </label>
          <Step title="عندما" icon={Activity}>
            {scope !== 'personal' && <Picker title="المحطة" items={desk.stations} value={stationId}
              change={id => update({ stationId: id, recipientId: '', sourceId: '', ...(trigger === 'reply' && { replyUserId: '' }) })} />}
            <p className="text-xs text-slate-600">{triggers[trigger][2]}</p>
            <Picker key={trigger + stationId} title="مصدر المتابعة" items={sources} value={sourceId}
              change={id => update({ sourceId: id, ...(trigger === 'reply' && { replyUserId: '' }) })} />
            {!sources.length && <p className="text-xs text-amber-800">
              {trigger === 'folder' ? 'لا توجد مجلدات متاحة. راجع مكتبة الوسائط.' :
                ['x','telegram','whatsapp','youtube'].includes(trigger) ? 'لا توجد قناة متاحة. راجع إعدادات الوكالات والمصادر.' :
                'لا توجد مصادر متاحة من هذا النوع في نطاقك.'}
            </p>}
          </Step>
          <Step title="بشرط" icon={Filter}>
            {conditions[trigger] ? <label className={field}>شرط المتابعة
              <select className={taskFilterInput} value={condition} onChange={e => update({ condition: e.target.value,
                ...(trigger === 'reply' && e.target.value === 'received' && { minutes: 15 }) })}>
                {Object.entries(conditions[trigger]).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
              </select>
            </label> : <label className={field}>الكلمة أو العبارة
              <input className={taskFilterInput} value={condition} maxLength={80} placeholder="حرفان على الأقل" dir="auto"
                onChange={e => update({ condition: e.target.value })} />
            </label>}
            {trigger === 'reply' && <>
              <Picker key={sourceId} title="الشخص المنتظر ردّه" items={selected ? responders : []}
                value={input.replyUserId ?? ''} change={id => update({ replyUserId: id })} />
              {condition === 'missing' && <label className={field}>المهلة من وقت إرسال الرسالة الأصلية بالدقائق (1 إلى 1440)
                <input className={taskFilterInput} type="number" min={1} max={1440} value={input.minutes ?? ''}
                  onChange={e => update({ minutes: e.target.value ? Number(e.target.value) : undefined })} />
              </label>}
            </>}
          </Step>
          <Step title="نفّذ" icon={Zap}>
            <label className={field}>الإجراء
              <select className={taskFilterInput} value={input.action} onChange={e => update({ action: e.target.value as FollowInput['action'] })}>
                {availableActions.map(action => <option key={action} value={action}>{actions[action]}</option>)}
              </select>
            </label>
            {scope !== 'personal' && <Picker title="المستلم" key={stationId} items={users}
              value={input.recipientId} change={id => update({ recipientId: id })} />}
            {input.action === 'suggest' && <p className="text-xs text-slate-600">يتلقّى المستلم تنبيهًا داخليًا لمراجعة الاقتراح.</p>}
          </Step>
        </div>
        <div className="min-w-0 space-y-3 bg-slate-50 p-3 lg:col-span-2 xl:col-span-1 xl:border-s xl:border-slate-200">
          <h3 className="flex items-center gap-2 font-bold"><FlaskConical size={17} aria-hidden /> تجربة القاعدة</h3>
          <p className="leading-relaxed">{ruleDescription(input, selected?.label ?? '', desk)}</p>
          {!canPreview && <p className="text-xs text-slate-600">اختر المصدر وأكمل الحقول. يلزم حرفان على الأقل لاسم القاعدة والعبارة.</p>}
          <button type="button" className={secondary + ' w-full'} disabled={!canPreview || busy}
            onClick={() => void submit('preview')}><Play size={16} aria-hidden /> معاينة القاعدة</button>
          <p className="text-xs text-slate-600">تستعرض المعاينة مواد سابقة دون تنفيذ. تسري القاعدة على الأحداث الجديدة بعد التفعيل فقط.</p>
          {review && <div className="space-y-3 border-t border-slate-200 pt-3">
            <p role="status" className="font-bold">{review.matches ? 'عدد المطابقات في المعاينة ' + review.matches : 'لا توجد مطابقات حاليًا.'}</p>
            <ul className="list-inside list-disc space-y-1 text-xs text-slate-700">
              {review.examples.map((text, index) => <li key={index}>{text}</li>)}
            </ul>
            <button type="button" className={primary + ' w-full'} onClick={() => void submit('create')}>
              <Check size={17} aria-hidden />{scope === 'system' ? 'تأكيد طلب الاعتماد' : 'تأكيد التفعيل'}
            </button>
          </div>}
        </div>
      </fieldset>}
      <div className="space-y-2 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold">القواعد المحفوظة ({desk.rules.length})</h3>
          <div className="min-w-0 grow sm:max-w-80">
            <input type="search" className={taskFilterInput} aria-label="بحث في قواعد المتابعة" placeholder="ابحث بالاسم أو المصدر أو الحالة"
              value={query} onChange={e => setQuery(e.target.value)} />
          </div>
        </div>
        {!visible.length && <p className="text-slate-600">{query ? 'لا توجد قواعد تطابق البحث.' : 'لا توجد قواعد محفوظة في هذا النطاق.'}</p>}
        {visible.map(rule => {
          const options: Command[] = [];
          if (rule.state === 'pending' && rule.canApprove) options.push('approve', 'reject');
          if (rule.canManage) {
            if (rule.state === 'active') options.push('pause');
            if (rule.state === 'paused') options.push('resume');
            options.push('archive');
          }
          return <article key={rule.id} aria-label={rule.name} className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-2">
            <div className="min-w-0 grow basis-64 space-y-1">
              <h4 className="font-bold">{rule.name} <span className={rule.state === 'active' ? 'text-emerald-800' : 'text-slate-600'}>· {states[rule.state]}</span></h4>
              <p>{ruleDescription(rule, rule.sourceLabel, desk)}</p>
              <p className="text-xs text-slate-600">{rule.ownerName} · عدد المطابقات {rule.hits}
                {rule.lastAt && ' · آخر مطابقة ' + new Date(rule.lastAt).toLocaleString('ar')}</p>
            </div>
            <div className="flex min-w-0 flex-wrap gap-1">{options.map(command => {
              const [text, Icon] = commands[command];
              return <button type="button" className={secondary} key={command} disabled={busy} onClick={() => void submit(command, rule)}>
                <Icon size={15} aria-hidden /> {text}
              </button>;
            })}</div>
          </article>;
        })}
      </div>
    </>}
  </section>;
}

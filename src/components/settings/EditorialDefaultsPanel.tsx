import { useState } from 'react';
import { SearchableSelect } from '../common/SearchableSelect';
import { readinessProfiles, type ReadinessProfile } from '../../shared/editorialReadiness';
import { newsApprovalLabels, urgentApprovalAllowed } from '../../shared/newsApproval';
import { RotateCcw, Search, X } from 'lucide-react';
import { matchesQuery } from '../../shared/search';
import { RbacService } from '../../services/rbacService';
import { stationPlacementLabel, type Station } from '../../shared/stations';
import type { StationEditorialDefaults, User } from '../../types';
import { GENERAL_INPUT } from './SettingsNav';
import { deskDutyLabels, editorialKeys, editorialLabels, priorityLabels, type EditorialKey, type Overrides } from './editorialScope';

const filters = { all: 'الكل', inherited: 'موروث', custom: 'مخصّص', edited: 'معدّل' } as const;
const descriptions: Record<EditorialKey, string> = {
  newsReadiness: 'تتغيّر أوزان فحص الخبر داخل المحرر من دون تعديل شروط الاعتماد.',
  urgentReadiness: 'للعاجل والأولوية العاجلة والحرجة. يُنصح بزيادة وزن المصدر.',
  reportReadiness: 'لقصص النشرة المصوّرة. يُنصح بزيادة وزن الفيديو والمدة والجرافيك.',
  studioReadiness: 'لقصص النشرة التي لا تتطلب فيديو.',
  editorialLockMode: 'يسمح القفل الصارم لمحرر واحد بالكتابة. في وضع التنبيه يمكن لزميله الكتابة أيضًا، ويُرفض الحفظ إذا تغيّرت النسخة. يطبّق على جميع المحطات.',
  newsApprovalPolicy: 'اختر إن كان الاعتماد يتطلّب تدقيق النص، وإن كان القرار النهائي لموظف آخر. تعديل النص أو المصدر أو الوسائط يتطلب تدقيقًا جديدًا.',
  urgentApprovalException: 'يسمح للمخوّل بالاعتماد بتجاوز التدقيق لأولوية عاجلة أو حرجة فقط بعد تسجيل السبب. لا يغيّر شروط النشر.',
  deskDutyPolicy: 'عند وجود جدول يقتصر التنبيه على المناوبين الآن. اختر «المناوبون فقط» لمنع الإرسال عند غياب الجدول.',
  deskBackupId: 'يصل التصعيد إلى البديل المخوّل بالعاجل إذا لم يؤكد أحد الاستلام.',
  deskChiefId: 'يصل التصعيد إلى رئيس التحرير المخوّل بالاعتماد إذا استمر الانتظار. لا يتكرر التنبيه للمستلم نفسه.',
  deskBackupMinutes: 'من لحظة تسجيل العاجل على الخادم. اترك البديل دون اختيار لإيقاف هذه المرحلة.',
  deskChiefMinutes: 'من لحظة تسجيل العاجل على الخادم. اترك الرئيس دون اختيار لإيقاف هذه المرحلة.',
  bulletinReminderMinutes: 'تنبيه واحد للمحرر المسؤول إذا غابت القصص أو بقيت قصص بانتظار الاعتماد. اختر من ١ إلى ١٢٠ دقيقة أو صفرًا للإيقاف.',
  defaultNewsPriority: 'القيمة الأولية عند إنشاء خبر.',
  defaultSegmentDurationSeconds: 'المدة المقترحة للفقرة الجديدة.',
  breakingDurationHours: 'مدة بقاء الخبر عاجلًا عند تشغيله.',
  fieldBreakingLineLimit: 'اتركه فارغًا أو أدخل صفرًا لإلغاء الحد. يظهر تنبيه عند تجاوزه دون اقتطاع الكتابة أو الإملاء.',
  wireSourceMinimum: 'يعرض قسم المصادر تنبيهًا عند تغطية مصادر مختلفة للحدث نفسه. اختر صفرًا لإيقاف التنبيه.',
  wireWindowMinutes: 'تُحسب المدة من وقت ورود البرقيات إلى مدار. الافتراضي ١٠ دقائق.',
  editorAssistantEnabled: 'يبقى استخدامه اختياريًا وضمن صلاحيات الموظف وسياسة المؤسسة.',
};
const ids: Record<EditorialKey, string> = {
  newsReadiness: 'news-readiness', urgentReadiness: 'urgent-readiness',
  reportReadiness: 'report-readiness', studioReadiness: 'studio-readiness',
  editorialLockMode: 'editorial-lock-mode',
  newsApprovalPolicy: 'station-approval-policy',
  urgentApprovalException: 'station-urgent-exception',
  deskDutyPolicy: 'desk-duty-policy', deskBackupId: 'desk-backup-user', deskChiefId: 'desk-chief-user',
  deskBackupMinutes: 'desk-backup-minutes', deskChiefMinutes: 'desk-chief-minutes',
  defaultNewsPriority: 'station-priority-select', defaultSegmentDurationSeconds: 'station-duration-input',
  editorAssistantEnabled: 'station-assistant-checkbox', breakingDurationHours: 'station-breaking-input',
  fieldBreakingLineLimit: 'station-field-line-limit',
  wireSourceMinimum: 'station-wire-minimum', wireWindowMinutes: 'station-wire-window',
  bulletinReminderMinutes: 'station-bulletin-reminder',
};

interface Props {
  stations: Station[];
  members: User[];
  defaults: Required<StationEditorialDefaults>;
  baseline: Required<StationEditorialDefaults>;
  overrides: Overrides;
  previous: Overrides;
  onChange: <K extends EditorialKey>(id: string, key: K, value: StationEditorialDefaults[K]) => void;
}

export function EditorialDefaultsPanel({ stations, members, defaults, baseline, overrides, previous, onChange }: Props) {
  const [scope, setScope] = useState('');
  const [exampleUrgent, setExampleUrgent] = useState(false);
  const [filter, setFilter] = useState<keyof typeof filters>('all');
  const [query, setQuery] = useState('');
  const values = { ...defaults, ...overrides[scope] };
  const inherited = (key: EditorialKey) => Boolean(scope) && overrides[scope]?.[key] === undefined;
  const changed = (key: EditorialKey) => scope ? previous[scope]?.[key] !== overrides[scope]?.[key] : baseline[key] !== defaults[key];
  const visible = editorialKeys.filter(key => !(scope && key === 'editorialLockMode') && matchesQuery(query, editorialLabels[key], descriptions[key], key === 'editorAssistantEnabled' ? 'AI الذكاء الاصطناعي' : '') &&
    (filter === 'all' || (filter === 'edited' ? changed(key) : filter === 'inherited' ? inherited(key) : !inherited(key))));
  const control = (key: EditorialKey) => {
    const id = ids[key];
    const described = id + '-description';
    if (key === 'deskDutyPolicy') return <select id={id} aria-describedby={described} value={values[key]}
      className={GENERAL_INPUT} onChange={event => onChange(scope, key, event.target.value as keyof typeof deskDutyLabels)}>
      {Object.entries(deskDutyLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>;
    if (key === 'deskBackupId' || key === 'deskChiefId') {
      const users = members.filter(user => user.isActive !== false && !user.deletedAt &&
        (!scope || user.stationId === scope) && RbacService.hasPermission(user, 'news.view') &&
        RbacService.hasPermission(user, key === 'deskChiefId' ? 'news.approve' : 'news.breaking_push'));
      return <SearchableSelect id={id} key={scope + key} label={editorialLabels[key]} searchLabel={key === 'deskChiefId' ? 'البحث عن معتمد التصعيد' : 'البحث عن مناوب بديل'} aria-describedby={described} value={values[key] || ''}
        className={GENERAL_INPUT} onChange={value => onChange(scope, key, value)}
        options={[{ value: '', label: 'بلا تصعيد', fixed: true },
          ...(values[key] && !users.some(user => user.id === values[key]) ? [{value:values[key],label:'غير متاح لهذه المحطة',disabled:true}] : []),
          ...users.map(user => ({ value:user.id, label:user.fullName + ' · ' + (stations.find(s => s.id === user.stationId)?.name ?? 'بلا محطة') }))]} />;
    }
    if (key === 'deskBackupMinutes' || key === 'deskChiefMinutes') return <input id={id} aria-describedby={described}
      type="number" min={1} max={120} required step={1} inputMode="numeric" value={values[key] || ''}
      onChange={event => onChange(scope, key, Number(event.target.value))} className={GENERAL_INPUT + ' tabular-nums'} />;
    if (key === 'newsReadiness' || key === 'urgentReadiness' || key === 'reportReadiness' || key === 'studioReadiness')
      return <select id={id} aria-describedby={described} value={values[key]} className={GENERAL_INPUT}
        onChange={event => onChange(scope, key, event.target.value as ReadinessProfile)}>
        {Object.entries(readinessProfiles).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>;
    if (key === 'editorialLockMode') return <select id={id} aria-describedby={described} value={values[key]}
      className={GENERAL_INPUT} onChange={event => onChange(scope, key, event.target.value as typeof values.editorialLockMode)}>
      <option value="strict">القفل الصارم</option>
      <option value="warn">التنبيه فقط مع حماية النسخة</option>
    </select>;
    if (key === 'newsApprovalPolicy') return <select id={id} aria-describedby={described} value={values[key]}
      className={GENERAL_INPUT} onChange={event => onChange(scope, key, event.target.value as typeof values.newsApprovalPolicy)}>
      {Object.entries(newsApprovalLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>;
    if (key === 'editorAssistantEnabled' || key === 'urgentApprovalException') return <input id={id} type="checkbox" className="size-5 cursor-pointer accent-blue-700"
      aria-describedby={described} checked={values[key]} onChange={event => onChange(scope, key, event.target.checked)} />;
    if (key === 'defaultNewsPriority') return <select id={id} aria-describedby={described} value={values[key]}
      className={GENERAL_INPUT} onChange={event => onChange(scope, key, event.target.value as typeof values.defaultNewsPriority)}>
      {Object.entries(priorityLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>;
    if (key === 'bulletinReminderMinutes') return <input id={id} aria-describedby={described} type="number"
      inputMode="numeric" min={0} max={120} step={1} placeholder="معطّل" value={values[key] || ''}
      onChange={event => onChange(scope, key, Number(event.target.value))} className={GENERAL_INPUT + ' tabular-nums'} />;
    if (key === 'wireSourceMinimum') return <select id={id} aria-describedby={described} value={values[key]}
      onChange={event => onChange(scope, key, Number(event.target.value))} className={GENERAL_INPUT}>
      <option value={0}>معطّل</option>
      {Array.from({ length: 9 }, (_, i) => <option key={i + 2} value={i + 2}>{i + 2}</option>)}
    </select>;
    if (key === 'wireWindowMinutes') return <input id={id} aria-describedby={described} type="number"
      required inputMode="numeric" min={1} max={60} step={1} value={values[key] || ''}
      onChange={event => onChange(scope, key, Number(event.target.value))} className={GENERAL_INPUT + ' tabular-nums'} />;
    if (key === 'fieldBreakingLineLimit') return <input id={id} aria-describedby={described} type="number"
      inputMode="numeric" min={0} step={1} placeholder="بلا حد" value={values[key] || ''}
      onChange={event => onChange(scope, key, Number(event.target.value))} className={GENERAL_INPUT + ' tabular-nums'} />;
    const segment = key === 'defaultSegmentDurationSeconds';
    return <input id={id} aria-describedby={described} required type="number" min={segment ? 10 : 0.25} max={segment ? 3600 : 24}
      step={segment ? 1 : 0.25} inputMode={segment ? 'numeric' : 'decimal'} value={values[key] || ''}
      onChange={event => onChange(scope, key, Number(event.target.value))} className={GENERAL_INPUT + ' tabular-nums'} />;
  };
  return <div className="@container/editorial min-w-0">
    <div className="grid gap-2 @[29rem]/editorial:grid-cols-2 @[29rem]/editorial:items-end">
      <label className="grid min-w-0 gap-1 font-semibold text-slate-800">نطاق الافتراضات التحريرية
        <select className={GENERAL_INPUT + ' font-normal'} value={scope} onChange={event => { setScope(event.target.value); setFilter('all'); }}>
          <option value="">المؤسسة · كل المحطات</option>
          {stations.map(station => <option key={station.id} value={station.id}>{stationPlacementLabel(station.id, stations)}</option>)}
        </select>
      </label>
      <div className="relative">
        <Search size={17} aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-slate-600" />
        <input aria-label="بحث في الافتراضات التحريرية" placeholder="ابحث عن إعداد تحريري" type="search" value={query}
          className={GENERAL_INPUT + ' ps-9 pe-11 [&::-webkit-search-cancel-button]:hidden'}
          onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); if (event.key === 'Escape') setQuery(''); }}
          onChange={event => setQuery(event.target.value)} />
        {query && <button type="button" className="absolute end-0 top-0 grid size-11 place-items-center text-slate-700"
          aria-label="مسح بحث الافتراضات" onClick={() => setQuery('')}><X size={16} aria-hidden="true" /></button>}
      </div>
    </div>
    <p className="mt-2 text-xs leading-5 text-slate-600">
      {scope ? 'تتبع المحطة قيم المؤسسة حتى تخصّصها. يقتصر التخصيص على هذه الافتراضات.' : 'تسري تغييرات المؤسسة على كل محطة لم تخصّص هذا الإعداد.'}
    </p>
    <details className="mt-3 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm">
      <summary className="cursor-pointer font-bold">محاكاة اعتماد خبر في النطاق المحدد</summary>
      <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={exampleUrgent}
        onChange={event => setExampleUrgent(event.target.checked)} />خبر عاجل</label>
      <p>المؤسسة · {newsApprovalLabels[defaults.newsApprovalPolicy]}</p>
      <p>المسار الفعلي · {newsApprovalLabels[values.newsApprovalPolicy]} · {scope && !inherited('newsApprovalPolicy') ? 'تخصيص المحطة مقدّم على المؤسسة' : 'من المؤسسة'}</p>
      <p>{values.newsApprovalPolicy === 'direct' ? 'لا يلزم استثناء' : urgentApprovalAllowed({ priority: exampleUrgent ? 'URGENT' : 'NORMAL' }, values)
        ? 'يمكن طلب استثناء بسبب موثّق' : 'لا ينطبق استثناء العاجل'} · {scope && !inherited('urgentApprovalException') ? 'من المحطة' : 'من المؤسسة'}</p>
    </details>
    <div role="group" aria-label="تصفية الافتراضات" className="mt-3 flex flex-wrap gap-1.5">
      {(Object.keys(filters) as (keyof typeof filters)[]).filter(key => scope || key === 'all' || key === 'edited').map(key =>
        <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}
          className={'min-h-11 rounded-lg border px-3 text-sm font-semibold pointer-fine:min-h-9 ' +
            (filter === key ? 'border-blue-700 bg-blue-700 text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100')}>{filters[key]}</button>)}
    </div>
    <div className="mt-3 divide-y divide-slate-200 border-t border-slate-200">
      {visible.map(key => <div key={key} className={'grid items-center gap-2 py-3 @[29rem]/editorial:grid-cols-[minmax(0,1fr)_10rem] ' +
        (changed(key) ? 'border-s-2 border-s-blue-700 bg-blue-50 px-3' : '')}>
        <div className="min-w-0">
          <label htmlFor={ids[key]} className="font-semibold text-slate-900">{editorialLabels[key]}</label>
          {scope && <span className="ms-2 inline-block text-xs text-slate-700">{inherited(key) ? 'موروث من المؤسسة' : 'مخصّص للمحطة'}</span>}
          {changed(key) && <span className="ms-2 inline-block text-xs font-semibold text-blue-800">معدّل</span>}
          <p id={ids[key] + '-description'} className="mt-1 text-xs leading-5 text-slate-600">{descriptions[key]}</p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2">
          {control(key)}
          {scope && !inherited(key) && <button type="button" onClick={() => onChange(scope, key, undefined)}
            aria-label={'استعادة الموروث · ' + editorialLabels[key]} className="inline-flex min-h-11 items-center gap-1 text-xs font-semibold text-blue-800 hover:underline">
            <RotateCcw size={14} aria-hidden="true" />استعادة الموروث
          </button>}
        </div>
      </div>)}
      {!visible.length && <div className="flex flex-wrap items-center justify-between gap-2 py-3">
        <p className="text-sm text-slate-700">لا توجد إعدادات مطابقة.</p>
        <button type="button" className="min-h-11 text-sm font-semibold text-blue-800 hover:underline"
          onClick={() => { setQuery(''); setFilter('all'); }}>عرض الكل</button>
      </div>}
    </div>
  </div>;
}

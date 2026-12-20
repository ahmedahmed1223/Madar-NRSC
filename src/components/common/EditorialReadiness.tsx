import { readinessProfiles, type newsReadiness } from '../../shared/editorialReadiness';

export function EditorialReadiness({ result }: { result: ReturnType<typeof newsReadiness> }) {
  const blockers = result.items.filter(item => !item.pass && item.block);
  return <details className="rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs text-slate-800">
    <summary className="cursor-pointer py-2.5 leading-5">
      <strong>جاهزية المادة · {result.points} من 100</strong>
      {result.seconds > 0 && <span> · قراءة المذيع {result.seconds} ث</span>}
      {blockers.length > 0 && <span className="block font-semibold text-amber-800">
        {blockers.map(item => 'يمنع ' + item.block + ' · ' + item.label).join('، ')}
      </span>}
    </summary>
    <ul className="mb-2 grid gap-1 sm:grid-cols-2">
      {result.items.map(item => <li key={item.key} className="flex items-center gap-2 rounded-md bg-white p-2">
        <span className={item.pass ? 'text-emerald-700' : 'text-amber-800'}>{item.pass ? 'مكتمل' : 'راجع'}</span>
        {item.label}<bdi className="ms-auto tabular-nums">{item.pass ? item.weight : 0}/{item.weight}</bdi>
      </li>)}
    </ul>
    <p className="pb-3 text-slate-600">الوزن · {readinessProfiles[result.profile]}. يبقى اعتماد المادة وفحص حقوق البث منفصلين.</p>
  </details>;
}

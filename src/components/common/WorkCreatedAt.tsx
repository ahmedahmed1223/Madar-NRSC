import { formatDay, formatReadingTime } from '../../shared/dateFormat';

/** Historical records can lack a creation stamp. Neither delivery nor last edit is a substitute. */
export function WorkCreatedAt({ createdAt, inList = false }: { createdAt?: string; inList?: boolean }) {
  const value = createdAt && Number.isFinite(Date.parse(createdAt))
    ? <time className="tabular-nums" dateTime={createdAt}>
        <bdi>{/^\d{4}-\d\d-\d\d$/.test(createdAt) ? formatDay(createdAt) : formatReadingTime(createdAt)}</bdi>
      </time>
    : 'غير مسجّل';
  const label = 'تاريخ الإنشاء';
  return inList
    ? <><dt className="text-slate-700">{label}</dt><dd className="break-words text-slate-900">{value}</dd></>
    : <span className="text-slate-600">{label} <strong className="text-slate-800">{value}</strong></span>;
}

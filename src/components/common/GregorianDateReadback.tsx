/**
 * Native date inputs keep keyboard editing, OS pickers, and ISO values. The
 * browser may choose its own order for the visible segments, so show an
 * unambiguous Gregorian day/month/year readback without converting time zones.
 */
export function GregorianDateReadback({ id, value, withTime = false }: { id: string; value: string; withTime?: boolean }) {
  const parts = /^(\d{4,})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/u.exec(value);
  const formatted = parts ? `${parts[3]}/${parts[2]}/${parts[1]}${withTime && parts[4] ? ` · ${parts[4]}:${parts[5]}` : ''}` : '';
  return <small id={id} className="text-2xs font-normal text-slate-500 tabular-nums">
    {formatted ? <bdi dir="ltr">{formatted}</bdi> : withTime ? 'يوم/شهر/سنة — ساعة:دقيقة' : 'يوم/شهر/سنة'}
  </small>;
}

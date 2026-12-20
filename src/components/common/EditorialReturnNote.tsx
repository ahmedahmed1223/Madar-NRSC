import { zoneOptions } from '../../shared/dateFormat';

export function EditorialReturnNote({ note, reviewer, at }: { note: string; reviewer?: string; at?: string }) {
  return <aside aria-label="سبب الإعادة للتعديل" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
    <div className="flex flex-wrap items-baseline gap-x-2">
      <strong>مُعاد للتعديل</strong>
      {reviewer && <bdi>{reviewer}</bdi>}
      {at && Number.isFinite(Date.parse(at)) && <time dateTime={at} className="text-xs">
        {new Date(at).toLocaleString('ar', { ...zoneOptions(), dateStyle: 'long', timeStyle: 'short' })}
      </time>}
    </div>
    <p className="mt-1 whitespace-pre-wrap wrap-anywhere" dir="auto">{note}</p>
  </aside>;
}

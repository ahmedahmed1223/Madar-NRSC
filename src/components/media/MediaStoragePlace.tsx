import { useEffect, useState } from 'react';
import { Cloud, HardDrive, Link2, Network } from 'lucide-react';
import { MEDIA_STORAGE_SERVICES, usesDatedDestinationFolder, type MediaStoragePlace, type NamedMediaDestination, type StorageLocations, type StorageStatus } from '../../shared/storage';
import { apiFetch } from '../../services/http';
import { storageClient } from '../../services/storageClient';

const destinationEndpoint = '/api/v1/storage/destinations';

export function defaultMediaPlace(status: StorageStatus | null | undefined): MediaStoragePlace | undefined {
  if (!status) return undefined;
  const provider = status.primaryMedia ?? 'local';
  if (provider === 'dropbox' || provider === 'gdrive') return {
    provider, account: status[provider].account, path: status[provider].root,
  };
  return { provider };
}

export function plannedDestinationPlace(destination: NamedMediaDestination, folder: string): MediaStoragePlace {
  return {
    provider: destination.provider, account: destination.account, destination: destination.label,
    path: [destination.root, folder.trim() || destination.uploadBase].filter(Boolean).join('/') || '/',
  };
}

interface DestinationChoices { choices: NamedMediaDestination[]; primary?: MediaStoragePlace; failed?: boolean }

export function useNamedMediaDestinations(online = true, scope?: string) {
  const [resolved, setResolved] = useState<{ scope?: string; value: DestinationChoices }>();
  useEffect(() => {
    if (scope) {
      try {
        const value = sessionStorage.getItem('madar.media-destinations.' + scope);
        if (value) setResolved({ scope, value: JSON.parse(value) as DestinationChoices });
      } catch { /* A browser may block session storage. */ }
    }
    if (!online) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]);
    void Promise.allSettled([
      apiFetch<{ data: NamedMediaDestination[] }>(destinationEndpoint, { signal }),
      ...(scope ? [storageClient.status(signal)] as const : []),
    ] as const).then(([list, settings]) => {
      if (controller.signal.aborted) return;
      const value = { choices: list.status === 'fulfilled' ? list.value.data.filter(d => d.writable) : [],
        failed: list.status === 'rejected',
        primary: defaultMediaPlace(settings?.status === 'fulfilled' ? settings.value : undefined) };
      setResolved({ scope, value });
      if (scope && !value.failed) try { sessionStorage.setItem('madar.media-destinations.' + scope, JSON.stringify(value)); } catch { /* Optional browser storage. */ }
    });
    return () => controller.abort();
  }, [online, scope]);
  return resolved && resolved.scope === scope ? resolved.value : undefined;
}

const defaultLabels = { department: 'وجهة القسم', station: 'وجهة المحطة' };
export const preferredMediaDestination = (choices: NamedMediaDestination[]) =>
  choices.find(item => item.recommended === 'department') ?? choices.find(item => item.recommended === 'station');

function StorageServiceIcon({ provider }: { provider: MediaStoragePlace['provider'] }) {
  const Icon = provider === 'local' ? HardDrive : provider === 'dropbox' || provider === 'gdrive' ? Cloud : Network;
  return <Icon size={14} strokeWidth={1.8} aria-hidden="true" className="shrink-0" />;
}

export function MediaStorageBadge({ location, external }: { location?: StorageLocations; external?: boolean }) {
  const confirmed = location?.copies.filter(copy => copy.state === 'DONE') ?? [];
  const provider = location?.primary?.provider ?? (location?.local ? 'local' : confirmed[0]?.target);
  if (!provider && !external) return null;
  const additional = confirmed.filter(copy => copy.target !== (provider === 'nas' ? 'share' : provider)).length;
  return <span className="inline-flex max-w-full flex-wrap items-center gap-x-1.5 rounded-lg bg-slate-50 px-2 py-1 text-xs font-semibold text-slate-700">
    {provider ? <><StorageServiceIcon provider={provider} /> {MEDIA_STORAGE_SERVICES[provider]}</> :
      <><Link2 size={14} aria-hidden="true" className="shrink-0" /> رابط خارجي</>}
    {additional > 0 && <span className="font-normal text-slate-600">· {additional.toLocaleString('ar')} نسخة إضافية</span>}
  </span>;
}

export function StoragePlaceLine({ place }: { place: MediaStoragePlace }) {
  const detail = [place.account, place.destination !== place.account ? place.destination : undefined].filter(Boolean).join(' · ');
  return <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-2 [overflow-wrap:anywhere]">
    <strong className="inline-flex items-center gap-1.5"><StorageServiceIcon provider={place.provider} /> {MEDIA_STORAGE_SERVICES[place.provider]}</strong>
    {detail && <bdi>{detail}</bdi>}
    {place.path && <bdi className="min-w-0 text-xs font-normal text-slate-600">{place.path}</bdi>}
  </span>;
}

export function NamedMediaDestinationPicker({ choices, id, folder, onChange, disabled, primary, loading, failed }: {
  choices: NamedMediaDestination[];
  id: string;
  folder: string;
  onChange: (id: string, folder: string) => void;
  disabled?: boolean;
  primary?: MediaStoragePlace;
  loading?: boolean;
  failed?: boolean;
}) {
  const destination = choices.find(item => item.id === id);
  const place = destination ? plannedDestinationPlace(destination, folder) : id ? undefined : primary;
  const input = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900';
  const rank = { department: 0, station: 1, other: 2 };
  const ordered = [...choices].sort((a, b) => rank[a.recommended ?? 'other'] - rank[b.recommended ?? 'other']);
  return <fieldset disabled={disabled || loading} className="grid min-w-0 gap-2 rounded-lg border border-slate-200 px-3 py-2 sm:grid-cols-2">
    <legend className="px-1 text-sm font-semibold text-slate-800">مكان الحفظ</legend>
    <label className="grid min-w-0 gap-1 text-xs font-semibold text-slate-700">
      الحفظ في
      <select className={input} value={id} onChange={event => onChange(event.target.value, '')}>
        <option value="">مكان الحفظ الرئيسي للمكتبة</option>
        {id && !destination && <option value={id}>الوجهة المحددة لم تعد متاحة</option>}
        {ordered.map(item => <option key={item.id} value={item.id}>
          {item.recommended ? defaultLabels[item.recommended] + ' · ' + item.label : MEDIA_STORAGE_SERVICES[item.provider] + ' · ' + item.label}
        </option>)}
      </select>
    </label>
    {destination && <label className="grid min-w-0 gap-1 text-xs font-semibold text-slate-700">
      مجلد فرعي داخل الوجهة (اختياري)
      <input className={input} dir="auto" maxLength={512} value={folder} onChange={event => onChange(id, event.target.value)} />
    </label>}
    <p className="min-w-0 text-sm text-slate-700 sm:col-span-2">
      {loading ? 'جارٍ تحديد أماكن الحفظ…' : failed ? 'تعذّر جلب وجهات القسم والمحطة. يمكنك حفظ الملف في المكان الرئيسي.' :
        place ? <StoragePlaceLine place={{ ...place, destination: undefined }} /> : id ? 'اختر وجهة متاحة' : 'يحدّد الخادم مكان الحفظ الرئيسي عند الاتصال'}
    </p>
    {destination && usesDatedDestinationFolder(destination.provider, folder.trim()) && (
      <p className="text-xs text-slate-700 sm:col-span-2">يحدّد مدار مجلد المحطة والسنة والشهر واليوم بتوقيت المحطة عند بدء الرفع. لاختيار مسار آخر، اكتب المجلد الفرعي.</p>
    )}
  </fieldset>;
}

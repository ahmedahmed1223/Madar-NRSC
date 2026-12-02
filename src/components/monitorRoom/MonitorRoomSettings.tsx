import { useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Save, Trash2 } from 'lucide-react';
import { apiFetch } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { notify } from '../../services/notify';
import { MONITOR_SLOTS, monitorSourceUrl, type MonitorChannel, type MonitorConfig, type MonitorStation } from '../../shared/monitorRoom';
import type { NewsSource } from '../../types';
import { MonitorPlayer } from './MonitorPlayer';
import { control, action, primary } from './styles';

function FeedPicker({ feeds, selected, onChange, label }: {
  feeds: NewsSource[]; selected: string[]; onChange: (ids: string[]) => void; label: string;
}) {
  return <details className="rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700">
    <summary className="cursor-pointer py-1 font-semibold">{label} ({selected.length})</summary>
    {feeds.length === 0 && <p className="py-2 text-sm">أضف روابط RSS أو Atom من إعدادات «المصادر» أولًا.</p>}
    <div className="max-h-48 overflow-auto">
      {feeds.map(feed => <label key={feed.id} className="flex min-h-10 cursor-pointer items-center gap-2 text-sm">
        <input type="checkbox" checked={selected.includes(feed.id)} onChange={event =>
          onChange(event.target.checked ? [...selected, feed.id] : selected.filter(id => id !== feed.id))} />
        <span>{feed.name}{feed.feedEnabled ? '' : ' (متوقفة)'}</span>
      </label>)}
    </div>
  </details>;
}

export function MonitorRoomSettings({ station, sources, onSave, onCancel, onSources }: {
  station: MonitorStation; sources: NewsSource[]; onSave: (config: MonitorConfig) => void;
  onCancel: () => void; onSources?: () => void;
}) {
  const feeds = sources.filter(source => source.feedUrl);
  const [draft, setDraft] = useState(() => {
    const valid = new Set(feeds.map(feed => feed.id));
    return { ...station.config, feedIds: station.config.feedIds.filter(id => valid.has(id)),
      channels: station.config.channels.map(channel => ({ ...channel, feedIds: channel.feedIds.filter(id => valid.has(id)) })) };
  });
  const [trial, setTrial] = useState<MonitorChannel>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const patch = (id: string, values: Partial<MonitorChannel>) => setDraft(current => ({
    ...current, channels: current.channels.map(channel => channel.id === id ? { ...channel, ...values } : channel),
    defaultIds: values.enabled === false ? current.defaultIds.filter(defaultId => defaultId !== id) : current.defaultIds,
  }));
  function move(index: number, step: number) {
    setDraft(current => {
      const channels = current.channels.slice();
      [channels[index], channels[index + step]] = [channels[index + step], channels[index]];
      return { ...current, channels };
    });
  }
  async function save() {
    setSaving(true);
    setError('');
    try {
      const { data } = await apiFetch<{ data: MonitorConfig }>('/api/v1/monitor-room/' + encodeURIComponent(station.id), {
        method: 'PUT', json: { ...draft, defaultIds: draft.channels.filter(channel => draft.defaultIds.includes(channel.id)).map(channel => channel.id) },
      });
      notify({ type: 'success', message: 'حُفظت إعدادات غرفة المراقبة' });
      onSave(data);
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : 'تعذّر حفظ الإعدادات';
      setError(message);
      notify({ type: 'error', message });
    } finally {
      setSaving(false);
    }
  }

  return <form className="space-y-4" onSubmit={event => { event.preventDefault(); if (!saving) void save(); }}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h2 className="font-bold">إعدادات مصادر المراقبة</h2><p className="text-sm text-slate-600 dark:text-slate-300">{station.name}</p></div>
      {onSources && <button type="button" onClick={onSources} className={action}>إعدادات RSS وAtom</button>}
    </div>
    <fieldset disabled={saving} className="space-y-4">
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.autoplay}
        onChange={event => setDraft(current => ({ ...current, autoplay: event.target.checked }))} />
        تشغيل القنوات المحددة تلقائيًا دون صوت
      </label>
      <FeedPicker feeds={feeds} selected={draft.feedIds} label="خلاصات مستقلة للمحطة" onChange={feedIds => setDraft(current => ({ ...current, feedIds }))} />
      {draft.channels.map((channel, index) => <fieldset key={channel.id} className="space-y-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
        <legend className="px-1 font-semibold">{channel.name || 'قناة جديدة'}</legend>
        <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto]">
          <label className="grid gap-1 text-sm">اسم القناة<input className={control} required maxLength={80} value={channel.name}
            onChange={event => patch(channel.id, { name: event.target.value })} /></label>
          <label className="grid gap-1 text-sm">رابط HTTPS<input className={control} type="url" required maxLength={2048} inputMode="url" dir="ltr"
            value={channel.url} onChange={event => patch(channel.id, { url: event.target.value })} /></label>
          <label className="grid gap-1 text-sm">نوع المصدر<select className={control} value={channel.format} onChange={event =>
            patch(channel.id, { format: event.target.value as MonitorChannel['format'] })}>
            <option value="hls">بث HLS (m3u8)</option><option value="video">رابط فيديو مباشر</option><option value="external">صفحة خارجية</option>
          </select></label>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <label className="inline-flex min-h-11 items-center gap-2"><input type="checkbox" checked={channel.enabled}
            onChange={event => patch(channel.id, { enabled: event.target.checked })} /> إتاحة القناة</label>
          <label className="inline-flex min-h-11 items-center gap-2"><input type="checkbox" checked={draft.defaultIds.includes(channel.id)}
            disabled={!channel.enabled || (!draft.defaultIds.includes(channel.id) && draft.defaultIds.length >= MONITOR_SLOTS)}
            onChange={event => setDraft(current => ({ ...current, defaultIds: event.target.checked
              ? [...current.defaultIds, channel.id] : current.defaultIds.filter(id => id !== channel.id) }))} /> عرض افتراضي</label>
          <button type="button" className={action} disabled={index === 0} title="تحريك لأعلى" aria-label={'تحريك لأعلى ' + channel.name} onClick={() => move(index, -1)}><ArrowUp size={17} /></button>
          <button type="button" className={action} disabled={index + 1 >= draft.channels.length} title="تحريك لأسفل" aria-label={'تحريك لأسفل ' + channel.name} onClick={() => move(index, 1)}><ArrowDown size={17} /></button>
          <button type="button" className={action} title="إزالة القناة" aria-label={'إزالة ' + channel.name} onClick={async () => {
            if (!await confirmDialog({ title: 'إزالة القناة؟', message: 'تُزال القناة عند حفظ الإعدادات.', confirmLabel: 'إزالة' })) return;
            setDraft(current => ({ ...current, channels: current.channels.filter(row => row.id !== channel.id),
              defaultIds: current.defaultIds.filter(id => id !== channel.id) }));
            if (trial?.id === channel.id) setTrial(undefined);
          }}><Trash2 size={17} /></button>
          {channel.format === 'external' ? (
            monitorSourceUrl(channel.url) && <a className={action} href={channel.url} rel="noreferrer" target="_blank">فتح الرابط</a>
          ) : (
            <button type="button" className={action} disabled={!monitorSourceUrl(channel.url)}
              onClick={() => setTrial({ ...channel })}>اختبار التشغيل</button>
          )}
        </div>
        <FeedPicker feeds={feeds} selected={channel.feedIds} label="خلاصات القناة" onChange={feedIds => patch(channel.id, { feedIds })} />
      </fieldset>)}
      <button type="button" className={action} disabled={draft.channels.length >= 40} onClick={() => setDraft(current => ({
        ...current, channels: [...current.channels, { id: crypto.randomUUID(), name: '', url: '', format: 'hls', enabled: true, feedIds: [] }],
      }))}><Plus size={17} /> إضافة قناة</button>
    </fieldset>
    {trial && <section className="max-w-lg overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700">
      <div className="flex items-center justify-between px-3"><h3 className="font-bold">اختبار {trial.name}</h3>
        <button type="button" className={action} onClick={() => setTrial(undefined)}>إغلاق الاختبار</button></div>
      <MonitorPlayer key={JSON.stringify(trial)} channel={trial} muted />
    </section>}
    {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <button className={primary} type="submit" disabled={saving}><Save size={17} />{saving ? 'جارٍ الحفظ…' : 'حفظ الإعدادات'}</button>
      <button type="button" className={action} disabled={saving} onClick={onCancel}>رجوع إلى المراقبة</button>
    </div>
  </form>;
}

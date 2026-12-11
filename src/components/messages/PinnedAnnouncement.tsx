import { Pin } from 'lucide-react';
import { useLiveData } from '../../hooks/useLiveData';
import { apiFetch } from '../../services/http';
import { dataStore } from '../../services/dataStore';
import { COLLECTIONS } from '../../shared/collections';
import { isPrivateChannel, messageEntryPath, type ChatPin } from '../../shared/chat';

export async function changeAnnouncementPin(channel: string, messageId: string, remove: boolean) {
  await apiFetch('/api/v1/chat/pin', { method: 'POST', json: { channel, messageId, remove } });
  await dataStore.pull();
}

export function usePinnedAnnouncement(channel: string) {
  useLiveData(['chatPins']);
  return dataStore.get<ChatPin[]>(COLLECTIONS.chatPins.storageKey, []).find(pin => pin.id === channel);
}

export function PinnedAnnouncement({ pin, onOpen, onRemove }: { pin: ChatPin; onOpen: (path: string) => void; onRemove?: () => void }) {
  return <div className="flex items-center gap-1 border-b border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-700">
    <button type="button" className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1 text-start hover:bg-blue-50"
      aria-label={pin.excerpt} onClick={() => onOpen(messageEntryPath(pin.id, pin.messageId))}>
      <Pin className="size-4 shrink-0 text-blue-700" aria-hidden="true" />
      <span className="min-w-0">
        <span className="block font-semibold text-slate-900">{isPrivateChannel(pin.id) ? 'رسالة مثبّتة' : 'بلاغ مثبّت'}</span>
        <span className="block truncate text-blue-800">{pin.excerpt}</span>
      </span>
    </button>
    {onRemove && <button type="button" className="min-h-11 shrink-0 rounded-lg px-2 hover:bg-white hover:underline" onClick={onRemove}>إلغاء التثبيت</button>}
  </div>;
}

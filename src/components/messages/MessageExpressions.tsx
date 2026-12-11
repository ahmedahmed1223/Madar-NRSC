import { useEffect, useRef, useState } from 'react';
import {
  CheckCheck, CircleCheck, Clock3, Eye, Hand, Heart, Laugh, SmilePlus, Sparkles, ThumbsUp, X, type LucideIcon,
} from 'lucide-react';
import { CHAT_REACTIONS, CHAT_STICKERS, type ChatMessage, type ChatReaction, type ChatSticker } from '../../shared/chat';
import { apiFetch } from '../../services/http';
import { dataStore } from '../../services/dataStore';
import { notify } from '../../services/notify';

const reactionIcons: Record<ChatReaction, LucideIcon> = {
  like: ThumbsUp, heart: Heart, thanks: Hand, applaud: Sparkles, laugh: Laugh,
};
const stickerIcons: Record<ChatSticker, LucideIcon> = {
  received: CheckCheck, great: Sparkles, thanks: Heart, following: Eye, done: CircleCheck, onIt: Clock3,
};
const reactionKeys = Object.keys(CHAT_REACTIONS) as ChatReaction[];
const stickerKeys = Object.keys(CHAT_STICKERS) as ChatSticker[];

export function StickerArt({ id }: { id: ChatSticker }) {
  const Icon = stickerIcons[id];
  return <span className="inline-flex min-w-24 max-w-full flex-col items-center gap-2 rounded-lg bg-blue-50 px-4 py-3 text-center text-sm font-bold text-blue-900">
    <Icon size={34} strokeWidth={1.6} aria-hidden="true" />
    <span>{CHAT_STICKERS[id]}</span>
  </span>;
}

export function StickerPicker({ onSend, onClose }: { onSend: (id: ChatSticker) => void; onClose: () => void }) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  return <div role="group" aria-label="إرسال ملصق" className="rounded-lg border border-slate-200 bg-slate-50 p-1.5"
    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}>
    <div className="flex items-center justify-between px-2">
      <span className="text-xs font-semibold text-slate-800">الملصقات</span>
      <button type="button" className="grid size-11 place-items-center rounded-lg hover:bg-slate-100" onClick={onClose} aria-label="إغلاق الملصقات">
        <X size={16} aria-hidden="true" />
      </button>
    </div>
    <div className="grid grid-cols-3 gap-1 sm:grid-cols-6">
      {stickerKeys.map(id => {
        const Icon = stickerIcons[id];
        return <button key={id} ref={id === stickerKeys[0] ? first : undefined} type="button" className="inline-flex min-h-14 flex-col items-center justify-center gap-1 rounded-lg px-1 text-xs font-semibold text-blue-800 hover:bg-blue-50"
          onClick={() => onSend(id)} aria-label={'إرسال ملصق ' + CHAT_STICKERS[id]}>
          <Icon size={21} aria-hidden="true" />{CHAT_STICKERS[id]}
        </button>;
      })}
    </div>
  </div>;
}

type Reactions = NonNullable<ChatMessage['reactions']>;

export function MessageReactions({ message, channel, userId, own }: { message: ChatMessage; channel: string; userId: string; own: boolean }) {
  const [local, setLocal] = useState<Reactions>();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => setLocal(undefined), [message.reactions]);
  const reactions = local ?? message.reactions ?? {};
  const mine = reactions[userId];
  const counts: Partial<Record<ChatReaction, number>> = {};
  for (const reaction of Object.values(reactions)) counts[reaction] = (counts[reaction] ?? 0) + 1;
  const options = open ? reactionKeys : reactionKeys.filter(reaction => counts[reaction]);
  const change = async (reaction: ChatReaction) => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await apiFetch<{ data: Reactions }>('/api/v1/chat/entry/' + encodeURIComponent(message.id) + '/reaction', {
        method: 'PUT', json: { channel, reaction: mine === reaction ? null : reaction },
      });
      setLocal(result.data);
      // Remote peers receive the canonical message revision through sync.
      void dataStore.pull().catch(() => {});
      setOpen(false);
    } catch (error) {
      notify({ type: 'error', message: error instanceof Error ? error.message : 'تعذّر حفظ التفاعل. أعد المحاولة.' });
    } finally {
      setBusy(false);
    }
  };
  const ordinary = own ? 'border-blue-400 text-white hover:bg-blue-700' : 'border-slate-200 text-blue-800 hover:bg-blue-50';
  const chosen = own ? 'border-white bg-white text-blue-900' : 'border-blue-600 bg-blue-50 text-blue-900';
  return <div role="group" aria-label="التفاعلات" className="flex flex-wrap items-center gap-1">
    {options.map(reaction => {
      const Icon = reactionIcons[reaction];
      return <button key={reaction} type="button" aria-label={CHAT_REACTIONS[reaction] + (counts[reaction] ? '، ' + counts[reaction] : '')}
        title={mine === reaction ? 'إزالة تفاعل ' + CHAT_REACTIONS[reaction] : CHAT_REACTIONS[reaction]}
        aria-pressed={mine === reaction} disabled={busy}
        onClick={() => void change(reaction)}
        className={`inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg border px-1.5 text-xs font-semibold pointer-fine:min-h-8 pointer-fine:min-w-8 ${mine === reaction ? chosen : ordinary}`}>
        <Icon size={15} aria-hidden="true" />
        {counts[reaction] ? <bdi className="tabular-nums">{counts[reaction]}</bdi> : null}
      </button>;
    })}
    <button type="button" title="إضافة تفاعل" aria-label="إضافة تفاعل" aria-expanded={open} disabled={busy}
      className={`grid size-11 shrink-0 place-items-center rounded-lg border pointer-fine:size-8 ${open ? chosen : ordinary}`}
      onClick={() => setOpen(value => !value)}><SmilePlus size={16} aria-hidden="true" /></button>
  </div>;
}

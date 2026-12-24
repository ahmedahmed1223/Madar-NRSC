import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { BookmarkMinus, File, History, Images, Link2, MessageSquare, RotateCw, Search } from 'lucide-react';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { apiFetch } from '../../services/http';
import { chatFileUrl, chatRefLink, chatStickerLabel, type ChatMessage } from '../../shared/chat';
import { chatMessageLinks, chatSearchMatches, isChatMedia, type ChatSearchCursor, type ChatSearchKind, type ChatSearchPage } from '../../shared/chatSearch';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { Modal } from '../common/Modal';

const filters = [
  { key: 'all', name: 'الرسائل', icon: Search },
  { key: 'media', name: 'الوسائط', icon: Images },
  { key: 'files', name: 'الملفات', icon: File },
  { key: 'links', name: 'الروابط', icon: Link2 },
] as const;

interface ChatSearchPanelProps {
  across?: { hidden: boolean; label: (channel: string) => string };
  channel: string;
  name: string;
  localMessages: ChatMessage[];
  onClose: () => void;
  onOpenLink: (path: string) => void;
  onShowMessage: (message: ChatMessage) => void;
  savedIds?: ReadonlySet<string>;
  onRemoveSaved?: (id: string) => void;
  saving?: boolean;
}

export function ChatSearchPanel({ channel, name, localMessages, onClose, onOpenLink, onShowMessage, savedIds, onRemoveSaved, saving, across }: ChatSearchPanelProps) {
  const { isOnline } = useOnlineStatus();
  const [text, setText] = useState('');
  const [kind, setKind] = useState<ChatSearchKind>('all');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState<ChatSearchPage>({ messages: [] });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const inFlight = useRef<AbortController>(null);
  const input = useRef<HTMLInputElement>(null);
  const anchor = useRef('');
  const selected = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (across?.hidden !== false || !anchor.current) return;
    const frame = requestAnimationFrame(() => {
      selected.current?.focus();
      selected.current?.scrollIntoView({ block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, [across?.hidden]);
  const saved = !!savedIds;
  const enabled = saved || kind !== 'all' || !!query;
  const localIds = useMemo(() => new Set(localMessages.map(message => message.id)), [localMessages]);

  async function load(cursor?: ChatSearchCursor) {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setBusy(true);
    setError('');
    const params = new URLSearchParams({ channel, q: query, kind });
    if (across) params.set('scope', 'all');
    if (cursor) {
      params.set('before', cursor.timestamp);
      params.set('beforeId', cursor.id);
    }
    try {
      const result = await apiFetch<ChatSearchPage>('/api/v1/chat/' + (saved ? 'saved?' : 'search?') + params, { signal: controller.signal, cache: 'no-store' });
      if (!controller.signal.aborted) setPage(previous => cursor
        ? { ...result, messages: [...previous.messages, ...result.messages.filter(message => !previous.messages.some(item => item.id === message.id))] }
        : result);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'تعذّر البحث في المحادثة.');
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null;
        setBusy(false);
      }
    }
  }

  useEffect(() => {
    setPage({ messages: [] });
    setError('');
    if (enabled && isOnline) void load();
    else setBusy(false);
    return () => {
      inFlight.current?.abort();
      inFlight.current = null;
    };
    // Each change resets the query and cancels in-flight responses.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel, kind, query, attempt, enabled, isOnline, saved]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next = text.trim();
    if (query === next) setAttempt(value => value + 1);
    else setQuery(next);
  };

  const results = isOnline ? page.messages : enabled
    ? localMessages.filter(message => chatSearchMatches(message, query, kind)).reverse().slice(0, 50) : [];
  const messages = savedIds ? results.filter(message => savedIds.has(message.id)) : results;
  const date = new Intl.DateTimeFormat(appLocale(), { ...zoneOptions(), dateStyle: 'short', timeStyle: 'short' });

  if (across?.hidden) return null;
  return createPortal(<Modal isOpen onClose={onClose} title={across ? 'بحث في كل المحادثات' : saved ? "الرسائل المحفوظة" : "البحث والمحتوى المشترك"} subtitle={name || undefined} maxWidth="lg" initialFocusRef={input}>
    <div dir="rtl" className="midone-chat-search space-y-3">
      <div role="group" aria-label="نوع محتوى المحادثة" className="midone-communication-tabs grid grid-cols-2 gap-2 sm:grid-cols-4">
        {filters.map(({ key, name, icon: Icon }) => <button key={key} type="button" aria-pressed={kind === key}
          onClick={() => { setKind(key); setQuery(text.trim()); }}
          className={'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border px-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-blue-600 ' + (kind === key ? 'border-blue-200 bg-blue-50 text-blue-900' : 'border-slate-200 text-slate-700 hover:bg-slate-50')}>
          <Icon size={16} aria-hidden="true" />{name}
        </button>)}
      </div>
      <form role="search" onSubmit={submit} className="flex min-w-0 gap-2">
        <input ref={input} type="search" value={text} maxLength={200} onChange={event => setText(event.target.value)}
          aria-label="بحث في نص الرسائل والمرفقات" placeholder="كلمة أو اسم أو ملف"
          className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900" />
        <button type="submit" className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-blue-700 px-3 text-sm font-bold text-white hover:bg-blue-800">
          <Search size={16} aria-hidden="true" /> بحث
        </button>
      </form>
      {!isOnline && <p role="status" className="text-sm text-slate-600">تظهر النتائج المتاحة على الجهاز حتى يعود الاتصال.</p>}
      {busy && <p role="status" className="text-sm text-slate-600">جارٍ البحث…</p>}
      {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-rose-50 p-3 text-sm text-rose-900">
        <span>{error}</span>
        <button type="button" className="inline-flex min-h-11 items-center gap-1.5 underline" onClick={() => void load(page.messages.length ? page.next : undefined)}>
          <RotateCw size={15} aria-hidden="true" /> إعادة المحاولة
        </button>
      </div>}
      {enabled && !busy && !error && !messages.length && <p role="status" className="py-3 text-sm text-slate-600">
        {page.next ? 'لم تظهر نتائج في هذا الجزء من السجل.' : saved && !query && kind === 'all' ? 'لا رسائل محفوظة متاحة.' : 'لا نتائج مطابقة.'}
      </p>}
      {!enabled && <p className="py-3 text-sm text-slate-600">{across ? 'ابحث في المحادثات المتاحة لك أو اختر نوع المحتوى.' : 'ابحث في سجل هذه المحادثة أو اختر نوع المحتوى المشترك.'}</p>}
      {messages.length > 0 && <ul aria-label="نتائج المحادثة" className="divide-y divide-slate-200 rounded-lg border border-slate-200">
        {messages.map(message => {
          const files = (message.attachments ?? []).filter(file => kind === 'media' ? isChatMedia(file) : kind === 'files' ? !isChatMedia(file) : kind !== 'links');
          const stamp = new Date(message.timestamp || '');
          return <li key={message.id} className="space-y-2 p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-1 text-xs text-slate-600">
              <span className="font-bold text-slate-800">{across && across.label(message.channel) + ' · '}{message.userName || 'زميل'}</span>
              {Number.isFinite(stamp.getTime()) && <time dateTime={message.timestamp}>{date.format(stamp)}</time>}
            </div>
            {(message.text || message.stickerId) && <p dir="auto" className="line-clamp-4 break-words whitespace-pre-wrap text-sm text-slate-900">{message.text || chatStickerLabel(message.stickerId)}</p>}
            <div className="flex flex-wrap gap-2">
              {files.map(file => <a key={file.id} href={chatFileUrl(file)} target="_blank" rel="noreferrer"
                className="inline-flex min-h-11 min-w-0 items-center gap-2 rounded-md border border-slate-200 px-2 text-sm text-blue-800 hover:bg-blue-50">
                <File size={15} aria-hidden="true" /><span dir="auto" className="max-w-[18ch] truncate sm:max-w-[30ch]">{file.name}</span>
              </a>)}
              {(kind === 'links' || kind === 'all') && message.ref && <button type="button" onClick={() => {
                if (!message.ref) return;
                onClose();
                onOpenLink(chatRefLink(message.ref));
              }} className="min-h-11 rounded-md border border-slate-200 px-2 text-sm text-blue-800">{message.ref.title}</button>}
              {kind === 'links' && chatMessageLinks(message.text).map(link => <a key={link} href={link} target="_blank" rel="noreferrer"
                className="inline-flex min-h-11 min-w-0 max-w-full items-center rounded-md border border-slate-200 px-2 text-sm text-blue-800 hover:bg-blue-50" title={link} dir="ltr">
                  <span className="min-w-0 truncate">{link}</span>
                </a>)}
              {(isOnline || saved || localIds.has(message.id)) && <button type="button" className="inline-flex min-h-11 items-center gap-1.5 px-1 text-xs font-semibold text-blue-800 hover:underline"
                ref={anchor.current === message.id ? selected : undefined}
                onClick={() => { anchor.current = message.id; onShowMessage(message); }}>
                <MessageSquare size={15} aria-hidden="true" />{saved ? 'فتح المحادثة' : 'عرض في المحادثة'}
              </button>}
              {onRemoveSaved && <button type="button" disabled={saving} onClick={() => onRemoveSaved(message.id)}
                className="inline-flex min-h-11 items-center gap-1 px-1 text-xs font-semibold text-slate-700 hover:underline disabled:opacity-50">
                <BookmarkMinus size={14} aria-hidden="true" /> إزالة من المحفوظة
              </button>}
            </div>
          </li>;
        })}
      </ul>}
      {isOnline && page.next && <button type="button" disabled={busy} onClick={() => void load(page.next)}
        className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-bold text-blue-800 hover:bg-blue-50 disabled:opacity-50">
          <History size={16} aria-hidden="true" /> متابعة البحث في رسائل أقدم
        </button>}
    </div>
  </Modal>, document.body);
}

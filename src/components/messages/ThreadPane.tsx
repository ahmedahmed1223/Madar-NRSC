import { createPortal } from 'react-dom';
import { Modal } from '../common/Modal';
import { VoiceNoteRecorder } from '../shared/VoiceNoteRecorder';
import { ChatSearchPanel } from './ChatSearchPanel';
import { MessageReactions, StickerArt, StickerPicker } from './MessageExpressions';
import { EmojiPicker } from './EmojiPicker';
import { useChatEntry } from '../../hooks/useChatEntry';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowRight, BellRing, Bookmark, Check, CheckSquare, Clock3, Download, Ellipsis, FileText, Link2, Mic, Paperclip, Pin, Reply, Search, Send, Settings2, SmilePlus, Sticker, X } from 'lucide-react';
import type { User } from '../../types';
import type { ChatPresence } from '../../shared/chatPresence';
import { chatTextParts } from '../../shared/chatSearch';
import { canPinAnnouncement } from '../../shared/chat';
import { departmentsOf } from '../../shared/departments';
import { changeAnnouncementPin, PinnedAnnouncement, usePinnedAnnouncement } from './PinnedAnnouncement';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { uploadFile } from '../../services/mediaUpload';
import { FormPage } from '../common/FormPage';
import { stationDay, timeOnly } from '../cards/cardUi';
import { appLocale, formatDay, zoneOptions } from '../../shared/dateFormat';
import { matchesQuery } from '../../shared/search';
import { clearSentMessageDraft, messagePosition, queueMessageTask, rememberMessagePosition, scrollToMessage } from '../../services/messageWorkspace';
import { dataStore } from '../../services/dataStore';
import { confirmDialog } from '../../services/dialogs';
import { MessageActionsDialog } from './MessageActionsDialog';
import {
  CHAT_REF_KINDS, CHAT_UPLOAD_TYPES, MAX_ATTACHMENTS, MAX_MESSAGE_CHARS,
  chatFileUrl, chatRefLink, chatStickerLabel, isChatSticker, isPrivateChannel, messageChangeMinutes, messageEntryPath, publicMessageOrigin, type ChatAttachment, type ChatMessage, type ChatSticker,
  type ChatRef, type Conversation,
} from '../../shared/chat';

const INPUT = 'w-full px-3 py-2 border border-slate-300 rounded-xl bg-white text-sm text-slate-900';
const ICON_BTN = 'min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50';
const actionClass = (mine: boolean) => 'inline-flex size-11 items-center justify-center rounded-md pointer-fine:size-8 focus-visible:outline-2 disabled:opacity-50 ' +
  (mine ? 'text-white hover:bg-blue-700' : 'text-blue-800 hover:bg-blue-50');
const attachmentActionClass = 'flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-start text-xs font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 disabled:opacity-50';
const refFilterClass = (active: boolean) => 'min-h-11 rounded-lg border px-3 text-xs font-semibold ' +
  (active ? 'border-blue-300 bg-blue-50 text-blue-900' : 'border-slate-200 text-slate-700 hover:bg-slate-50');
const sizeLabel = (bytes: number) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} م.ب` : `${Math.max(1, Math.round(bytes / 1024))} ك.ب`);

/**
 * Keep the composer above the app navigation and the software keyboard. The outer scroll
 * container defines the visible work area while the keyboard can shrink the visual viewport.
 */
function useThreadViewport(ref: React.RefObject<HTMLElement | null>, onKeyboard: () => void) {
  const [layout, setLayout] = useState<{ height: number | undefined; keyboard: boolean }>({ height: undefined, keyboard: false });
  const keyboardRef = useRef(onKeyboard);
  keyboardRef.current = onKeyboard;
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const workspace = element.closest('.app-scroll');
    const topbar = workspace?.querySelector('header');
    const vv = window.visualViewport;
    let frame = 0;
    let wasKeyboard = false;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const scaled = vv && vv.scale > 1.01;
        const keyboard = Boolean(vv && !scaled && window.innerHeight - vv.height > 120);
        const top = Math.max(element.getBoundingClientRect().top, keyboard ? vv!.offsetTop : 0);
        const bottom = keyboard ? vv!.offsetTop + vv!.height : workspace?.getBoundingClientRect().bottom ?? window.innerHeight;
        const height = scaled ? undefined : Math.max(210, Math.round(bottom - top - (keyboard ? 0 : 10)));
        setLayout(previous => previous.height === height && previous.keyboard === keyboard ? previous : { height, keyboard });
        if (keyboard && !wasKeyboard) keyboardRef.current();
        wasKeyboard = keyboard;
      });
    };
    const observer = new ResizeObserver(update);
    if (workspace) observer.observe(workspace);
    if (topbar) observer.observe(topbar);
    update();
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [ref]);
  return layout;
}

export interface MessageThread {
  channel: string;
  name: string;
  hint: string;
  kind: 'dm' | 'group' | 'channel';
  avatar?: { src?: string; name: string };
  peerId?: string;
  last?: ChatMessage;
}

interface ThreadPaneProps {
  thread: MessageThread;
  group?: Conversation;
  currentUser: User;
  userById: Map<string, User>;
  messages: ChatMessage[];
  focusMessageId?: string;
  seen?: string;
  draft?: { text: string; urgent: boolean };
  onDraft: (draft: { text: string; urgent: boolean }) => void;
  onBack: () => void;
  onOpenLink: (path: string) => void;
  onGroupSettings?: () => void;
  inboxActions?: React.ReactNode;
  savedMessages?: ReadonlySet<string>;
  onToggleSaved?: (messageId: string) => void;
  savingInbox?: boolean;
  presence?: ChatPresence;
}

interface Pending {
  key: string;
  name: string;
  file: File;
  percent: number;
  attachment?: ChatAttachment;
  error?: string;
  abort?: () => void;
}

export const ThreadPane: React.FC<ThreadPaneProps> = ({ thread, group, currentUser, userById, messages, seen, draft, onDraft, onBack, onOpenLink, onGroupSettings, focusMessageId, inboxActions, savedMessages, onToggleSaved, savingInbox, presence }) => {
  const pin = usePinnedAnnouncement(thread.channel);
  const canPin = thread.kind === 'dm' || (thread.kind === 'group'
    ? group?.ownerId === currentUser.id || group?.adminIds?.includes(currentUser.id)
    : canPinAnnouncement(thread.channel, currentUser.id, departmentsOf(apiService.getSettings()),
      RbacService.hasPermission(currentUser, 'tasks.intercom_broadcast') || RbacService.hasPermission(currentUser, 'system.settings')));
  const [pinBusy, setPinBusy] = useState(false);
  const [pinError, setPinError] = useState('');
  const updatePin = async (messageId: string, remove: boolean) => {
    if (!remove && pin && pin.messageId !== messageId && !await confirmDialog({
      title: 'استبدال الرسالة المثبّتة',
      message: 'ستظهر الرسالة الجديدة أعلى المحادثة بدل الرسالة الحالية.',
      confirmLabel: 'استبدال التثبيت',
    })) return;
    setPinBusy(true);
    setPinError('');
    try { await changeAnnouncementPin(thread.channel, messageId, remove); }
    catch (error) { setPinError(error instanceof Error ? error.message : 'تعذّر تحديث الرسالة المثبّتة'); }
    finally { setPinBusy(false); }
  };
  const me = currentUser.id;
  const { text, urgent } = draft ?? { text: '', urgent: false };
  const updateDraft = (value: string) => onDraft({ text: value, urgent });
  const setUrgent = (value: boolean) => onDraft({ text, urgent: value });
  const [pending, setPending] = useState<Pending[]>([]);
  const [ref, setRef] = useState<ChatRef | null>(null);
  const [refOpen, setRefOpen] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [stickersOpen, setStickersOpen] = useState(false);
  const [replyTo, setReplyTo] = useState<{ id: string; userName: string; excerpt: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sendStatus, setSendStatus] = useState('');
  const [sending, setSending] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [older, setOlder] = useState<ChatMessage[]>([]);
  const [actionMessage, setActionMessage] = useState<ChatMessage>();
  const [olderState, setOlderState] = useState<'idle' | 'loading' | 'done'>('idle');
  const [firstUnreadId] = useState(() => messages.find(message => message.channel === thread.channel
    && !message.removedAt && message.userId !== me && !!message.timestamp && message.timestamp > (seen || ''))?.id);
  const savedPosition = useRef(focusMessageId || messagePosition(me, thread.channel) || firstUnreadId);
  const [atLatest, setAtLatest] = useState(!savedPosition.current);
  const runningUploads = useRef(new Map<string, () => void>());
  const listRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const attachmentMenu = useRef<HTMLDetailsElement>(null);
  const openEmoji = useRef<() => void>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      const menu = attachmentMenu.current;
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    }
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, []);
  // With the keyboard open the conversation fits above it, and the newest message stays in view.
  const viewport = useThreadViewport(sectionRef, () =>
    requestAnimationFrame(() => {
      const list = listRef.current;
      if (list && atLatest) list.scrollTop = list.scrollHeight;
    })
  );

  const recent = useMemo(() => messages.filter((m) => m.channel === thread.channel), [messages, thread.channel]);
  const loaded = recent.some(message => message.id === focusMessageId) || older.some(message => message.id === focusMessageId);
  const entry = useChatEntry(thread.channel, focusMessageId, loaded);
  const shown = useMemo(() => {
    const rows = new Map([...entry.messages, ...older, ...recent].map(message => [message.id, message]));
    return [...rows.values()].sort((a, b) => (a.timestamp ?? '').localeCompare(b.timestamp ?? '') || a.id.localeCompare(b.id));
  }, [older, recent, entry.messages]);
  const newest = recent[recent.length - 1]?.timestamp;
  const waiting = atLatest ? 0 : recent.filter(message =>
    !message.removedAt && message.userId !== me && !!message.timestamp && message.timestamp > (seen || '')).length;
  const focusAvailable = shown.some(message => message.id === focusMessageId);
  const canCreateTask = RbacService.hasPermission(currentUser, 'tasks.create_assign') && RbacService.canOpenScreen(currentUser, 'tasks');

  useEffect(() => {
    if (!focusMessageId) return;
    savedPosition.current = focusMessageId;
    setAtLatest(false);
    if (listRef.current && scrollToMessage(listRef.current, focusMessageId)) savedPosition.current = undefined;
  }, [focusMessageId]);

  useEffect(() => {
    const list = listRef.current;
    if (!list || !savedPosition.current) return;
    if (scrollToMessage(list, savedPosition.current)) {
      const opened = shown.find(message => message.id === focusMessageId);
      if (opened?.timestamp) apiService.markChannelRead(thread.channel, opened.timestamp);
      const anchor = savedPosition.current === firstUnreadId ? list.querySelector('[data-chat-unread-start]') : null;
      if (anchor) list.scrollTop += anchor.getBoundingClientRect().top - list.getBoundingClientRect().top;
      savedPosition.current = undefined;
      setAtLatest(list.scrollHeight - list.scrollTop - list.clientHeight < 48);
    } else if (recent.length && !focusMessageId) {
      savedPosition.current = undefined;
      setAtLatest(true);
    }
  }, [recent, shown, focusMessageId, firstUnreadId, thread.channel]);

  // Keep the reader's place when a new message arrives while they are reading older messages.
  useEffect(() => {
    if (!atLatest) return;
    if (newest && newest > (seen || '')) apiService.markChannelRead(thread.channel, newest);
    else if (!newest && seen === undefined && !isPrivateChannel(thread.channel)) apiService.markChannelRead(thread.channel, new Date(0).toISOString());
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [atLatest, newest, seen, thread.channel]);

  useEffect(() => {
    const uploads = runningUploads.current;
    return () => { for (const abort of uploads.values()) abort(); uploads.clear(); };
  }, []);

  const uploadAttachment = (key: string, file: File) => {
    const upload = uploadFile<ChatAttachment>('/api/v1/chat/upload', file, (percent) => setPending((list) => list.map((p) => (p.key === key ? { ...p, percent } : p))));
    runningUploads.current.set(key, upload.abort);
    upload.promise
      .then((attachment) => setPending((list) => list.map((p) => (p.key === key ? { ...p, percent: 100, attachment } : p))))
      .catch((err) => setPending((list) => list.map((p) => (p.key === key ? { ...p, error: err?.message || 'فشل الرفع' } : p))))
      .finally(() => runningUploads.current.delete(key));
    return upload.abort;
  };

  const loadOlder = async () => {
    const first = shown[0];
    if (!first?.timestamp) return;
    setOlderState('loading');
    try {
      const rows = await apiService.loadOlderMessages(thread.channel, first.timestamp, first.id);
      const list = listRef.current;
      const height = list?.scrollHeight || 0;
      setOlder((current) => [...rows, ...current]);
      setOlderState(rows.length ? 'idle' : 'done');
      // Stay on the message the reader was looking at.
      requestAnimationFrame(() => list && (list.scrollTop = list.scrollHeight - height));
    } catch (err: any) {
      setError(err?.message || 'تعذر تحميل الرسائل الأقدم');
      setOlderState('idle');
    }
  };

  const addFiles = (files: FileList | File[] | null) => {
    setError(null);
    let slots = MAX_ATTACHMENTS - pending.length;
    for (const file of Array.from(files || [])) {
      if (slots === 0) {
        setError(`الحد الأقصى ${MAX_ATTACHMENTS} مرفقات في الرسالة`);
        break;
      }
      if (!Object.prototype.hasOwnProperty.call(CHAT_UPLOAD_TYPES, file.type)) {
        setError(`نوع الملف «${file.name}» غير مدعوم. المدعوم: صور، فيديو، صوت، PDF ومستندات Office.`);
        continue;
      }
      const key = `${file.name}:${file.size}:${Date.now()}:${Math.random()}`;
      const abort = uploadAttachment(key, file);
      setPending((list) => [...list, { key, file, name: file.name, percent: 0, abort }]);
      slots--;
    }
    if (fileRef.current) fileRef.current.value = '';
  };

  const ready = pending.filter((p) => p.attachment).map((p) => p.attachment!);
  const canSend = ready.length === pending.length && (!!text.trim() || ready.length > 0 || !!ref);

  const send = async (stickerId?: ChatSticker) => {
    if ((!canSend && !stickerId) || sending) return;
    setSending(true);
    setError(null);
    setSendStatus('');
    try {
      const baseText = text.trim() || (ref && !ready.length ? ref.title : '');
      const outgoing = replyTo
        ? `> ${replyTo.userName}: ${replyTo.excerpt}\n${baseText}`
        : baseText;
      if (!stickerId && outgoing.length > MAX_MESSAGE_CHARS) throw new Error('اختصر الرد أو ألغِ الاقتباس قبل الإرسال.');
      const id = apiService.sendMessage(thread.channel, stickerId ? '' : outgoing, urgent, {
        ...(stickerId ? { stickerId } : { attachments: ready, ref: ref || undefined }),
        replyToMessageId: replyTo?.id,
      });
      const result = await dataStore.awaitWrite('messages', id);
      if (!result.ok && !result.pending) throw new Error(result.message || 'لم يؤكد الخادم إرسال الرسالة.');
      if (!stickerId) {
        clearSentMessageDraft(me, thread.channel, { text, urgent });
        setPending([]);
        setRef(null);
      }
      setReplyTo(null);
      setSendStatus(result.ok ? 'أُرسلت الرسالة' : 'الرسالة محفوظة بانتظار المزامنة');
    } catch (err: any) {
      setError(err?.message || 'تعذر إرسال الرسالة');
    } finally {
      setSending(false);
    }
  };

  const activeActionMessage = actionMessage && shown.find(message => message.id === actionMessage.id && !message.removedAt);
  const lastSeen = presence?.lastSeenAt ? new Date(presence.lastSeenAt) : undefined;
  const lastSeenLabel = lastSeen && Number.isFinite(lastSeen.getTime())
    ? new Intl.DateTimeFormat(appLocale(), { ...zoneOptions(), dateStyle: 'short', timeStyle: 'short' }).format(lastSeen)
    : undefined;

  const memberNames = group?.memberIds.map(id => userById.get(id)?.fullName).filter(Boolean).join('، ');
  const threadType = { dm: 'محادثة مباشرة', group: 'مجموعة', channel: 'قناة' }[thread.kind];
  let lastDay = '';
  return (
    <section
      ref={sectionRef}
      onKeyDown={event => {
        if (!showSearch && !event.defaultPrevented && !event.nativeEvent.isComposing &&
          (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
          event.preventDefault();
          setShowSearch(true);
        }
      }}
      aria-label={`محادثة ${thread.name}`}
      className="midone-chat-thread flex flex-col min-w-0 min-h-0 h-[var(--chat-pane-height,calc(100dvh-10rem))] @3xl:h-auto"
      style={viewport.height !== undefined ? { '--chat-pane-height': viewport.height + 'px' } as React.CSSProperties : undefined}
    >
      <header className="midone-chat-header shrink-0 flex items-center gap-1 px-2 py-1 border-b border-slate-200">
        <button type="button" onClick={onBack} aria-label="العودة إلى المحادثات" className={`${ICON_BTN} @3xl:hidden`}>
          <ArrowRight className="w-4 h-4" />
        </button>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-bold text-slate-900" title={thread.name}>{thread.name}</h2>
          {thread.kind === 'dm' && presence ? <p className="flex min-w-0 items-center gap-1.5 text-xs">
            {presence.online
              ? <><span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-emerald-500" /><span className="text-slate-800">متصل الآن</span></>
              : <span className="truncate text-slate-600" title={lastSeenLabel ? 'آخر ظهور ' + lastSeenLabel : undefined}>
                غير متصل{lastSeenLabel && <> · آخر ظهور <time dateTime={presence.lastSeenAt}>{lastSeenLabel}</time></>}
              </span>}
          </p> : <p className="truncate text-xs text-slate-600" title={memberNames || thread.hint}>
            {group ? <>{threadType} · <bdi>{group.memberIds.length}</bdi> أعضاء</>
              : thread.channel === 'general' ? 'قناة لكل المحطات' : [threadType, thread.hint].filter(Boolean).join(' · ')}
          </p>}
        </div>
        <button type="button" className={ICON_BTN} aria-label="البحث في المحادثة" title="البحث والمحتوى المشترك" aria-keyshortcuts="Control+F Meta+F" aria-expanded={showSearch} onClick={() => setShowSearch(true)}><Search className="size-4" aria-hidden="true" /></button>
        {inboxActions}
        {onGroupSettings && (
          <button type="button" onClick={onGroupSettings} aria-label="إعدادات المجموعة وأعضاؤها" title="إعدادات المجموعة وأعضاؤها" className={ICON_BTN}>
            <Settings2 className="w-4 h-4" />
          </button>
        )}
      </header>
      {pin && <PinnedAnnouncement pin={pin} onOpen={onOpenLink} onRemove={canPin && !pinBusy ? () => void updatePin(pin.messageId, true) : undefined} />}
      {pinError && <p role="alert" className="px-3 py-2 text-xs text-rose-800">{pinError}</p>}
      {showSearch && <ChatSearchPanel channel={thread.channel} name={thread.name} localMessages={shown}
        onClose={() => setShowSearch(false)} onOpenLink={onOpenLink}
        onShowMessage={({ id }) => {
          setShowSearch(false);
          savedPosition.current = id;
          setAtLatest(false);
          if (listRef.current && scrollToMessage(listRef.current, id)) savedPosition.current = undefined;
          else onOpenLink(messageEntryPath(thread.channel, id));
        }} />}
      {focusMessageId && !focusAvailable && <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-1 text-xs text-slate-700">
        <p role="status">{entry.error || 'جارٍ فتح الرسالة من السجل…'}</p>
        {entry.error && <button type="button" className="min-h-11 shrink-0 px-2 font-semibold text-blue-800 hover:underline" onClick={entry.retry}>إعادة المحاولة</button>}
      </div>}

      <div ref={listRef} role="log" aria-live={atLatest ? 'polite' : 'off'} aria-label="الرسائل" tabIndex={0}
        onScroll={(e) => {
          const list = e.currentTarget;
          const latest = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
          setAtLatest(latest);
          rememberMessagePosition(me, thread.channel, list, latest);
        }}
        className="midone-chat-stream flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 py-3 sm:px-5 space-y-2 bg-slate-50">
        {shown.length > 0 && olderState !== 'done' && (
          <div className="text-center">
            <button type="button" disabled={olderState === 'loading'} onClick={loadOlder} className="min-h-9 px-3 rounded-lg text-xs font-bold text-blue-700 hover:bg-blue-50 disabled:opacity-50">
              {olderState === 'loading' ? 'جارٍ التحميل…' : 'تحميل رسائل أقدم'}
            </button>
          </div>
        )}
        {shown.length === 0 && !focusMessageId && <p className="text-center text-xs text-slate-500 py-10">لا رسائل بعد. اكتب أول رسالة.</p>}
        {shown.map((m) => {
          const mine = m.userId === me;
          const sendingLocal = dataStore.hasPendingWrite('messages', m.id);
          const day = m.timestamp ? stationDay(m.timestamp) : '';
          const newDay = day !== lastDay;
          lastDay = day;
          return (
            <React.Fragment key={m.id}>
              {newDay && day && (
                <p className="mx-auto w-fit rounded-full border border-slate-200 bg-white px-3 py-1 text-center text-xs font-semibold text-slate-600">{formatDay(day)}</p>
              )}
              {!m.removedAt && m.id === firstUnreadId && <p data-chat-unread-start className="flex items-center gap-3 py-1 text-center text-xs font-semibold text-blue-800 before:h-px before:flex-1 before:bg-blue-200 after:h-px after:flex-1 after:bg-blue-200">
                بداية الرسائل الجديدة
              </p>}
              <div className={`flex ${mine ? 'justify-start' : 'justify-end'}`}>
                <div data-chat-message={m.id} className={`min-w-0 max-w-[90%] sm:max-w-[min(78%,65ch)] rounded-xl px-3 py-2 border ${mine ? 'bg-blue-600 border-blue-600 text-white' : m.isUrgent ? 'bg-red-50 border-red-300 text-red-900' : 'bg-white border-slate-200 text-slate-900'} ${m.id === focusMessageId ? 'outline-2 outline-blue-600 outline-offset-2' : ''}`}>
                  {!mine && thread.kind !== 'dm' && <p className={'text-2xs font-bold ' + (m.isUrgent ? 'text-red-900' : 'text-slate-600')}>{m.userName}</p>}
                  {m.removedAt ? <p className="text-sm italic">حُذفت الرسالة</p> : <>
                  {m.isUrgent && <span className={`inline-block px-1.5 py-0.5 rounded text-3xs font-bold ${mine ? 'bg-white text-red-700' : 'bg-red-600 text-white'}`}>عاجل</span>}
                  {isChatSticker(m.stickerId) && <StickerArt id={m.stickerId} />}
                  {m.text && <p dir="auto" className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere] leading-6">
                    {chatTextParts(m.text).map((part, index) => part.href
                      ? <a key={index} href={part.href} dir="ltr" target="_blank" rel="noopener noreferrer"
                        className={'break-all underline underline-offset-2 ' + (mine ? 'text-white' : m.isUrgent ? 'text-red-900' : 'text-blue-800')}>
                        {part.text}
                      </a>
                      : <React.Fragment key={index}>{part.text}</React.Fragment>)}
                  </p>}
                  {m.ref && (
                    <button type="button" onClick={() => onOpenLink(chatRefLink(m.ref!))} className={`w-full text-right flex items-center gap-2 px-2.5 py-2 rounded-xl border text-xs font-bold ${mine ? 'bg-blue-700 border-blue-500 text-white' : 'bg-slate-50 border-slate-200 text-blue-700'}`}>
                      <Link2 className="w-3.5 h-3.5 shrink-0" />
                      <span className="min-w-0">
                        <span className={`block text-2xs font-normal ${mine ? 'text-white' : 'text-slate-600'}`}>{CHAT_REF_KINDS.find((k) => k.id === m.ref!.kind)?.name}</span>
                        <span className="block truncate">{m.ref.title}</span>
                      </span>
                    </button>
                  )}
                  {(m.attachments || []).map((a) =>
                    a.mimeType.startsWith('image/') ? (
                      <a key={a.id} href={chatFileUrl(a)} target="_blank" rel="noopener noreferrer" className="block">
                        <img src={chatFileUrl(a)} alt={a.name} loading="lazy" className="max-h-64 w-auto rounded-xl border border-black/10" />
                      </a>
                    ) : a.mimeType.startsWith('audio/') ? (
                      <div key={a.id} className="space-y-1">
                        <audio controls preload="none" src={chatFileUrl(a)} aria-label="مرفق صوتي" className="w-full max-w-full" />
                        <a href={chatFileUrl(a)} download={a.name} className="inline-flex min-h-11 items-center gap-1 text-xs font-semibold underline">
                          <Download size={14} aria-hidden="true" /> تنزيل الصوت
                        </a>
                      </div>
                    ) : (
                      <a key={a.id} href={chatFileUrl(a)} target="_blank" rel="noopener noreferrer" className={`flex items-center gap-2 px-2.5 py-2 rounded-xl border text-xs ${mine ? 'bg-blue-700 border-blue-500 text-white' : 'bg-slate-50 border-slate-200 text-slate-800'}`}>
                        <FileText className="w-4 h-4 shrink-0" />
                        <span className="min-w-0 flex-1">
                          <span className="block font-bold truncate">{a.name}</span>
                          <span className={mine ? 'text-white' : 'text-slate-600'}>{sizeLabel(a.size)}</span>
                        </span>
                        <Download className="w-4 h-4 shrink-0" />
                      </a>
                    )
                  )}
                  </>}
                  <div className="flex flex-wrap items-center gap-x-0.5">
                    <p className={`text-2xs tabular-nums ${mine ? 'text-white' : 'text-slate-500'}`}>{timeOnly(m.timestamp)}</p>
                    {!m.removedAt && m.editedAt && <span title={timeOnly(m.editedAt)} className={'ms-1 text-2xs ' + (mine ? 'text-white' : 'text-slate-600')}>معدّلة</span>}
                    {!m.removedAt && <>
                    {mine && <span className="inline-flex text-white" role="img"
                      title={sendingLocal ? 'بانتظار المزامنة' : 'وصلت إلى خادم مدار'}
                      aria-label={sendingLocal ? 'بانتظار المزامنة' : 'وصلت إلى خادم مدار'}>
                      {sendingLocal ? <Clock3 size={14} aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
                    </span>}
                    <button
                      type="button"
                      aria-label="رد" title="رد"
                      className={`inline-flex size-11 items-center justify-center rounded-md text-xs font-semibold pointer-fine:size-8 hover:underline ${mine ? 'text-white' : 'text-blue-700'}`}
                      onClick={() => {
                        const excerpt = Array.from((m.text || chatStickerLabel(m.stickerId) || m.ref?.title || m.attachments?.[0]?.name || '').replace(/\s+/g, ' ').trim()).slice(0, 100).join('');
                        setReplyTo({ id: m.id, userName: m.userName || 'زميل', excerpt: excerpt || 'رسالة' });
                        requestAnimationFrame(() => textareaRef.current?.focus());
                      }}
                    >
                      <Reply className="size-4" aria-hidden="true" />
                    </button>
                    {onToggleSaved && !sendingLocal && <button type="button"
                      aria-label={savedMessages?.has(m.id) ? 'إزالة الرسالة من المحفوظة' : 'حفظ الرسالة'}
                      title={savedMessages?.has(m.id) ? 'إزالة الرسالة من المحفوظة' : 'حفظ الرسالة'}
                      aria-pressed={!!savedMessages?.has(m.id)}
                      disabled={savingInbox}
                      onClick={() => onToggleSaved(m.id)}
                      className={actionClass(mine)}>
                      <Bookmark size={16} aria-hidden="true" className={savedMessages?.has(m.id) ? 'fill-current' : ''} />
                    </button>}
                    {!sendingLocal && <button type="button" aria-label="إجراءات الرسالة" title="إجراءات الرسالة" className={actionClass(mine)}
                      onClick={() => setActionMessage(m)}><Ellipsis size={17} aria-hidden="true" /></button>}
                    {canPin && pin?.messageId !== m.id && !sendingLocal && <button type="button" aria-label={thread.kind === 'channel' ? 'تثبيت البلاغ' : 'تثبيت الرسالة'} title={thread.kind === 'channel' ? 'تثبيت البلاغ' : 'تثبيت الرسالة'} disabled={pinBusy} className={actionClass(mine)}
                      onClick={() => void updatePin(m.id, false)}><Pin size={16} aria-hidden="true" /></button>}
                    {canCreateTask && publicMessageOrigin(thread.channel, m.id) && !sendingLocal && <button type="button" aria-label="إنشاء مهمة" title="إنشاء مهمة" className={actionClass(mine)} onClick={() => {
                      queueMessageTask(me, { channel: thread.channel, messageId: m.id, label: thread.name, suggestedTitle: m.text.replace(/\s+/g, ' ').trim().slice(0, 120) });
                      onOpenLink('/tasks');
                    }}><CheckSquare size={16} aria-hidden="true" /></button>}
                    {!sendingLocal && <MessageReactions message={m} channel={thread.channel} userId={me} own={mine} />}
                    </>}
                  </div>
                </div>
              </div>
            </React.Fragment>
          );
        })}
      </div>
      {activeActionMessage && <MessageActionsDialog key={activeActionMessage.id} message={activeActionMessage} user={currentUser}
        policy={messageChangeMinutes(apiService.getSettings().messageChangeMinutes)} onClose={() => setActionMessage(undefined)} onNavigate={onOpenLink}
        onChanged={updated => {
          setOlder(previous => previous.map(message => message.id === updated.id ? updated : message));
          entry.adoptMessage(updated);
          void dataStore.pull();
        }} />}
      {!atLatest && <button type="button" className="inline-flex min-h-11 items-center gap-1.5 self-center px-4 text-xs font-bold text-blue-700 hover:underline" onClick={() => {
        if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
        setAtLatest(true);
      }}><ArrowDown size={15} aria-hidden="true" />الانتقال إلى أحدث الرسائل
        {waiting > 0 && <span className="tabular-nums">({waiting > 99 ? '99+' : waiting})</span>}
      </button>}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
        className="midone-chat-composer shrink-0 border-t border-slate-200 p-1.5 space-y-1 bg-white"
      >
        {error && <p role="alert" className="text-xs font-bold text-rose-700">{error}</p>}
        {sendStatus && <p role="status" className={sendStatus === 'أُرسلت الرسالة' ? 'sr-only' : 'text-xs text-slate-600'}>{sendStatus}</p>}
        <fieldset disabled={sending} className="min-w-0 space-y-2">
        {replyTo && (
          <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl border border-blue-200 bg-blue-50/70 text-xs text-slate-700">
            <div className="min-w-0 flex items-center gap-1.5">
              <Reply className="w-3.5 h-3.5 text-blue-600 shrink-0" aria-hidden="true" />
              <span className="font-bold text-blue-800 shrink-0">الرد على {replyTo.userName}:</span>
              <span className="truncate">{replyTo.excerpt}</span>
            </div>
            <button type="button" onClick={() => setReplyTo(null)} aria-label="إلغاء الرد" className="grid min-h-11 min-w-11 place-items-center -my-1.5 -me-2 rounded-lg text-slate-500 hover:text-slate-800 shrink-0">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        {(pending.length > 0 || ref) && (
          // Many attachments scroll inside this strip instead of pushing the text box off screen.
          <ul aria-label="المرفقات" className="flex flex-wrap gap-2 max-h-20 overflow-y-auto overscroll-contain">
            {ref && (
              <li className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-blue-200 bg-blue-50 text-xs text-blue-800 max-w-full">
                <Link2 className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{ref.title}</span>
                <button type="button" onClick={() => setRef(null)} aria-label="إزالة الإشارة" className="grid min-h-11 min-w-11 place-items-center -my-1.5 -me-2.5 rounded-lg"><X className="w-3.5 h-3.5" /></button>
              </li>
            )}
            {pending.map((p) => (
              <li key={p.key} className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-xs max-w-full ${p.error ? 'border-rose-200 bg-rose-50 text-rose-700' : 'border-slate-200 bg-slate-50 text-slate-700'}`}>
                <Paperclip className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{p.name}</span>
                <span className="shrink-0 tabular-nums">{p.error || (p.attachment ? 'جاهز' : `${p.percent}%`)}</span>
                {p.error && <button type="button" aria-label={`إعادة رفع ${p.name}`} className="min-h-11 px-2 font-bold underline" onClick={() => {
                  const abort = uploadAttachment(p.key, p.file);
                  setPending((list) => list.map((entry) => entry.key === p.key ? { ...entry, error: undefined, percent: 0, abort } : entry));
                }}>إعادة الرفع</button>}
                <button
                  type="button"
                  onClick={() => {
                    if (!p.attachment && !p.error) p.abort?.();
                    setPending((list) => list.filter((x) => x.key !== p.key));
                  }}
                  aria-label={`إزالة ${p.name}`}
                  className="grid min-h-11 min-w-11 place-items-center -my-1.5 -me-2.5 rounded-lg"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {stickersOpen && <StickerPicker onClose={() => {
          setStickersOpen(false);
          attachmentMenu.current?.querySelector('summary')?.focus();
        }} onSend={id => {
          setStickersOpen(false);
          attachmentMenu.current?.querySelector('summary')?.focus();
          void send(id);
        }} />}
        <div className="midone-chat-entry @container/entry relative flex items-end gap-0.5 sm:gap-1 rounded-xl border border-slate-300 bg-white sm:p-1 focus-within:border-blue-500">
          <input ref={fileRef} type="file" multiple hidden accept={Object.keys(CHAT_UPLOAD_TYPES).join(',')} onChange={e => addFiles(e.target.files)} />
          <details ref={attachmentMenu} className="relative shrink-0" onKeyDown={event => {
            const menu = event.currentTarget;
            if (!menu.open) return;
            if (event.key === 'Escape') {
              event.stopPropagation();
              menu.open = false;
              menu.querySelector('summary')?.focus();
            }
            // WebKit moves focus outside the menu during pointer presses on its buttons.
            if (event.key === 'Tab') requestAnimationFrame(() => {
              if (!menu.contains(document.activeElement)) menu.open = false;
            });
          }}>
            <summary aria-label="مرفقات الرسالة" title="مرفقات الرسالة والملصقات"
              className="grid size-11 cursor-pointer list-none place-items-center rounded-lg text-slate-700 hover:bg-slate-50 focus-visible:outline-2">
              <Paperclip size={18} aria-hidden="true" />
            </summary>
            <div className="absolute bottom-full start-0 z-20 mb-1 w-44 rounded-lg border border-slate-200 bg-white p-1 shadow-lg"
              onClick={event => {
                if (!(event.target instanceof Element) || !event.target.closest('button')) return;
                const menu = event.currentTarget.closest('details');
                menu?.querySelector('summary')?.focus();
                if (menu) menu.open = false;
              }}>
              <button type="button" className={`${attachmentActionClass} @min-[320px]/entry:hidden`} onClick={() => openEmoji.current?.()}>
                <SmilePlus size={16} aria-hidden="true" /> إدراج رمز تعبيري
              </button>
              <button type="button" className={attachmentActionClass} onClick={() => setStickersOpen(value => !value)}>
                <Sticker size={16} aria-hidden="true" /> الملصقات
              </button>
              <button type="button" className={attachmentActionClass} onClick={() => fileRef.current?.click()}>
                <Paperclip size={16} aria-hidden="true" /> إرفاق ملف
              </button>
              <button type="button" className={attachmentActionClass} onClick={() => setRefOpen(true)} aria-label="إشارة إلى خبر أو مادة">
                <Link2 size={16} aria-hidden="true" /> ربط خبر أو مادة
              </button>
              <button type="button" className={attachmentActionClass} disabled={pending.length >= MAX_ATTACHMENTS || sending} onClick={() => setVoiceOpen(true)}>
                <Mic size={16} aria-hidden="true" /> ملاحظة صوتية
              </button>
            </div>
          </details>
          <EmojiPicker field={textareaRef} userId={me} onChange={updateDraft} compactOpener={openEmoji} />
          <label htmlFor="chat-text" className="sr-only">نص الرسالة</label>
          <textarea
            ref={textareaRef}
            id="chat-text"
            rows={1}
            value={text}
            maxLength={MAX_MESSAGE_CHARS}
            onChange={(e) => updateDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
            placeholder="اكتب رسالة…"
            className={`${INPUT} min-w-0 flex-1 resize-none [field-sizing:content] max-h-32 min-h-11`}
          />
          <label title="رسالة عاجلة (تصل حتى في ساعات الهدوء)" className="relative grid size-11 shrink-0 cursor-pointer place-items-center rounded-lg text-slate-600 hover:bg-slate-50 focus-within:outline-2 has-checked:bg-red-50 has-checked:text-red-800">
            <input type="checkbox" className="absolute size-11 cursor-pointer opacity-0" checked={urgent} onChange={e => setUrgent(e.target.checked)} />
            <span className="sr-only">رسالة عاجلة (تصل حتى في ساعات الهدوء)</span>
            <BellRing size={17} aria-hidden="true" />
          </label>
          <button type="submit" disabled={!canSend || sending} aria-label="إرسال" title="إرسال"
            className="grid size-11 shrink-0 place-items-center rounded-lg bg-blue-600 text-white disabled:opacity-50">
            <Send size={16} aria-hidden="true" />
          </button>
        </div>
        </fieldset>
      </form>

      {voiceOpen && createPortal(<Modal isOpen title="ملاحظة صوتية" onClose={() => setVoiceOpen(false)} maxWidth="md">
        <VoiceNoteRecorder attachmentTypes={Object.keys(CHAT_UPLOAD_TYPES).filter(type => type.startsWith('audio/'))}
          disabled={pending.length >= MAX_ATTACHMENTS || sending} onRecorded={file => {
          addFiles([file]);
          setVoiceOpen(false);
        }} />
      </Modal>, document.body)}
      <RefPicker isOpen={refOpen} onClose={() => setRefOpen(false)} onPick={(picked) => (setRef(picked), setRefOpen(false))}
        canSeeTasks={RbacService.canUseModule(currentUser, 'tasks') && RbacService.canOpenScreen(currentUser, 'tasks')}
        canSeeCards={RbacService.canUseModule(currentUser, 'assignments') && RbacService.hasPermission(currentUser, 'cards.view')}
        canSeeEpisodes={RbacService.canUseModule(currentUser, 'programmes')} />
    </section>
  );
};

const RefPicker: React.FC<{ isOpen: boolean; onClose: () => void; onPick: (ref: ChatRef) => void; canSeeTasks: boolean; canSeeCards: boolean; canSeeEpisodes: boolean }> = ({ isOpen, onClose, onPick, canSeeTasks, canSeeCards, canSeeEpisodes }) => {
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | ChatRef['kind']>('all');
  useEffect(() => { setQuery(''); setKindFilter('all'); }, [isOpen]);
  const results = useMemo(() => {
    if (!isOpen) return [];
    const rows: ChatRef[] = [
      ...apiService.getNews().filter((n) => !n.deletedAt).map((n) => ({ kind: 'news' as const, id: n.id, title: n.title || 'خبر بلا عنوان' })),
      ...(canSeeTasks ? apiService.getTasks().map((t) => ({ kind: 'task' as const, id: t.id, title: t.title })) : []),
      ...(canSeeCards ? apiService.getCards().map((c) => ({ kind: 'card' as const, id: c.id, title: c.title })) : []),
      ...apiService.getBulletins().map((b) => ({ kind: 'bulletin' as const, id: b.id, title: `${b.title} ${b.date || ''}`.trim() })),
      ...(canSeeEpisodes ? apiService.getEpisodes().filter((e) => !e.deletedAt).map((e) => ({ kind: 'episode' as const, id: e.id, title: `${e.programName ? `${e.programName} — ` : ''}${e.title}` })) : []),
    ];
    return rows.filter((r) => (kindFilter === 'all' || r.kind === kindFilter) && matchesQuery(query, r.title)).slice(0, 30);
  }, [isOpen, query, kindFilter, canSeeTasks, canSeeCards, canSeeEpisodes]);
  const availableKinds = CHAT_REF_KINDS.filter((k) =>
    (k.id !== 'task' || canSeeTasks) && (k.id !== 'card' || canSeeCards) && (k.id !== 'episode' || canSeeEpisodes)
  );
  return (
    <FormPage isOpen={isOpen} onClose={onClose} title="إشارة إلى مادة" subtitle="يظهر في الرسالة رابط يفتح المادة مباشرة لمن يملك صلاحية رؤيتها" maxWidth="md">
      <div className="space-y-3">
        <input type="search" data-autofocus aria-label="بحث في الأخبار والمهام والتكليفات والنشرات والحلقات" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="عنوان الخبر أو المهمة أو التكليف أو النشرة أو الحلقة…" className={INPUT} />
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="تصفية نوع المادة">
          <button type="button" aria-pressed={kindFilter === 'all'} onClick={() => setKindFilter('all')} className={refFilterClass(kindFilter === 'all')}>الكل</button>
          {availableKinds.map((k) => (
            <button key={k.id} type="button" aria-pressed={kindFilter === k.id} onClick={() => setKindFilter(k.id)} className={refFilterClass(kindFilter === k.id)}>{k.name}</button>
          ))}
        </div>
        {results.length === 0 && <p className="text-xs text-slate-500 py-6 text-center">لا مواد تطابق البحث.</p>}
        <ul className="space-y-1">
          {results.map((r) => (
            <li key={`${r.kind}:${r.id}`}>
              <button type="button" onClick={() => onPick(r)} className="w-full text-right flex items-center gap-3 px-3 py-2 rounded-xl border border-transparent hover:bg-slate-50 hover:border-slate-200">
                <span className="shrink-0 px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-2xs font-bold">{CHAT_REF_KINDS.find((k) => k.id === r.kind)?.name}</span>
                <span className="text-sm font-bold text-slate-900 truncate">{r.title}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </FormPage>
  );
};

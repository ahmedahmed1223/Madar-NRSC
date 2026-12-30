import { UserNameSelect } from '../components/common/UserNameSelect';
import { createDepartmentLabeler } from '../services/departmentLabels';
import React, { useEffect, useMemo, useState } from 'react';
import { saveMessageDraft, selectPublicMessageChannel, useMessageWorkspace } from '../services/messageWorkspace';
import { canonicalMessageChannel, chatStickerLabel, messageEntryPath, splitChatEntryFocus } from '../shared/chat';
import { Bookmark, CheckCheck, ChevronDown, Hash, MessagesSquare, Pin, Plus, Search, Users, X } from 'lucide-react';
import type { User } from '../types';
import { apiService } from '../services/api';
import { dataStore } from '../services/dataStore';
import { RbacService } from '../services/rbacService';
import { intercomCommand } from '../services/uiEvents';
import { confirmSaved } from '../services/confirmSave';
import { confirmDialog, confirmNamedChanges } from '../services/dialogs';
import { Avatar } from '../components/common/Avatar';
import { FormPage } from '../components/common/FormPage';
import { ThreadPane, type MessageThread as Thread } from '../components/messages/ThreadPane';
import { stationDay, timeOnly } from '../components/cards/cardUi';
import { formatDay } from '../shared/dateFormat';
import { DEPARTMENTS, departmentIdOf, departmentName } from '../shared/departments';
import { ChatSearchPanel } from '../components/messages/ChatSearchPanel';
import { ChatInboxActions, ChatInboxFilters, ChatPresenceSettings, type ChatInboxFilter } from '../components/messages/ChatInboxControls';
import { EMPTY_CHAT_INBOX, updateChatInbox, type ChatInboxAction } from '../shared/chatInbox';
import { usePeerChatPresence } from '../hooks/useChatPresence';
import { notify } from '../services/notify';
import { matchesQuery } from '../shared/search';
import { stationName, stationsOf } from '../shared/stations';
import {
  dmChannel,
  groupChannel,
  parseChannel,
  stationChannel,
  unreadByChannel,
  type ChatMessage,
  type Conversation,
} from '../shared/chat';

interface MessagesViewProps {
  currentUser: User;
  users: User[];
  /** Conversation in the address (/messages/<channel>). */
  channel?: string | null;
  onChannel: (channel: string | null) => void;
  /** Opens a record a message points at. */
  onOpenLink: (path: string) => void;
}

const INPUT = 'w-full px-3 py-2 border border-slate-300 rounded-xl bg-white text-sm text-slate-900';
const preview = (m?: ChatMessage) => (!m ? '' : m.removedAt ? 'رسالة محذوفة' : m.text || chatStickerLabel(m.stickerId) || (m.attachments?.length ? `مرفق: ${m.attachments[0].name}` : m.ref ? m.ref.title : ''));

/** Messaging: direct conversations, groups, and the open channels of the newsroom, stations and departments. */
export const MessagesView: React.FC<MessagesViewProps> = ({ currentUser, users, channel: focus, onChannel, onOpenLink }) => {
  const { channel, messageId } = splitChatEntryFocus(focus);
  const me = currentUser.id;
  const [version, setVersion] = useState(0);
  const [query, setQuery] = useState('');
  const searchInput = React.useRef<HTMLInputElement>(null);
  const clearSearch = () => {
    setQuery('');
    searchInput.current?.focus();
  };
  const [picking, setPicking] = useState(false);
  const [groupForm, setGroupForm] = useState<Conversation | 'new' | null>(null);
  const [showAllChannels, setShowAllChannels] = useState(false);
  const [inboxFilter, setInboxFilter] = useState<ChatInboxFilter>('all');
  const [savedOpen, setSavedOpen] = useState(false);
  const [searchMode, setSearchMode] = useState<'closed' | 'results' | 'reading'>('closed');
  const [savingInbox, setSavingInbox] = useState(false);
  const inbox = apiService.getWorkspaceChatInbox() ?? EMPTY_CHAT_INBOX;
  const archived = new Set(inbox.archived);
  const pinned = new Set(inbox.pinned);
  const savedIds = new Set(inbox.saved);
  const { drafts } = useMessageWorkspace(me);
  const draftChannels = useMemo(() => [...drafts.entries()].filter(([, draft]) => draft.text).map(([channel]) => channel), [drafts]);
  useEffect(() => {
    if (channel) selectPublicMessageChannel(me, channel);
  }, [me, channel]);

  useEffect(
    () =>
      dataStore.subscribe((evt) => {
        if (evt.type === 'data-changed' && evt.collections.some((c) => ['messages', 'conversations', 'chatReads', 'users', 'settings', 'workspacePrefs'].includes(c))) setVersion((v) => v + 1);
      }),
    []
  );

  const messages = useMemo(() => apiService.getMessages().map(message => {
    const channel = canonicalMessageChannel(message.channel);
    return channel === message.channel ? message : { ...message, channel };
  }), [version, me]);
  const conversations = useMemo(() => apiService.getConversations(), [version]);
  const reads = useMemo(() => apiService.getChatReads(), [version]);
  const stations = useMemo(() => stationsOf(apiService.getSettings()), [version]);
  const userById = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const unread = useMemo(() => unreadByChannel(messages, reads, me), [messages, reads, me]);
  const lastByChannel = useMemo(() => {
    const map = new Map<string, ChatMessage>();
    for (const m of messages) map.set(m.channel, m);
    return map;
  }, [messages]);

  const myDept = departmentIdOf(currentUser);
  const threads = useMemo(() => {
    const labelDepartment = createDepartmentLabeler();
    const dms = new Map<string, Thread>();
    const addDm = (id: string) => {
      const other = userById.get(id);
      const ch = dmChannel(me, id);
      if (id !== me && !dms.has(ch)) dms.set(ch, { channel: ch, kind: 'dm', peerId: id, name: other?.fullName || 'زميل سابق', hint: other?.jobTitle || '', avatar: { src: other?.avatarUrl, name: other?.fullName || '' }, last: lastByChannel.get(ch) });
    };
    for (const id of new Set([...lastByChannel.keys(), ...draftChannels])) {
      const parsed = parseChannel(id);
      if (parsed?.kind === 'dm' && parsed.userIds.includes(me)) addDm(parsed.userIds.find((id) => id !== me) || '');
    }
    // A conversation opened from the address or the picker shows up before its first message.
    const open = parseChannel(channel);
    if (open?.kind === 'dm' && open.userIds.includes(me)) addDm(open.userIds.find((id) => id !== me) || '');
    const groups: Thread[] = conversations.map((c) => ({ channel: groupChannel(c.id), kind: 'group', name: c.name, hint: `${c.memberIds.length} أعضاء`, last: lastByChannel.get(groupChannel(c.id)) }));
    const byRecent = (a: Thread, b: Thread) => (b.last?.timestamp || '').localeCompare(a.last?.timestamp || '') || a.name.localeCompare(b.name, 'ar');
    const priv = [...dms.values(), ...groups].sort(byRecent);

    const channelThread = (id: string, name: string, hint: string): Thread => ({ channel: id, kind: 'channel', name, hint, last: lastByChannel.get(id) });
    const mine: Thread[] = [
      channelThread('general', 'عام', 'كل الزملاء في كل المحطات'),
      ...(stations.some((s) => s.id === currentUser.stationId) ? [channelThread(stationChannel(currentUser.stationId!), `محطة ${stationName(stations, currentUser.stationId)}`, 'قناة محطتي')] : []),
      channelThread(myDept, departmentName(myDept), 'قناة قسمي'),
    ];
    const others: Thread[] = [
      ...stations.filter((s) => s.id !== currentUser.stationId).map((s) => channelThread(stationChannel(s.id), `محطة ${s.name}`, 'قناة محطة')),
      ...DEPARTMENTS.filter((d) => d.id !== myDept).map((d) => channelThread(d.id, labelDepartment(d), 'قناة قسم')),
    ];
    return { priv, mine, others };
  }, [conversations, lastByChannel, draftChannels, userById, stations, currentUser.stationId, myDept, me, channel]);

  const all = [...threads.priv, ...threads.mine, ...threads.others];
  const active = channel ? all.find((t) => t.channel === channel) : undefined;
  const peerPresence = usePeerChatPresence([...(active?.peerId ? [active.peerId] : []), ...threads.priv.flatMap(t => t.peerId ? [t.peerId] : [])]);
  const activeGroup = active?.kind === 'group' ? conversations.find((c) => groupChannel(c.id) === active.channel) : undefined;
  const accepts = (t: Thread) => {
    if (archived.has(t.channel) !== (inboxFilter === 'archived')) return false;
    if (inboxFilter === 'unread' && !unread.get(t.channel)) return false;
    if ((inboxFilter === 'dm' || inboxFilter === 'group' || inboxFilter === 'channel') && t.kind !== inboxFilter) return false;
    return matchesQuery(query, t.name, t.hint);
  };
  const shown = all.filter(accepts);
  const unreadThreads = all.filter(t => !archived.has(t.channel) && unread.get(t.channel)).length;
  const archivedThreads = all.filter(t => archived.has(t.channel)).length;
  const othersOpen = showAllChannels || !!query.trim() || inboxFilter !== 'all' || threads.others.some(t => t.channel === channel);
  const pinnedChannels = inbox.pinned.flatMap(key => shown.filter(t => t.channel === key));
  const unpinned = (list: Thread[]) => list.filter(t => !pinned.has(t.channel) && accepts(t));
  const saveInbox = async (change: (current: typeof inbox) => typeof inbox) => {
    if (savingInbox) return;
    setSavingInbox(true);
    try {
      apiService.saveWorkspaceChatInbox(change(apiService.getWorkspaceChatInbox() ?? EMPTY_CHAT_INBOX));
      const result = await dataStore.awaitWrite('workspacePrefs', me);
      if (!result.ok && !result.pending) throw new Error(result.message || 'تعذّر حفظ تنظيم المحادثات.');
      return true;
    } catch (error) {
      notify({ type: 'error', message: error instanceof Error ? error.message : 'تعذّر حفظ تنظيم المحادثات.' });
    } finally {
      setSavingInbox(false);
    }
  };

  const organize = async (target: string, action: ChatInboxAction) => {
    if (await saveInbox(current => updateChatInbox(current, target, action)) && action === 'archive' && channel === target) onChannel(null);
  };
  const toggleSaved = (id: string) => void saveInbox(current => {
    const saved = current.saved ?? [];
    return { ...current, saved: saved.includes(id) ? saved.filter(item => item !== id) : [id, ...saved] };
  });

  const threadButton = (t: Thread) => {
    const count = unread.get(t.channel) || 0;
    return (
      <li key={t.channel}>
        <button type="button" onClick={() => onChannel(t.channel)} aria-current={t.channel === channel ? 'page' : undefined} className={`midone-chat-thread-row w-full min-h-12 text-start flex items-center gap-2.5 px-2.5 py-2 rounded-lg border-s-[3px] focus-visible:outline-2 focus-visible:outline-blue-600 ${t.channel === channel ? 'bg-blue-50 border-s-blue-600' : 'border-s-transparent hover:bg-slate-50'}`}>
          {t.kind === 'dm' ? (
            <span className="relative inline-flex size-9 shrink-0">
              <Avatar src={t.avatar?.src} name={t.avatar?.name} className="size-9 rounded-full text-xs" />
              {t.peerId && peerPresence[t.peerId]?.online &&
                <span aria-hidden="true" className="absolute -bottom-0.5 -end-0.5 size-3 rounded-full border-2 border-white bg-emerald-500" />}
            </span>
          ) : (
            <span className={`w-9 h-9 rounded-full shrink-0 flex items-center justify-center ${t.kind === 'group' ? 'bg-violet-100 text-violet-700' : 'bg-slate-100 text-slate-600'}`}>{t.kind === 'group' ? <Users className="w-4 h-4" /> : <Hash className="w-4 h-4" />}</span>
          )}
          <span className="min-w-0 flex-1">
            <span className="flex items-center justify-between gap-2">
              <span className={`text-sm truncate ${count ? 'font-bold text-slate-900' : 'font-medium text-slate-800'}`}>{t.name}{t.peerId && peerPresence[t.peerId]?.online && <span className="sr-only"> متصل الآن</span>}</span>
              {t.last?.timestamp && <span className="text-2xs text-slate-500 shrink-0 tabular-nums">{stationDay(t.last.timestamp) === stationDay(Date.now()) ? timeOnly(t.last.timestamp) : formatDay(stationDay(t.last.timestamp))}</span>}
            </span>
            <span className="flex items-center justify-between gap-2">
              <span className="min-w-0 flex items-center gap-1">
                {pinned.has(t.channel) && <Pin size={13} className="shrink-0 text-blue-700" aria-hidden="true" />}
                <span className="text-xs text-slate-600 truncate">{draftChannels.includes(t.channel) ? 'مسودة' : t.last ? `${t.last.userId === me ? 'أنت: ' : t.kind === 'dm' ? '' : `${t.last.userName || ''}: `}${preview(t.last)}` : t.hint}</span>
              </span>
              {count > 0 && <span className="shrink-0 min-w-5 h-5 px-1.5 rounded-full bg-blue-600 text-white text-2xs font-bold flex items-center justify-center tabular-nums"><span className="sr-only">رسائل غير مقروءة </span>{count > 99 ? '99+' : count}</span>}
            </span>
          </span>
        </button>
      </li>
    );
  };

  const section = (title: string, list: Thread[]) => {
    if (!list.length) return null;
    return (
      <div>
        <h2 className="px-3 pt-3 pb-1 text-2xs font-bold text-slate-500">{title}</h2>
        <ul className="space-y-0.5">{list.map(threadButton)}</ul>
      </div>
    );
  };

  return (
    <div data-midone-communication="messages" className="@container space-y-3">
      {searchMode === 'reading' && <button type="button" className="min-h-11 px-3 text-sm font-bold text-blue-800" onClick={() => setSearchMode('results')}>العودة إلى نتائج البحث</button>}
      <div className={`${active ? 'hidden @3xl:flex' : 'flex'} workspace-heading flex-wrap items-center justify-between gap-2`}>
        <div className="flex-auto">
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <MessagesSquare className="w-5 h-5 text-blue-600" />
            المراسلات
          </h1>
          <p className="sr-only @3xl:not-sr-only @3xl:mt-1 text-xs text-slate-600">محادثات مباشرة، مجموعات عمل، وقنوات المحطات والأقسام.</p>
        </div>
        <button type="button" onClick={() => intercomCommand.emit('open')} className="min-h-11 inline-flex items-center gap-1.5 px-2.5 rounded-xl border border-slate-200 bg-white text-xs font-bold text-blue-700 shadow-2xs transition-colors hover:bg-slate-50">
          <Hash className="size-4" aria-hidden="true" /> محادثة الأقسام
        </button>
      </div>

      <div className="midone-chat-workspace grid grid-cols-[minmax(0,1fr)] @3xl:grid-cols-[minmax(16rem,30%)_minmax(0,1fr)] bg-white border border-slate-200/90 rounded-2xl shadow-2xs overflow-hidden @3xl:h-[calc(100dvh-13rem)] @3xl:min-h-[30rem]">
        <nav aria-label="المحادثات" className={`${active ? 'hidden @3xl:flex' : 'flex'} flex-col min-w-0 min-h-0 @3xl:border-e border-slate-200`}>
          <div className="midone-chat-inbox-toolbar @container/chat-pane space-y-1 border-b border-slate-200 p-2">
            <div className="relative min-w-0">
              <input ref={searchInput} type="search" aria-label="بحث في المحادثات" value={query} onChange={e => setQuery(e.target.value)}
                placeholder="بحث في المحادثات…" className={INPUT + ' min-h-11 [&::-webkit-search-cancel-button]:hidden' + (query ? ' pe-11' : '')} />
              {query && <button type="button" onClick={clearSearch} aria-label="مسح البحث" title="مسح البحث"
                className="absolute inset-y-0 end-0 grid w-11 place-items-center rounded-xl text-slate-600 hover:bg-slate-100">
                <X size={16} aria-hidden="true" />
              </button>}
            </div>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
              <button type="button" onClick={() => setSearchMode('results')}
                className="inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-xs font-bold text-blue-800 hover:bg-blue-50 hover:underline focus-visible:outline-2 focus-visible:outline-blue-600 pointer-fine:min-h-9">
                <Search aria-hidden="true" size={16} />
                بحث في كل المحادثات
              </button>
              <span role="status" className="px-1 text-xs font-semibold tabular-nums text-slate-600">
                {query.trim() ? 'النتائج' : 'المحادثات'} ({shown.length})
              </span>
            </div>
            <ChatInboxFilters value={inboxFilter} unread={unreadThreads} archived={archivedThreads} onChange={setInboxFilter} />
            <div className="flex min-w-0 flex-wrap items-center gap-1 pointer-fine:[&>button[aria-label]]:size-9">
              <button type="button" data-tour="message-new" onClick={() => setPicking(true)} aria-label="رسالة جديدة" title="رسالة جديدة"
                className="grid size-11 shrink-0 place-items-center rounded-lg bg-blue-600 text-white hover:bg-blue-700">
                <Plus size={19} aria-hidden="true" />
              </button>
              <button type="button" onClick={() => setSavedOpen(true)} title="الرسائل المحفوظة" aria-label="الرسائل المحفوظة"
                className="relative grid size-11 shrink-0 place-items-center rounded-lg text-blue-800 hover:bg-blue-50">
                <Bookmark aria-hidden="true" size={17} />
                {savedIds.size > 0 && <span aria-hidden="true" className="absolute end-0 top-0 rounded-full bg-blue-50 px-1 text-2xs tabular-nums">{savedIds.size}</span>}
              </button>
              {RbacService.hasPermission(currentUser, 'messages.groups') && (
                <button type="button" data-tour="group-new" onClick={() => setGroupForm('new')} title="مجموعة جديدة" aria-label="مجموعة جديدة"
                  className="grid size-11 shrink-0 place-items-center rounded-lg text-slate-700 hover:bg-slate-50">
                  <Users size={17} aria-hidden="true" />
                </button>
              )}
              <ChatPresenceSettings sharing={inbox.sharePresence !== false} busy={savingInbox}
                onChange={sharePresence => void saveInbox(current => ({ ...current, sharePresence }))} />
              {shown.some(t => unread.get(t.channel)) && <button type="button" aria-label="تحديد المعروض كمقروء" title="تحديد المعروض كمقروء"
                onClick={() => shown.forEach(t => {
                  if (unread.get(t.channel) && t.last?.timestamp) apiService.markChannelRead(t.channel, t.last.timestamp);
                })}
                className="grid size-11 shrink-0 place-items-center rounded-lg text-blue-700 hover:bg-blue-50">
                <CheckCheck size={17} aria-hidden="true" />
              </button>}
            </div>

          </div>
          <div className="midone-chat-inbox-list flex-1 min-h-0 overflow-y-auto p-1.5 pb-4">
            {section('المثبّتة', pinnedChannels)}
            {section('الرسائل المباشرة والمجموعات', unpinned(threads.priv))}
            {section('قنواتي', unpinned(threads.mine))}
            {othersOpen ? section('قنوات المحطات والأقسام', unpinned(threads.others))
              : unpinned(threads.others).length > 0 && (
                <button type="button" onClick={() => setShowAllChannels(true)} className="mx-3 mt-2 inline-flex min-h-11 items-center gap-1 text-xs font-bold text-blue-700 hover:underline">
                  <ChevronDown size={15} aria-hidden="true" /> عرض قنوات باقي المحطات والأقسام ({unpinned(threads.others).length})
                </button>
              )}
            {inboxFilter === 'all' && !query && !threads.priv.some(t => accepts(t)) &&
              <p className="px-3 py-2 text-xs text-slate-600">لا محادثات بعد مع الزملاء. ابدأ من «رسالة جديدة».</p>}
            {!shown.length && (inboxFilter !== 'all' || query) && <div className="px-3 py-4 text-center text-xs text-slate-600">
              <p role="status">{inboxFilter === 'archived' && !query ? 'لا توجد محادثات مؤرشفة.' : 'لا توجد محادثات تطابق هذا العرض.'}</p>
              <button type="button" onClick={() => { setInboxFilter('all'); clearSearch(); }} className="min-h-11 font-bold text-blue-700 hover:underline">
                عرض كل المحادثات
              </button>
            </div>}
          </div>
        </nav>

        {active ? (
          <ThreadPane
            key={`${me}:${active.channel}`}
            focusMessageId={messageId}
            thread={active}
            group={activeGroup}
            currentUser={currentUser}
            userById={userById}
            messages={messages}
            seen={reads?.seen?.[active.channel]}
            draft={drafts.get(active.channel)}
            onDraft={(draft) => saveMessageDraft(me, active.channel, draft)}
            onBack={() => onChannel(null)}
            onOpenLink={onOpenLink}
            presence={active.peerId ? peerPresence[active.peerId] : undefined}
            onGroupSettings={activeGroup ? () => setGroupForm(activeGroup) : undefined}
            inboxActions={<ChatInboxActions pinned={pinned.has(active.channel)} archived={archived.has(active.channel)}
              busy={savingInbox} onAction={action => void organize(active.channel, action)} />}
            savedMessages={savedIds} savingInbox={savingInbox} onToggleSaved={toggleSaved}
          />
        ) : (
          <div className="midone-chat-empty hidden @3xl:flex flex-col items-center justify-center gap-2 text-center p-8">
            <MessagesSquare className="w-10 h-10 text-slate-300" />
            <p className="text-sm font-bold text-slate-700">{channel ? 'هذه المحادثة غير متاحة لك.' : 'اختر محادثة أو ابدأ رسالة جديدة.'}</p>
            <p className="text-xs text-slate-500 max-w-sm">الرسائل المباشرة يقرؤها طرفاها فقط، ورسائل المجموعة أعضاؤها. القنوات مفتوحة لكل الزملاء.</p>
            <button type="button" onClick={() => setPicking(true)}
              className="mt-2 inline-flex min-h-11 items-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-bold text-white transition-colors hover:bg-blue-700">
              <Plus size={17} aria-hidden="true" /> بدء محادثة مباشرة
            </button>
          </div>
        )}
      </div>

      {searchMode !== 'closed' && <ChatSearchPanel key={me} name="" channel="" localMessages={messages}
        across={{ hidden: searchMode === 'reading', label: id => all.find(thread => thread.channel === canonicalMessageChannel(id))?.name || 'محادثة' }}
        onClose={() => setSearchMode('closed')} onOpenLink={onOpenLink}
        onShowMessage={message => { setSearchMode('reading'); onOpenLink(messageEntryPath(canonicalMessageChannel(message.channel), message.id)); }} />}
      {savedOpen && <ChatSearchPanel savedIds={savedIds} name="" channel="" localMessages={messages}
        saving={savingInbox} onRemoveSaved={toggleSaved} onClose={() => setSavedOpen(false)} onOpenLink={onOpenLink}
        onShowMessage={message => { setSavedOpen(false); onOpenLink(messageEntryPath(canonicalMessageChannel(message.channel), message.id)); }} />}
      <PersonPicker
        isOpen={picking}
        onClose={() => setPicking(false)}
        users={users.filter((u) => u.id !== me && u.isActive !== false && !u.deletedAt)}
        stations={stations}
        onPick={(id) => {
          setPicking(false);
          onChannel(dmChannel(me, id));
        }}
      />
      <GroupForm
        group={groupForm}
        onClose={() => setGroupForm(null)}
        currentUser={currentUser}
        users={users.filter((u) => u.isActive !== false && !u.deletedAt)}
        stations={stations}
        onSaved={(group) => onChannel(groupChannel(group.id))}
        onGone={() => onChannel(null)}
      />
    </div>
  );
};

// ---------------------------------------------------------------------------
// Pickers and the group form
// ---------------------------------------------------------------------------

const PersonPicker: React.FC<{ isOpen: boolean; onClose: () => void; users: User[]; stations: { id: string; name: string }[]; onPick: (userId: string) => void }> = ({ isOpen, onClose, users, stations, onPick }) => {
  const [query, setQuery] = useState('');
  useEffect(() => setQuery(''), [isOpen]);
  const list = users.filter((u) => matchesQuery(query, u.fullName, u.fullNameEn, u.jobTitle, stationName(stations, u.stationId))).slice(0, 60);
  return (
    <FormPage isOpen={isOpen} onClose={onClose} title="رسالة جديدة" subtitle="اختر الزميل؛ الرسائل المباشرة يقرؤها طرفاها فقط" maxWidth="md">
      <div className="midone-chat-picker space-y-3">
        <input type="search" data-autofocus aria-label="بحث عن زميل" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="الاسم، المسمى أو المحطة…" className={INPUT} />
        {list.length === 0 && <p className="text-xs text-slate-500 py-6 text-center">لا زملاء يطابقون البحث.</p>}
        <ul className="space-y-1">
          {list.map((u) => (
            <li key={u.id}>
              <button type="button" onClick={() => onPick(u.id)} className="w-full text-start flex items-center gap-3 px-3 py-2 rounded-xl border border-transparent hover:bg-slate-50 hover:border-slate-200">
                <Avatar src={u.avatarUrl} name={u.fullName} className="w-9 h-9 rounded-full shrink-0 text-xs" />
                <span className="min-w-0">
                  <span className="block text-sm font-bold text-slate-900 truncate">{u.fullName}</span>
                  <span className="block text-xs text-slate-600 truncate">{u.jobTitle}{u.stationId ? ` — ${stationName(stations, u.stationId)}` : ''}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </FormPage>
  );
};

interface GroupFormProps {
  group: Conversation | 'new' | null;
  onClose: () => void;
  currentUser: User;
  users: User[];
  stations: { id: string; name: string }[];
  onSaved: (group: Conversation) => void;
  /** I left the group or deleted it. */
  onGone: () => void;
}

const GroupForm: React.FC<GroupFormProps> = ({ group, onClose, currentUser, users, stations, onSaved, onGone }) => {
  const existing = group && group !== 'new' ? group : null;
  const owner = !existing || existing.ownerId === currentUser.id;
  const manager = owner || !!existing?.adminIds?.includes(currentUser.id);
  const [admins, setAdmins] = useState<string[]>([]);
  const [ownerId, setOwnerId] = useState(currentUser.id);
  const [name, setName] = useState('');
  const [members, setMembers] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setName(existing?.name || '');
    setAdmins(existing?.adminIds || []);
    setOwnerId(existing?.ownerId || currentUser.id);
    setMembers(existing?.memberIds || [currentUser.id]);
    setQuery('');
    setError(null);
    // Filled when the form opens for a group.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group]);

  const [saving, setSaving] = useState(false);
  const attempt = async (fn: () => Promise<boolean>) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      if (await fn()) onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر الحفظ');
    } finally {
      setSaving(false);
    }
  };
  const list = users.filter((u) => matchesQuery(query, u.fullName, u.jobTitle, stationName(stations, u.stationId)));

  return (
    <FormPage isOpen={!!group} onClose={onClose} title={existing ? (manager ? 'إدارة المجموعة' : existing.name) : 'مجموعة جديدة'} subtitle="رسائل المجموعة يقرؤها أعضاؤها فقط؛ من يُضاف لاحقاً يرى ما يُرسل بعد انضمامه" maxWidth="lg">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void attempt(async () => {
            const changes: string[] = [];
            const transfer = !!existing && ownerId !== existing.ownerId;
            if (existing && name.trim() && name.trim() !== existing.name) changes.push('إعادة تسمية المجموعة «' + existing.name + '» إلى «' + name.trim() + '».');
            if (transfer) changes.push('نقل ملكية المجموعة إلى «' + (users.find(user => user.id === ownerId)?.fullName ?? ownerId) + '».');
            if (!await confirmNamedChanges(changes, transfer)) return false;
            const saved = apiService.saveConversation({ id: existing?.id, name, memberIds: members, adminIds: admins, ownerId });
            if (!await confirmSaved('conversations', saved.id, 'حُفظت المجموعة')) return false;
            onSaved(saved);
            return true;
          });
        }}
        className="midone-chat-group-form space-y-4"
      >
        {manager ? (
          <div>
            <label htmlFor="group-name" className="block text-sm font-bold text-slate-700 mb-1">اسم المجموعة *</label>
            <input id="group-name" data-autofocus required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="مثال: تغطية غزة — فريق المساء" className={INPUT} />
          </div>
        ) : (
          <p className="text-sm text-slate-700">مالكها {existing?.ownerName}. يعدّل اسمها وأعضاءها المالك والمشرفون المفوضون.</p>
        )}

        <fieldset className="space-y-2">
          <legend className="text-sm font-bold text-slate-700">الأعضاء ({members.length})</legend>
          {manager && <input type="search" aria-label="بحث عن زميل" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="بحث بالاسم أو المحطة…" className={INPUT} />}
          <ul className="max-h-72 overflow-y-auto border border-slate-200 rounded-xl divide-y divide-slate-100">
            {(manager ? list : users.filter((u) => members.includes(u.id))).map((u) => (
              <li key={u.id}>
                <label className="flex items-center gap-3 px-3 py-2 min-h-11">
                  {manager && <input type="checkbox" checked={members.includes(u.id)} disabled={u.id === ownerId || u.id === currentUser.id || (!owner && admins.includes(u.id))} onChange={() => { setMembers((ids) => (ids.includes(u.id) ? ids.filter((x) => x !== u.id) : [...ids, u.id])); setAdmins(ids => ids.filter(id => id !== u.id)); }} />}
                  <span className="min-w-0">
                    <span className="block text-sm font-bold text-slate-900 truncate">{u.fullName}{u.id === ownerId ? ' (المالك)' : admins.includes(u.id) ? ' (مشرف)' : ''}</span>
                    <span className="block text-xs text-slate-600 truncate">{u.jobTitle}{u.stationId ? ` — ${stationName(stations, u.stationId)}` : ''}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>

        {owner && (
          <fieldset className="space-y-2 border-t border-slate-100 pt-3">
            <legend className="text-sm font-bold text-slate-700">صلاحيات الإدارة</legend>
            <p className="text-xs text-slate-600">المشرف يعدّل الاسم والأعضاء. المالك وحده يعيّن المشرفين وينقل الملكية ويحذف المجموعة.</p>
            {users.filter(u => members.includes(u.id) && u.id !== ownerId).map(u => (
              <label key={u.id} className="flex items-center gap-2 min-h-11 text-sm">
                <input type="checkbox" checked={admins.includes(u.id)} onChange={() => setAdmins(ids => ids.includes(u.id) ? ids.filter(id => id !== u.id) : [...ids, u.id])} />
                تفويض {u.fullName} بالإشراف
              </label>
            ))}
            {existing && <span className="block text-sm font-bold text-slate-700">
              <UserNameSelect caption="مالك المجموعة" aria-label="مالك المجموعة" className={INPUT} value={ownerId} onChange={e => setOwnerId(e.target.value)}>
                {users.filter(u => members.includes(u.id)).map(u => <option key={u.id} value={u.id}>{u.fullName}</option>)}
              </UserNameSelect>
              <span className="block text-xs font-normal text-slate-600 mt-1">عند الحفظ تنتقل صلاحيات المالك إلى الزميل المختار.</span>
            </span>}
          </fieldset>
        )}

        {error && <p role="alert" className="text-sm font-bold text-rose-700">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2 pt-3 border-t border-slate-100">
          {existing && owner && (
            <button
              type="button"
              onClick={async () => (await confirmDialog({ title: 'حذف المجموعة', message: `حذف «${existing.name}»؟ تبقى الرسائل السابقة عند من استلمها ولا يمكن الإرسال بعدها.`, confirmLabel: 'حذف المجموعة', cancelLabel: 'تراجع', danger: true })) && attempt(async () => {
                apiService.deleteConversation(existing.id);
                if (!await confirmSaved('conversations', existing.id, 'حُذفت المجموعة')) return false;
                onGone();
                return true;
              })}
              className="min-h-11 px-4 rounded-xl border border-rose-200 text-rose-700 text-sm font-bold me-auto"
            >
              حذف المجموعة
            </button>
          )}
          {existing && !owner && (
            <button
              type="button"
              onClick={async () => (await confirmDialog({ title: 'مغادرة المجموعة', message: `مغادرة «${existing.name}»؟ لن تصلك رسائلها الجديدة.`, confirmLabel: 'مغادرة', cancelLabel: 'تراجع' })) && attempt(async () => {
                apiService.leaveConversation(existing.id);
                if (!await confirmSaved('conversations', existing.id, 'غادرت المجموعة')) return false;
                onGone();
                return true;
              })}
              className="min-h-11 px-4 rounded-xl border border-rose-200 text-rose-700 text-sm font-bold me-auto"
            >
              مغادرة المجموعة
            </button>
          )}
          <button type="button" onClick={onClose} className="min-h-11 px-4 rounded-xl text-sm text-slate-600 hover:bg-slate-100">{manager ? 'إلغاء' : 'إغلاق'}</button>
          {manager && <button type="submit" disabled={saving} className="min-h-11 px-5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold">{existing ? 'حفظ' : 'إنشاء المجموعة'}</button>}
        </div>
      </form>
    </FormPage>
  );
};

import {
  canonicalMessageChannel, chatStickerLabel, messageChannelVariants, messageEntryPath,
  parseChannel, stationChannel, type ChatMessage,
} from '../shared/chat';
import type { CollectionName } from '../shared/collections';
import { departmentsOf } from '../shared/departments';
import type { FollowCandidate, FollowChoice, FollowInput, FollowScope, FollowTrigger } from '../shared/followRules';
import { isFlashWire } from '../shared/notifications';
import { plainText } from '../shared/newsWorkflow';
import { watchWordHits } from '../shared/notifications';
import { normalizeArabic } from '../shared/search';
import { channelOf, isSocialChannel } from '../shared/socialSources';
import { stationsOf } from '../shared/stations';
import { MANUAL_SOURCE_ID } from '../shared/wires';
import type { MediaFile, MediaFolder, NewsItem, NewsSource, User, WireItem } from '../types';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { canRead, stationBindingVisible } from './policy';

const WINDOW = 240;
const MAX_QUESTIONS = 40;
const textOf = (message: ChatMessage) => message.text || chatStickerLabel(message.stickerId) || message.attachments?.[0]?.name || 'رسالة';
const platform = (source: NewsSource) =>
  channelOf(source) ? (isSocialChannel(source.monitorTransport) ? source.monitorTransport : 'youtube') : undefined;
const matches = (condition: string, ...fields: string[]) =>
  fields.some(field => !!field && watchWordHits(field, [condition]).length > 0);

/** Re-evaluate access for each actor. Candidate links are always local, never a posted URL. */
function reader(db: NewsroomDatabase, auth: AuthContext, scope: FollowScope) {
  const settings = db.getRow('settings', 'singleton')?.d;
  const lookup = (collection: CollectionName, id: string) =>
    collection === 'settings' ? settings : db.getRow(collection, id)?.d;
  const readable = (collection: CollectionName, record: any) => !!record && !record.deletedAt && !record.removedAt &&
    canRead(auth, collection, record, lookup) && stationBindingVisible(auth, record.stationId, settings);
  const recent = <T>(collection: CollectionName): T[] => db.listCollection(collection, { limit: WINDOW })
    .flatMap(row => readable(collection, row.d) ? [row.d as T] : []);
  const get = <T>(collection: CollectionName, id: string): T | undefined => {
    const row = lookup(collection, id);
    return readable(collection, row) ? row : undefined;
  };
  const departments = departmentsOf(settings).filter(item => !item.archived);
  const stations = stationsOf(settings).filter(item => stationBindingVisible(auth, item.id, settings));
  const channel = (id: string): FollowChoice | undefined => {
    const parsed = parseChannel(id, departments);
    if (!parsed || !readable('messages', { channel: 'general' })) return;
    if (parsed.kind === 'general') return { id, label: 'عام' };
    if (parsed.kind === 'department') {
      const department = departments.find(item => item.id === parsed.id);
      if (department) return { id, label: department.name };
    }
    if (parsed.kind === 'station') {
      const station = stations.find(item => item.id === parsed.id);
      if (station && moduleAllowed(auth, 'messaging', station.id)) return { id, label: station.name, stationId: station.id };
    }
    if (scope !== 'personal') return;
    if (parsed.kind === 'dm' && parsed.userIds.includes(auth.user.id)) {
      const other = get<User>('users', parsed.userIds.find(user => user !== auth.user.id)!);
      if (other && other.isActive !== false) return { id, label: other.fullName };
    }
    if (parsed.kind === 'group') {
      const group = get<{ name: string }>('conversations', parsed.id);
      if (group) return { id, label: group.name };
    }
  };
  const responders = (message: ChatMessage, users: User[]) => {
    const parsed = parseChannel(message.channel);
    const members = parsed?.kind === 'group' ? lookup('conversations', parsed.id)?.memberIds : undefined;
    return users.filter(user => user.isActive !== false && user.id !== message.userId &&
      (parsed?.kind !== 'dm' || parsed.userIds.includes(user.id)) &&
      (parsed?.kind !== 'group' || (message.to?.includes(user.id) && members?.includes(user.id)))).map(user => user.id);
  };
  return { recent, get, readable, channel, responders, departments, stations };
}

/** A saved rule must keep resolving its specific source after it leaves the recent choices. */
export function followSource(db: NewsroomDatabase, auth: AuthContext, input: FollowInput): FollowChoice | undefined {
  const { sourceId: id, trigger } = input;
  const read = reader(db, auth, input.scope);
  if (trigger === 'news') {
    const item = read.get<NewsItem>('news', id);
    if (item) return { id, label: item.title, stationId: item.stationId };
  } else if (trigger === 'keyword') {
    if ((id === 'news' || id === 'wires') && read.readable(id, {})) return { id, label: id === 'news' ? 'الأخبار' : 'مواد الرصد' };
  } else if (trigger === 'folder') {
    const item = read.get<MediaFolder>('mediaFolders', id);
    if (item) return { id, label: item.name, stationId: item.stationId || undefined };
  } else if (trigger === 'message') {
    return read.channel(id);
  } else if (trigger === 'reply') {
    const question = read.get<ChatMessage>('messages', id);
    const user = input.replyUserId && read.get<User>('users', input.replyUserId);
    if (!question?.timestamp || !user) return;
    const choice = read.channel(canonicalMessageChannel(question.channel));
    const userIds = read.responders(question, [user]);
    if (choice && userIds.length) return { id, label: choice.label + ' · ' + textOf(question).slice(0, 90), userIds, stationId: choice.stationId };
  } else if (read.readable('wires', {})) {
    const source = read.get<NewsSource>('sources', id);
    if (source && platform(source) === trigger) return { id, label: source.name };
  }
}

export function followSources(db: NewsroomDatabase, auth: AuthContext, scope: FollowScope): Record<FollowTrigger, FollowChoice[]> {
  const read = reader(db, auth, scope);
  const sources: Record<FollowTrigger, FollowChoice[]> = {
    news: [], keyword: [], folder: [], message: [], reply: [], x: [], telegram: [], youtube: [], whatsapp: [],
  };
  if (read.readable('news', {})) {
    sources.keyword.push({ id: 'news', label: 'الأخبار' });
    sources.news = read.recent<NewsItem>('news').map(item => ({ id: item.id, label: item.title, stationId: item.stationId }));
  }
  if (read.readable('wires', {})) {
    sources.keyword.push({ id: 'wires', label: 'مواد الرصد' });
    for (const source of read.recent<NewsSource>('sources')) {
      const trigger = platform(source);
      if (trigger) sources[trigger].push({ id: source.id, label: source.name });
    }
  }
  sources.folder = read.recent<MediaFolder>('mediaFolders').map(item => ({
    id: item.id, label: item.name, stationId: item.stationId || undefined,
  }));
  if (!read.readable('messages', { channel: 'general' })) return sources;
  const users = read.recent<User>('users');
  const channels = new Map<string, FollowChoice>();
  for (const id of ['general', ...read.departments.map(d => d.id), ...read.stations.map(s => stationChannel(s.id))]) {
    const choice = read.channel(id);
    if (choice) channels.set(id, choice);
  }
  for (const message of read.recent<ChatMessage>('messages')) {
    const id = canonicalMessageChannel(message.channel);
    const choice = channels.get(id) || read.channel(id);
    if (!choice) continue;
    channels.set(id, choice);
    if (sources.reply.length >= MAX_QUESTIONS || !message.timestamp) continue;
    const userIds = read.responders(message, users);
    if (userIds.length) sources.reply.push({
      id: message.id, label: choice.label + ' · ' + textOf(message).slice(0, 90), userIds, stationId: choice.stationId,
    });
  }
  sources.message = [...channels.values()];
  return sources;
}

export function followCandidates(db: NewsroomDatabase, auth: AuthContext, input: FollowInput): FollowCandidate[] {
  const { trigger, scope, condition, sourceId, replyUserId, minutes } = input;
  const read = reader(db, auth, scope);
  const candidates: FollowCandidate[] = [];
  const now = Date.now();
  function add(key: string, at: number, title: string, link: string, stationId?: string, urgent = false) {
    if (!Number.isFinite(at) || at > now || (stationId && input.stationId && stationId !== input.stationId)) return;
    candidates.push({ key, at, title: title.slice(0, 240), link, stationId, ...(urgent && { urgent: true }) });
  }
  if (trigger === 'news') {
    const news = read.get<NewsItem>('news', sourceId);
    if (!news || !['APPROVED', 'NEEDS_REVISION', 'PUBLISHED'].includes(condition) || news.status !== condition) return [];
    const log = news.workflowLogs?.filter(row => row.toStatus === condition && row.fromStatus !== condition && !row.action)
      .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))[0];
    const at = log?.timestamp || (condition === 'APPROVED' ? news.approvedAt : condition === 'PUBLISHED' ? news.publishDate : news.updatedAt);
    add(`news:${news.id}:${condition}:${at}`, Date.parse(at || ''), news.title, '/news/' + encodeURIComponent(news.id), news.stationId, ['URGENT', 'CRITICAL'].includes(news.priority));
  } else if (trigger === 'folder') {
    const folder = read.get<MediaFolder>('mediaFolders', sourceId);
    if (!folder || !['video', 'image', 'audio', 'any'].includes(condition)) return [];
    for (const file of read.recent<MediaFile>('media')) {
      if (file.folderId !== sourceId || file.privateMessageMedia || !file.createdAt ||
          (condition !== 'any' && file.mediaType !== condition.toUpperCase())) continue;
      const at = Date.parse(file.createdAt);
      if (now - at < 30_000) continue;
      add('media:' + file.id, at, file.title || file.fileName, '/media/' + encodeURIComponent(file.id), folder.stationId || undefined);
    }
  } else if (trigger === 'message' || trigger === 'reply') {
    const question = trigger === 'reply' ? read.get<ChatMessage>('messages', sourceId) : undefined;
    if (trigger === 'reply' && (!question?.timestamp || !replyUserId || !['missing', 'received'].includes(condition) ||
      !minutes || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440)) return [];
    const channel = read.channel(question ? canonicalMessageChannel(question.channel) : sourceId);
    if (!channel) return [];
    if (question) {
      const responder = read.get<User>('users', replyUserId!);
      if (!responder || !read.responders(question, [responder]).length) return [];
    }
    const cursor = { timestamp: question?.timestamp || '9999-12-31T23:59:59.999Z', id: '' };
    const rows = db.chatSearchRows(messageChannelVariants(channel.id), cursor, WINDOW,
      parseChannel(channel.id)?.kind === 'group' ? auth.user.id : undefined, question ? 'after' : 'before');
    for (const row of rows) {
      if (!read.readable('messages', row) || !row.timestamp) continue;
      if (question) {
        if (row.userId !== replyUserId || row.replyToMessageId !== question.id) continue;
        if (condition === 'missing') return [];
      } else if (!matches(condition, textOf(row))) continue;
      add('message:' + row.id, Date.parse(row.timestamp), textOf(row), messageEntryPath(channel.id, row.id), channel.stationId);
      if (question) break;
    }
    // A truncated window cannot establish that a colleague failed to reply.
    if (question && condition === 'missing' && rows.length < WINDOW) {
      add('missing:' + question.id, Date.parse(question.timestamp!) + minutes! * 60_000,
        'لم يصل رد على ' + textOf(question), messageEntryPath(channel.id, question.id), channel.stationId);
    }
  } else if (trigger === 'keyword' && sourceId === 'news') {
    for (const news of read.recent<NewsItem>('news')) {
      if (matches(condition, news.title, news.shortTitle, plainText(news.summary), plainText(news.content), ...(news.keywords || []))) {
        add('news:' + news.id, Date.parse(news.updatedAt || news.createdAt), news.title, '/news/' + encodeURIComponent(news.id), news.stationId, ['URGENT', 'CRITICAL'].includes(news.priority));
      }
    }
  } else {
    const source = trigger === 'keyword' ? undefined : read.get<NewsSource>('sources', sourceId);
    if (trigger === 'keyword' ? sourceId !== 'wires' : !source || platform(source) !== trigger) return [];
    let uniqueLegacyName: boolean | undefined;
    for (const wire of read.recent<WireItem>('wires')) {
      if (source && wire.manual) {
        if (wire.medium !== 'SOCIAL' || wire.sourceId !== MANUAL_SOURCE_ID) continue;
        if (wire.observedSourceId !== undefined) {
          if (wire.observedSourceId !== source.id) continue;
        } else {
          // Old WhatsApp observations lacked a channel ID. Check the full directory for ambiguity.
          const name = normalizeArabic(source.name);
          if (trigger !== 'whatsapp' || !name || normalizeArabic(wire.sourceName) !== name) continue;
          uniqueLegacyName ??= !db.listCollection('sources').some(({ d }) => d && !d.deletedAt && !d.removedAt &&
            d.id !== source.id && normalizeArabic(d.name) === name && channelOf(d));
          if (!uniqueLegacyName) continue;
        }
      } else if (source && (trigger === 'whatsapp' || wire.sourceId !== source.id)) continue;
      if (!matches(condition, wire.title, wire.summary)) continue;
      add('wire:' + wire.id, Date.parse(wire.fetchedAt), wire.title, '/wires/' + encodeURIComponent(wire.id), undefined, isFlashWire(wire));
    }
  }
  return candidates.sort((a, b) => b.at - a.at);
}

import { z } from 'zod';
import { assignedWorkOnly } from '../shared/assignedWork';
import {
  canonicalMessageChannel, chatStickerLabel, isMessageEntryAddress, MAX_MESSAGE_CHARS,
  messageChangeDeadline, messageChannelVariants, messageEntryPath, parseChannel,
  type ChatMessage, type Conversation,
} from '../shared/chat';
import { SINGLETON_ID, type CollectionName } from '../shared/collections';
import { departmentsOf } from '../shared/departments';
import { stationsOf } from '../shared/stations';
import type { SystemSettings } from '../types';
import type { AuthContext } from './auth';
import { recordAuditEntry } from './businessAudit';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { canRead } from './policy';
import { BusinessWriteError } from './postgres/businessCommands';

const unavailable = 'الرسالة غير متاحة في هذه المحادثة';
const withdrawn = 'سُحبت الرسالة';
const address = { channel: z.string().max(250), expectedEditedAt: z.iso.datetime().max(24).nullable() };
const changeRequest = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('edit'), body: z.strictObject({ ...address, text: z.string().max(MAX_MESSAGE_CHARS) }) }),
  z.object({ operation: z.literal('withdraw'), body: z.strictObject(address) }),
]);
type Change = z.output<typeof changeRequest> & { id: string };

export function chatMessageChangeInput(operation: Change['operation'], id: string, body: unknown): Change {
  const request = changeRequest.safeParse({ operation, body });
  if (!request.success) throw new BusinessWriteError(400, 'طلب تعديل الرسالة غير صالح');
  return { ...request.data, id };
}

export function resolveChatEntry(db: NewsroomDatabase, auth: AuthContext, channelName: unknown, id: unknown) {
  if (typeof channelName !== 'string' || typeof id !== 'string' || !isMessageEntryAddress(channelName, id)) {
    throw new BusinessWriteError(400, 'عنوان الرسالة غير صالح');
  }
  const lookup = (collection: CollectionName, key: string) => db.getRow(collection, key)?.d;
  const settings = lookup('settings', SINGLETON_ID) as SystemSettings | undefined;
  const channelId = canonicalMessageChannel(channelName);
  const channel = parseChannel(channelId, departmentsOf(settings));
  if (!channel) throw new BusinessWriteError(404, unavailable);
  const row = db.getRow('messages', id);
  const message = row?.d as ChatMessage | undefined;
  const group = channel.kind === 'group' ? lookup('conversations', channel.id) as Conversation | undefined : undefined;
  if (!row || !message || typeof message.channel !== 'string' || canonicalMessageChannel(message.channel) !== channelId ||
      !canRead(auth, 'messages', message, lookup) ||
      (channel.kind === 'group' && (!group?.memberIds.includes(auth.user.id) || group.deletedAt))) {
    throw new BusinessWriteError(404, unavailable);
  }
  return { row, message, channel, channelId, group, settings };
}

export function chatMessageExcerpt(message: ChatMessage): string {
  return (message.text || chatStickerLabel(message.stickerId) || message.ref?.title || message.attachments?.[0]?.name || 'رسالة').slice(0, 350);
}

function withdrawnMessage(message: ChatMessage, removedAt: string): ChatMessage {
  const { id, channel, to, userId, userName, userRole, userAvatar, timestamp, editedAt } = message;
  return { id, channel, to, userId, userName, userRole, userAvatar, timestamp, editedAt, text: '', removedAt };
}

export function changeChatMessage({ db, auth, ip }: { db: NewsroomDatabase; auth: AuthContext; ip?: string }, { operation, id, body }: Change) {
  if (!moduleAllowed(auth, 'messaging') || assignedWorkOnly(auth.can)) {
    throw new BusinessWriteError(403, 'المراسلات غير متاحة لهذا الحساب');
  }
  const { row, message, channel, channelId, settings } = resolveChatEntry(db, auth, body.channel, id);
  if (channel.kind === 'station' && (!moduleAllowed(auth, 'messaging', channel.id) ||
      !stationsOf(settings).some(station => station.id === channel.id))) throw new BusinessWriteError(404, unavailable);
  if (message.userId !== auth.user.id) throw new BusinessWriteError(403, 'يغيّر الرسالة مرسلها فقط');
  if (message.removedAt) {
    if (operation === 'withdraw') return message;
    throw new BusinessWriteError(409, withdrawn, 'CHAT_MESSAGE_REMOVED');
  }

  const text = operation === 'edit' ? body.text.trim() : undefined;
  if (text !== undefined) {
    if (message.stickerId || (!text && !message.attachments?.length && !message.ref)) {
      throw new BusinessWriteError(400, 'نص الرسالة غير صالح');
    }
    if (text === message.text) return message;
  }
  if (body.expectedEditedAt !== (message.editedAt ?? null)) {
    throw new BusinessWriteError(409, 'تغيّرت الرسالة. افتح النسخة الحالية قبل المحاولة.', 'CHAT_MESSAGE_CONFLICT');
  }
  const now = Date.now();
  const sentAt = Date.parse(message.timestamp ?? '');
  const deadline = messageChangeDeadline(message.timestamp, settings?.messageChangeMinutes);
  if (!Number.isFinite(sentAt) || now < sentAt || !(now < deadline)) {
    throw new BusinessWriteError(403, 'انتهت مهلة تعديل الرسالة أو سحبها', 'CHAT_MESSAGE_CHANGE_EXPIRED');
  }
  const previous = Date.parse(message.editedAt ?? '');
  const stamp = new Date(Math.max(now, Number.isFinite(previous) ? previous + 1 : now)).toISOString();
  const next = text === undefined ? withdrawnMessage(message, stamp) : { ...message, text, editedAt: stamp };
  db.writeRow('messages', row.id, next, row.p, auth.user.id);
  const pin = db.getRow('chatPins', channelId);
  const excerpt = chatMessageExcerpt(next);
  if (pin?.d.messageId === row.id) {
    if (next.removedAt) db.deleteRow('chatPins', pin.id, auth.user.id);
    else db.writeRow('chatPins', pin.id, { ...pin.d, excerpt }, pin.p, auth.user.id);
  }
  const links = messageChannelVariants(channelId).map(channel => messageEntryPath(channel, row.id));
  for (const notice of db.chatEntryNotifications(links)) {
    const preview = next.removedAt ? { message: withdrawn, isRead: true } : { message: excerpt.slice(0, 200) };
    db.writeRow('notifications', notice.id, { ...notice.d, ...preview }, notice.p, null);
  }
  recordAuditEntry(db, auth.user, next.removedAt ? 'CHAT_MESSAGE_WITHDRAW' : 'CHAT_MESSAGE_EDIT', 'MESSAGE', row.id,
    'INFO', next.removedAt ? withdrawn : 'عُدّل نص الرسالة', ip);
  return next;
}

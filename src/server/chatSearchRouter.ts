import { Router } from 'express';
import { assignedWorkOnly } from '../shared/assignedWork';
import { canReadMessage, messageChannelVariants, parseChannel } from '../shared/chat';
import { CHAT_SEARCH_KINDS, chatSearchMatches, type ChatSearchKind, type ChatSearchPage } from '../shared/chatSearch';
import { CHAT_PRESENCE_LIMIT } from '../shared/chatPresence';
import { sanitizeChatInbox } from '../shared/chatInbox';
import { ENTITY_ID_PATTERN, SINGLETON_ID } from '../shared/collections';
import { departmentsOf } from '../shared/departments';
import { requireAuth } from './auth';
import type { NewsroomDatabase } from './db';
import { requireModule } from './moduleAccess';

export function chatSearchRouter(db: NewsroomDatabase, error: (status: number, message: string) => Error) {
  const router = Router();
  router.get('/search', requireAuth, requireModule('messaging'), (req, res) => {
    const auth = req.auth!;
    if (assignedWorkOnly(auth.can)) throw error(403, 'المراسلات غير متاحة لهذا الحساب');
    const rawChannel = String(req.query.channel ?? '');
    const across = req.query.scope === 'all' && !rawChannel;
    const channel = parseChannel(across ? 'general' : rawChannel, departmentsOf(db.getRow('settings', SINGLETON_ID)?.d));
    const query = String(req.query.q ?? '').trim();
    const kind = String(req.query.kind ?? 'all') as ChatSearchKind;
    const timestamp = String(req.query.before ?? '9999-12-31T23:59:59.999Z');
    const id = String(req.query.beforeId ?? '');
    const clock = new Date(timestamp);
    if (!channel || query.length > 200 || !CHAT_SEARCH_KINDS.includes(kind) ||
      !Number.isFinite(clock.getTime()) || clock.toISOString() !== timestamp || !/^[A-Za-z0-9_.:-]{0,128}$/.test(id)) {
      throw error(400, 'طلب بحث غير صالح');
    }
    res.setHeader('Cache-Control', 'private, no-store');
    if ((kind === 'all' && !query) || (channel.kind === 'dm' && !channel.userIds.includes(auth.user.id))) {
      res.json({ messages: [] });
      return;
    }
    const scanLimit = 240;
    const pageSize = 25;
    const rows = db.chatSearchRows(across ? { reader: auth.user.id } : messageChannelVariants(rawChannel), { timestamp, id }, scanLimit,
      channel.kind === 'group' ? auth.user.id : undefined);
    const messages: ChatSearchPage['messages'] = [];
    let cursor: ChatSearchPage['next'];
    for (const message of rows) {
      if (!canReadMessage(message, auth.user.id)) continue;
      if (message.timestamp) cursor = { timestamp: message.timestamp, id: message.id };
      if (chatSearchMatches(message, query, kind)) messages.push(message);
      if (messages.length === pageSize) break;
    }
    res.json({ messages, next: rows.length === scanLimit || messages.length === pageSize ? cursor : undefined });
  });
  router.get('/saved', requireAuth, requireModule('messaging'), (req, res) => {
    const auth = req.auth!;
    if (assignedWorkOnly(auth.can)) throw error(403, 'المراسلات غير متاحة لهذا الحساب');
    const query = String(req.query.q ?? '').trim();
    const kind = String(req.query.kind ?? 'all') as ChatSearchKind;
    const beforeId = String(req.query.beforeId ?? '');
    if (query.length > 200 || !CHAT_SEARCH_KINDS.includes(kind) || (beforeId && !ENTITY_ID_PATTERN.test(beforeId))) {
      throw error(400, 'طلب بحث غير صالح');
    }
    const saved = sanitizeChatInbox(db.getRow('workspacePrefs', auth.user.id)?.d?.chatInbox).saved ?? [];
    const cursorIdx = beforeId ? saved.indexOf(beforeId) : -1;
    const remaining = beforeId ? (cursorIdx === -1 ? [] : saved.slice(cursorIdx + 1)) : saved;
    const rows = db.chatRowsByIds(remaining);
    const messages = remaining.flatMap(id => {
      const message = rows.get(id);
      return message && canReadMessage(message, auth.user.id) && chatSearchMatches(message, query, kind) ? [message] : [];
    });
    const page = messages.slice(0, 25);
    const last = page.at(-1);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ messages: page, next: messages.length > page.length && last ? { id: last.id, timestamp: last.timestamp || '1970-01-01T00:00:00.000Z' } : undefined });
  });
  router.post('/presence/heartbeat', requireAuth, requireModule('messaging'), (req, res) => {
    const auth = req.auth!;
    if (assignedWorkOnly(auth.can)) throw error(403, 'المراسلات غير متاحة لهذا الحساب');
    if (db.getRow('workspacePrefs', auth.user.id)?.d?.chatInbox?.sharePresence !== false) {
      db.touchChatPresence(auth.user.id);
      db.touchSession(auth.sessionId);
    }
    res.sendStatus(204);
  });

  router.get('/presence', requireAuth, requireModule('messaging'), (req, res) => {
    const auth = req.auth!;
    if (assignedWorkOnly(auth.can)) throw error(403, 'المراسلات غير متاحة لهذا الحساب');
    const ids = [...new Set(String(req.query.users ?? '').split(',').filter(Boolean))];
    if (ids.length > CHAT_PRESENCE_LIMIT || ids.some(id => !ENTITY_ID_PATTERN.test(id))) throw error(400, 'طلب حالة اتصال غير صالح');
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(db.chatPresence(ids));
  });
  return router;
}

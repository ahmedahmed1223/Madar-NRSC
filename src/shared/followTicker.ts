import type { AppNotification, WireItem } from '../types';
import type { AnnouncementRecord } from './announcements';
import { ENTITY_ID_PATTERN } from './collections';
import { notificationInboxPath } from './notificationInbox';

export interface TickerPreferences {
  enabled: boolean;
  breaking: boolean;
  focus: boolean;
  notices: boolean;
  automations: boolean;
  sources: boolean;
  limit: number;
  seconds: number;
  mutedSources: string[];
}

export const defaultTickerPreferences: TickerPreferences = {
  enabled: true, breaking: true, focus: true, notices: true, automations: true, sources: true,
  limit: 5, seconds: 8, mutedSources: [],
};

export function parseTickerPreferences(raw: unknown): TickerPreferences {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Partial<TickerPreferences> : {};
  const prefs = { ...defaultTickerPreferences, mutedSources: [] as string[] };
  for (const key of ['enabled', 'breaking', 'focus', 'notices', 'automations', 'sources'] as const) {
    if (typeof value[key] === 'boolean') prefs[key] = value[key];
  }
  if (typeof value.limit === 'number' && [1, 3, 5, 10].includes(value.limit)) prefs.limit = value.limit;
  if (typeof value.seconds === 'number' && [4, 8, 15, 30].includes(value.seconds)) prefs.seconds = value.seconds;
  if (Array.isArray(value.mutedSources)) {
    prefs.mutedSources = [...new Set(value.mutedSources.filter(id => typeof id === 'string' && ENTITY_ID_PATTERN.test(id)))];
  }
  return prefs;
}

export type TickerEntry = {
  key: string;
  kind: 'breaking' | 'notice' | 'automation' | 'source' | 'focus';
  label: string;
  text: string;
  link: string;
  position: number;
  publishedAt?: number;
  count: number;
};

export function tickerSourceId(wire: WireItem): string {
  return wire.manual && wire.observedSourceId ? wire.observedSourceId : wire.sourceId;
}

type Pending = Omit<TickerEntry, 'position' | 'count'>;
type ActiveRow = { id: string; deletedAt?: string | null; archivedAt?: string | null; expiresAt?: string; isActive?: boolean };
const active = (row: ActiveRow, now: number) => !!row.id && !row.deletedAt && !row.archivedAt &&
  row.isActive !== false && (!row.expiresAt || Date.parse(row.expiresAt) > now);

/** Only already-visible records enter the queue. Never use wire URLs, message bodies or announcement HTML here. */
export function tickerItems({ items, wires, notices, userId, preferences, announcements, focuses, now = Date.now() }: {
  focuses?: { id: string; title: string }[];
  items: { id: string; title: string; newsId?: string }[];
  wires: WireItem[];
  notices: AppNotification[];
  userId: string;
  preferences: TickerPreferences;
  announcements?: AnnouncementRecord[];
  now?: number;
}): TickerEntry[] {
  if (!preferences.enabled || !userId) return [];
  const entries: TickerEntry[] = [];
  const seen = new Set<string>();
  const append = (group: Pending[]) => {
    const visible = group.filter(item => {
      if (!item.text.trim() || seen.has(item.key)) return false;
      seen.add(item.key);
      return true;
    });
    visible.forEach((item, i) => entries.push({ ...item, position: i + 1, count: visible.length }));
  };
  if (preferences.breaking) {
    append(items.filter(item => active(item, now)).map(item => ({
      key: 'breaking:' + item.id, kind: 'breaking', label: 'عاجل', text: item.title,
      link: '/news/' + encodeURIComponent(item.newsId || item.id),
    })));
  }

  const alerts: { at: number; item: Pending }[] = [];
  if (preferences.notices && announcements) {
    for (const row of announcements) {
      const recipient = row.isRecipient ?? (row.authorId !== userId && (!row.audience || row.audience.kind === 'all'));
      const at = Date.parse(row.createdAt);
      if (!recipient || row.acknowledgedAt || !active(row, now) || !(at <= now)) continue;
      alerts.push({ at, item: { key: 'announcement:' + row.id, publishedAt: at, kind: 'notice', label: 'تعميم', text: row.title, link: '/announcements/' + encodeURIComponent(row.id) } });
    }
  }
  for (const row of notices) {
    if (row.resolvedAt || row.isRead !== false || (row.userId !== userId && row.userId !== 'all') || !active(row, now)) continue;
    const automation = row.id.startsWith('follow-');
    if (automation ? !preferences.automations : !preferences.notices) continue;
    const arrival = row.linkUrl?.startsWith('/media/storage/');
    const fallbackAnnouncement = announcements === undefined && row.linkUrl === '/announcements';
    if (!automation && !arrival && !fallbackAnnouncement) continue;
    const at = Date.parse(row.createdAt);
    if (!(at <= now)) continue;
    const link = notificationInboxPath(row.linkUrl, () => true);
    if (!link) continue;
    alerts.push({ at, item: {
      key: 'notification:' + row.id, publishedAt: at, kind: automation ? 'automation' : 'notice',
      label: automation ? 'متابعة آلية' : arrival ? 'مواد جديدة' : 'تعميم', text: row.title, link,
    } });
  }
  append(alerts.sort((a, b) => b.at - a.at).map(alert => alert.item));
  if (preferences.focus && focuses) {
    append(focuses.map(row => ({
      key: 'focus:' + row.id, kind: 'focus', label: 'محدّد', text: row.title,
      link: '/work-focus/' + encodeURIComponent(row.id),
    })));
  }
  if (!preferences.sources) return entries;

  const muted = new Set(preferences.mutedSources);
  const groups = new Map<string, Pending[]>();
  // Sorting first makes the source with the newest post lead, and keeps each source newest-first.
  const recent = wires.filter(wire => active(wire, now) && !muted.has(tickerSourceId(wire)) && wire.title.trim())
    .map(wire => ({ wire, at: Date.parse(wire.publishedAt) || Date.parse(wire.fetchedAt) }))
    .filter(item => item.at <= now).sort((a, b) => b.at - a.at);
  for (const { wire, at } of recent) {
    const sourceId = tickerSourceId(wire);
    if (!sourceId) continue;
    const group = groups.get(sourceId) ?? [];
    const key = 'wire:' + wire.id;
    if (group.length >= preferences.limit || group.some(entry => entry.key === key)) continue;
    group.push({ key, publishedAt: at, kind: 'source', label: wire.sourceName, text: wire.title, link: '/wires/' + encodeURIComponent(wire.id) });
    groups.set(sourceId, group);
  }
  for (const group of groups.values()) append(group);
  return entries;
}

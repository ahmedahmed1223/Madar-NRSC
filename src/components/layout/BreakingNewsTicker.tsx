import { useEffect, useMemo, useState } from 'react';
import { useCollection } from '../../hooks/useCollection';
import { apiService } from '../../services/api';
import { apiFetch } from '../../services/http';
import { notify } from '../../services/notify';
import { RbacService } from '../../services/rbacService';
import type { AnnouncementRecord } from '../../shared/announcements';
import { parseTickerPreferences, tickerItems, tickerSourceId, type TickerPreferences } from '../../shared/followTicker';
import { isNotificationSnoozed, notificationInboxPath, readNotificationSnoozes } from '../../shared/notificationInbox';
import type { NewsSource, User, WireItem } from '../../types';
import { AnnouncementAlertHost } from '../announcements/AnnouncementAlertHost';
import { FollowTickerSettings } from './FollowTickerSettings';
import { TickerStrip } from './TickerStrip';

interface Props {
  account: User;
  folded?: boolean;
  onFold?: () => void;
  database: string | null;
  items: {id: string; newsId: string; title: string}[];
  sources: NewsSource[];
  wires: WireItem[];
  hidden: boolean;
  onAir: boolean;
  readingDetail: boolean;
  settingsOpen: boolean;
  setSettingsOpen: (open: boolean) => void;
  onManageSources: () => void;
  onOpen: (path: string) => void;
}

function stored(key: string) {
  try { return parseTickerPreferences(JSON.parse(localStorage.getItem(key) ?? 'null')); }
  catch { return parseTickerPreferences(null); }
}

export function BreakingNewsTicker(props: Props) {
  const { account, database, settingsOpen, setSettingsOpen, wires, sources, items, hidden } = props;
  const storageKey = 'madar-ticker-v1:' + JSON.stringify([database, account.id]);
  const [preferences, setPreferences] = useState(() => stored(storageKey));
  const [announcements, setAnnouncements] = useState<AnnouncementRecord[]>([]);
  const [now, setNow] = useState(Date.now);
  const notifications = useCollection(['notifications'], () => apiService.getMyNotifications());
  const can = (screen: string) => RbacService.canOpenScreen(account, screen);
  const canWires = can('wires');
  const allowNotices = can('announcements');
  const visible = !hidden && preferences.enabled;
  const showFocus = visible && preferences.focus && can('work-focus');
  const [focuses, setFocuses] = useState<{ id: string; title: string }[]>([]);
  useEffect(() => {
    if (!showFocus) { setFocuses([]); return; }
    let request: AbortController | undefined;
    const refresh = async () => {
      request?.abort();
      if (document.hidden) return;
      const current = request = new AbortController();
      try {
        const result = await apiFetch<{ items: typeof focuses }>('/api/v1/work-focus?view=ticker',
          { cache: 'no-store', signal: current.signal });
        if (!current.signal.aborted) setFocuses(result.items);
      } catch {
        if (!current.signal.aborted) setFocuses([]);
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 60000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      request?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [showFocus, database, account.id, account.stationId, account.departmentId, account.role]);
  useEffect(() => {
    if (!visible) return;
    const update = () => { if (!document.hidden) setNow(Date.now()); };
    const timer = window.setInterval(update, 15000);
    document.addEventListener('visibilitychange', update);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', update); };
  }, [visible]);

  const sourceChoices = useMemo(() => {
    if (!settingsOpen || !canWires) return [];
    const names = new Map(wires.map(wire => [tickerSourceId(wire), wire.sourceName]));
    for (const source of sources) names.set(source.id, source.name);
    return [...names].map(([id, name]) => ({ id, name })).sort((a,b) => a.name.localeCompare(b.name, 'ar'));
  }, [sources, wires, settingsOpen, canWires]);

  const entries = useMemo(() => {
    if (!visible) return [];
    const time = Math.max(now, Date.now());
    let snoozed = {};
    try { snoozed = readNotificationSnoozes(localStorage, account.id, time); } catch { /* private browsing */ }
    const access = new Map<string, boolean>();
    const permitted = (screen: string) => {
      if (!access.has(screen)) access.set(screen, RbacService.canOpenScreen(account, screen));
      return access.get(screen)!;
    };
    return tickerItems({ userId: account.id, preferences, now: time, items, wires: canWires ? wires : [],
      announcements: allowNotices ? announcements : [],
      focuses: showFocus ? focuses : [],
      notices: notifications.filter(item => !isNotificationSnoozed(item, snoozed, time)
        && !!notificationInboxPath(item.linkUrl, permitted)),
    }).filter(item => !!notificationInboxPath(item.link, permitted));
  }, [visible, preferences, account, items, wires, canWires, announcements, allowNotices, notifications, now, showFocus, focuses]);

  const close = () => setSettingsOpen(false);
  const persist = (next: TickerPreferences) => {
    setPreferences(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); }
    catch { notify({ type: 'warning', message: 'تسري اختيارات الشريط حتى إغلاق هذه الصفحة فقط.' }); }
  };
  return <>
    <AnnouncementAlertHost currentUser={account} onAir={props.onAir} readingDetail={props.readingDetail} onRecords={setAnnouncements} />
    {!props.folded && entries.length > 0 && <TickerStrip onFold={props.onFold} entries={entries} seconds={preferences.seconds}
      suspended={settingsOpen} onSettings={() => setSettingsOpen(true)}
      onOpen={path => { if (notificationInboxPath(path, can)) props.onOpen(path); }} />}
    {settingsOpen && <FollowTickerSettings value={preferences} sources={sourceChoices}
      onSave={next => { persist(next); close(); }} onClose={close}
      onLimitChange={limit => persist({ ...preferences, limit })}
      onManageNotices={allowNotices ? () => { close(); props.onOpen('/announcements'); } : undefined}
      onManageSources={can('settings') && RbacService.hasPermission(account, 'system.settings')
        ? () => { close(); props.onManageSources(); } : undefined} />}
  </>;
}

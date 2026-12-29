import { useEffect, useMemo, useState } from 'react';
import { useCollection } from '../../hooks/useCollection';
import { apiService } from '../../services/api';
import { notify } from '../../services/notify';
import { RbacService } from '../../services/rbacService';
import { canOpenDestination } from '../../services/navigationAccess';
import type { AnnouncementRecord } from '../../shared/announcements';
import { parseTickerPreferences, tickerItems, tickerSourceId, type TickerPreferences } from '../../shared/followTicker';
import { isNotificationSnoozed, notificationInboxPath, readNotificationSnoozes } from '../../shared/notificationInbox';
import type { NewsSource, User, WireItem } from '../../types';
import { AnnouncementAlertHost } from '../announcements/AnnouncementAlertHost';
import { FollowTickerSettings } from './FollowTickerSettings';
import { watchTickerFocus, type TickerFocus } from './tickerFocus';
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
  const visible = !hidden && !props.folded && preferences.enabled;
  const readNotifications = visible && (preferences.notices || preferences.automations);
  const notifications = useCollection(readNotifications ? ['notifications'] : [],
    () => readNotifications ? apiService.getMyNotifications() : []);
  const can = (screen: string) => canOpenDestination(account, screen);
  const canWires = can('wires');
  const allowNotices = can('announcements');
  const showFocus = visible && preferences.focus && can('work-focus');
  // These collections can change effective station and department access even
  // when the user id, primary role and station stay the same.
  const authority = useCollection(showFocus ? ['users', 'roles', 'settings'] : [], () => ({}));
  const scopeKey = showFocus ? JSON.stringify([database, account.id, account.stationId, account.departmentId,
    account.role, account.managedStationIds, account.managedGroupIds, account.stationScopeIds]) : null;
  const scope = useMemo(() => scopeKey ? { scopeKey, authority } : null, [scopeKey, authority]);
  const [focus, setFocus] = useState<{ scope: NonNullable<typeof scope>; items: TickerFocus[] }>();
  useEffect(() => {
    if (!scope) { setFocus(undefined); return; }
    return watchTickerFocus(items => setFocus({ scope, items }));
  }, [scope]);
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
      if (!access.has(screen)) access.set(screen, canOpenDestination(account, screen));
      return access.get(screen)!;
    };
    return tickerItems({ userId: account.id, preferences, now: time, items, wires: canWires ? wires : [],
      announcements: allowNotices ? announcements : [],
      focuses: focus?.scope === scope ? focus.items : [],
      notices: notifications.filter(item => !isNotificationSnoozed(item, snoozed, time)
        && !!notificationInboxPath(item.linkUrl, permitted)),
    }).filter(item => !!notificationInboxPath(item.link, permitted));
  }, [visible, preferences, account, items, wires, canWires, announcements, allowNotices, notifications, now, scope, focus]);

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

import { useEffect, useState } from 'react';
import { PersonalRosterPanel, useRosterPeriod, type PersonalRosterDisplay } from '../components/roster/PersonalRosterPanel';
import { useLiveData } from '../hooks/useLiveData';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { apiService } from '../services/api';
import { dataStore } from '../services/dataStore';
import { ApiError } from '../services/http';
import { hasVaultSession, offlineWorkLogProtection, unlockOfflineWorkLog, type OfflineWorkLogVault } from '../services/offlineWorkLog';
import { fetchMyRoster, readSavedMyRoster, refreshSavedMyRoster } from '../services/personalRosterCache';
import { stationTimeZone } from '../shared/dates';
import type { RosterDateRange } from '../shared/personalRosterCache';
import type { User } from '../types';

type ScopedRoster = { key: string; result: PersonalRosterDisplay };
const offlineError = 'تعذّرت قراءة جدول الدوام من مساحة العمل على الجهاز. أعد فتحها أو اتصل بالشبكة.';

async function cachedResult(vault: OfflineWorkLogVault | undefined, range: RosterDateRange): Promise<PersonalRosterDisplay> {
  if (!vault) return { shifts: [], cached: true, missing: [range] };
  return { ...await readSavedMyRoster(vault, range), cached: true };
}

export function OfflineMyRosterView({ vault, revision }: { vault: OfflineWorkLogVault; revision?: number }) {
  const zone = vault.profile.timeZone;
  const calendar = useRosterPeriod(zone);
  const { from, to } = calendar.range;
  const scope = `${vault.profile.userId}:${vault.profile.dbId}:${from}:${to}`;
  const [snapshot, setSnapshot] = useState<ScopedRoster>();
  useEffect(() => {
    let active = true;
    void cachedResult(vault, { from, to }).then(result => {
      if (active) setSnapshot({ key: scope, result });
    }).catch(() => {
      if (active) setSnapshot({ key: scope, result: { shifts: [], error: offlineError } });
    });
    return () => { active = false; };
  }, [vault, revision, from, to, scope]);

  const result = hasVaultSession(vault) && snapshot?.key === scope ? snapshot.result : undefined;
  return <PersonalRosterPanel calendar={calendar} zone={zone} result={result} embedded />;
}

export function MyRosterView({ currentUser }: { currentUser: User }) {
  useLiveData(['settings']);
  const zone = stationTimeZone(apiService.getSettings().defaultTimezone) ?? 'UTC';
  const calendar = useRosterPeriod(zone);
  const { from, to } = calendar.range;
  const { isOnline } = useOnlineStatus();
  const userId = currentUser.id;
  const [snapshot, setSnapshot] = useState<ScopedRoster>();
  const [boundVault, setVault] = useState<OfflineWorkLogVault>();
  const [refresh, setRefresh] = useState(0);
  const vault = boundVault?.profile.userId === userId && hasVaultSession(boundVault) ? boundVault : undefined;
  const scope = `${userId}:${from}:${to}:${isOnline}`;

  useEffect(() => {
    let active = true;
    void offlineWorkLogProtection().then(async saved => {
      if (saved?.mode !== 'device' || !saved.canOpenOffline) return;
      const binding = await unlockOfflineWorkLog('', userId);
      if (active) setVault(binding);
    }).catch(() => { /* The live roster remains available without a prepared workspace. */ });
    return () => { active = false; };
  }, [userId]);

  useEffect(() => {
    if (!isOnline || !vault) return;
    const controller = new AbortController();
    void refreshSavedMyRoster(vault, controller.signal).catch(() => { /* The live request reports failures independently. */ });
    return () => controller.abort();
  }, [isOnline, vault, refresh]);

  useEffect(() => {
    const controller = new AbortController();
    const storeResult = (result: PersonalRosterDisplay) => {
      if (!controller.signal.aborted) setSnapshot({ key: scope, result });
    };
    const reportOffline = () => cachedResult(vault, { from, to })
      .then(storeResult).catch(() => storeResult({ shifts: [], error: offlineError }));

    if (!isOnline) void reportOffline();
    else void fetchMyRoster({ from, to }, userId, controller.signal).then(storeResult).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      if (error instanceof TypeError || error instanceof ApiError && error.status >= 500
        || error instanceof DOMException && error.name === 'TimeoutError') {
        void reportOffline();
      } else {
        storeResult({ shifts: [], error: error instanceof Error ? error.message : 'تعذّر تحميل جدول الدوام.' });
      }
    });
    return () => controller.abort();
  }, [isOnline, from, to, scope, refresh, userId, vault]);

  useEffect(() => {
    const reload = () => setRefresh(value => value + 1);
    const unsubscribe = dataStore.subscribe(event => {
      if (event.type === 'data-changed' && event.collections.some(key => key === 'roster' || key === 'rosterPlans')) reload();
    });
    window.addEventListener('focus', reload);
    return () => { unsubscribe(); window.removeEventListener('focus', reload); };
  }, []);

  const current = snapshot?.key === scope ? snapshot.result : undefined;
  return <PersonalRosterPanel calendar={calendar} zone={zone} result={current}
    retry={isOnline ? () => { setSnapshot(undefined); setRefresh(value => value + 1); } : undefined} />;
}

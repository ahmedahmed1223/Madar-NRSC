import { RosterLeavePanel, useRosterLeaves, useRosterAvailability } from '../components/roster/RosterLeavePanel';
import { useEffect, useState } from 'react';
import { PersonalRosterPanel, useRosterPeriod, type PersonalRosterDisplay } from '../components/roster/PersonalRosterPanel';
import { useLiveData } from '../hooks/useLiveData';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { apiService } from '../services/api';
import { dataStore } from '../services/dataStore';
import { ApiError, apiFetch } from '../services/http';
import { hasVaultSession, offlineWorkLogProtection, unlockOfflineWorkLog, type OfflineWorkLogVault } from '../services/offlineWorkLog';
import { fetchMyRoster, readSavedMyRoster, refreshSavedMyRoster } from '../services/personalRosterCache';
import { addDaysIso, stationTimeZone } from '../shared/dates';
import type { RosterDateRange, RosterReview } from '../shared/personalRosterCache';
import type { User } from '../types';

type ScopedRoster = { key: string; result: PersonalRosterDisplay & { review?: RosterReview } };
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
  const leaveQuery = useRosterLeaves(userId, from, to, undefined, isOnline);
  const availability = useRosterAvailability(userId,from,addDaysIso(to,1),isOnline);
  const [snapshot, setSnapshot] = useState<ScopedRoster>();
  const [boundVault, setVault] = useState<OfflineWorkLogVault>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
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
    else void fetchMyRoster({ from, to }, userId, controller.signal).then(result => {
      storeResult(result);
      if (result.review && !result.review.changes.length && !controller.signal.aborted) {
        void apiFetch('/api/v1/my-roster', { method: 'POST', signal: controller.signal,
          json: { from, to, revision: result.review.revision, baseline: true } }).catch(() => {});
      }
    }).catch((error: unknown) => {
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
  const review = current?.review;
  return <>
    {isOnline && review && !!review.changes.length && <section className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm">
      <h2 className="font-bold">تغييرات الدوام منذ آخر اطلاع</h2>
      {review.changes.map(change => <div className="my-3" key={change.date}>
        <bdi>{change.date}</bdi><p>سابقًا · {change.before}</p><p>الآن · {change.after}</p>
      </div>)}
      <button type="button" className="min-h-11 rounded-lg border border-amber-600 px-3 font-semibold" disabled={saving} onClick={async () => {
        setSaving(true); setError('');
        try {
          await apiFetch('/api/v1/my-roster', { method: 'POST', json: { from, to, revision: review.revision } });
          setSnapshot(undefined); setRefresh(value => value + 1);
        } catch (failure) { setError(failure instanceof Error ? failure.message : 'تعذّر تسجيل الاطلاع'); }
        finally { setSaving(false); }
      }}>اطّلعت على تغييرات الدوام</button>
      {error && <p role="alert">{error} <button type="button" onClick={() => { setError(''); setRefresh(value => value + 1); }}>تحديث الجدول</button></p>}
    </section>}
    <PersonalRosterPanel calendar={calendar} zone={zone} result={current} approvedLeaves={availability.rows.filter(row=>row.userId===userId)}
      retry={isOnline ? () => { setSnapshot(undefined); setRefresh(value => value + 1); } : undefined} />
    <RosterLeavePanel query={leaveQuery} today={calendar.today} onChanged={availability.refresh} />
  </>;
}

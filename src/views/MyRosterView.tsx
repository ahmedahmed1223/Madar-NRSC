import { RosterAdjustmentPanel } from '../components/roster/RosterAdjustmentPanel';
import { RosterCenterPanel } from '../components/roster/RosterCenterPanel';
import type { RosterCenterResponse } from '../shared/rosterCenter';
import { departmentIdOf, departmentsOf } from '../shared/departments';
import { stationsOf } from '../shared/stations';
import { confirmUnsavedDiscard } from '../hooks/useUnsavedChangesGuard';
import { PersonalRosterSwapPanel } from '../components/roster/RosterSwapPanel';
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
import type { PersonalRosterShift, RosterDateRange, RosterReview } from '../shared/personalRosterCache';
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

/** Only a server-confirmed department delegate sees this extra entry point. */
function DelegateRosterCenter({ currentUser, zone, today, online }: { currentUser: User; zone: string; today: string; online: boolean }) {
  const settings = apiService.getSettings();
  const departments = departmentsOf(settings);
  const department = departments.find(item => item.id === departmentIdOf(currentUser, departments));
  const station = stationsOf(settings).find(item => item.id === currentUser.stationId);
  const [scope, setScope] = useState('');
  const [open, setOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const key = `${currentUser.id}:${department?.id}:${station?.id}`;
  useEffect(() => {
    if (!online || !department || !station) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ stationId: station.id, departmentId: department.id, from: today, to: today });
    void apiFetch<RosterCenterResponse>('/api/v1/roster-center?' + query, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setScope(!result.canManagePolicy && result.policy.delegateUserIds.includes(currentUser.id) ? key : '');
    }).catch(() => { if (!controller.signal.aborted) setScope(''); });
    return () => controller.abort();
  }, [key, department?.id, station?.id, today, online, currentUser.id]);
  return scope === key && department && station ? <section className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-4" aria-label="تفويض مركز الدوام">
    <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="font-bold">تفويض تخطيط دوام القسم</h2><p className="text-sm text-slate-600">يمكن إعداد المسودات ضمن التفويض، والنشر بيد المدير.</p></div><button className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold" type="button" aria-expanded={open} onClick={async () => { if (!open || await confirmUnsavedDiscard(dirty)) setOpen(!open); }}>{open ? 'إغلاق المركز' : 'فتح مركز الدوام'}</button></div>
    {open && <RosterCenterPanel key={key} departmentId={department.id} departmentName={department.name} stations={[station]} preferredStationId={station.id} zone={zone} viewerId={currentUser.id} onDirtyChange={setDirty} />}
  </section> : null;
}

export function MyRosterView({ currentUser }: { currentUser: User }) {
  useLiveData(['settings']);
  const zone = stationTimeZone(apiService.getSettings().defaultTimezone) ?? 'UTC';
  const calendar = useRosterPeriod(zone);
  const { from, to } = calendar.range;
  const { isOnline } = useOnlineStatus();
  const userId = currentUser.id;
  const leaveQuery = useRosterLeaves(userId, from, to, undefined, isOnline);
  const inCurrentPeriod = from <= calendar.today && calendar.today <= to;
  const overviewFrom = addDaysIso(calendar.today, -1);
  const overviewTo = addDaysIso(calendar.today, 7);
  const availability = useRosterAvailability(userId, inCurrentPeriod && overviewFrom < from ? overviewFrom : from,
    addDaysIso(inCurrentPeriod && overviewTo > to ? overviewTo : to, 1), isOnline);
  const [selectedLeave, requestLeave] = useState<{ shift: PersonalRosterShift }>();
  const [selectedSwap, requestSwap] = useState<{ shift: PersonalRosterShift }>();
  const [outlook, setOutlook] = useState<{key:string; shifts:PersonalRosterShift[]}>();
  const [snapshot, setSnapshot] = useState<ScopedRoster>();
  const [boundVault, setVault] = useState<OfflineWorkLogVault>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const vault = boundVault?.profile.userId === userId && hasVaultSession(boundVault) ? boundVault : undefined;
  const scope = `${userId}:${from}:${to}:${isOnline}`;
  const overviewKey = userId + ':' + overviewFrom;
  const extend = inCurrentPeriod && (overviewFrom < from || overviewTo > to);
  useEffect(() => {
    if (!isOnline || !extend) return;
    const controller = new AbortController();
    void fetchMyRoster({ from: overviewFrom, to: overviewTo }, userId, controller.signal)
      .then(({ shifts }) => { if (!controller.signal.aborted) setOutlook({key: overviewKey, shifts}); })
      .catch(() => { if (!controller.signal.aborted) setOutlook(undefined); });
    return () => controller.abort();
  }, [isOnline, extend, overviewKey, overviewFrom, overviewTo, userId, refresh]);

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
  const actionable = isOnline && current && !current.cached && !current.error;
  const overview = !actionable || !inCurrentPeriod ? undefined : extend
    ? outlook?.key === overviewKey ? outlook.shifts : undefined
    : current.shifts.filter(item => item.date >= overviewFrom && item.date <= overviewTo);
  const pendingOffers = leaveQuery.offers.filter(o => o.status === 'PENDING').length;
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
      overview={overview} availability={actionable ? availability : undefined}
      requests={<button type="button" className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-bold text-blue-800" onClick={() => {
        const panel = document.getElementById('my-leaves');
        panel?.focus(); panel?.scrollIntoView({block:'start'});
      }}>{pendingOffers ? 'طلبات تغطية بانتظاري · ' + pendingOffers : 'الإجازات والتغطية'}</button>}
      onAction={actionable ? (shift, kind) => kind === 'swap' ? requestSwap({shift}) : requestLeave({shift}) : undefined}
      retry={isOnline ? () => { setSnapshot(undefined); setRefresh(value => value + 1); } : undefined} />
    <DelegateRosterCenter currentUser={currentUser} zone={zone} today={calendar.today} online={isOnline} />
    <RosterAdjustmentPanel key={'adjust:'+userId} userId={userId} from={from} to={to} online={isOnline}/>
    <PersonalRosterSwapPanel key={'swap:'+userId} requested={selectedSwap} userId={userId} from={from} to={to} online={isOnline} onChanged={() => setRefresh(value => value + 1)} />
    <RosterLeavePanel key={'leave:'+userId} query={leaveQuery} zone={zone} requested={selectedLeave} today={calendar.today}
      onShowDate={calendar.setDate} onChanged={availability.refresh} />
  </>;
}

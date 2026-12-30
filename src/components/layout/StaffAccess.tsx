import { createContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLiveData } from '../../hooks/useLiveData';
import { apiFetch } from '../../services/http';
import { dataStore } from '../../services/dataStore';
import { canOpenDestination } from '../../services/navigationAccess';
import { RbacService } from '../../services/rbacService';
import type { User } from '../../types';

// Only a navigation hint. Each directory, coverage and detail query rechecks its own scope.
export const StaffAccess = createContext<{ allowed: boolean | 'checking' | 'unavailable'; retry?: () => void }>({ allowed: false });

export function StaffAccessProvider({ actor, children, reportsOpen }: { actor: User; reportsOpen: boolean; children: ReactNode }) {
  const revision = useLiveData(['users', 'roles', 'settings']);
  const entry = dataStore.workspaceEntryScope(actor.id);
  const eligible = entry && canOpenDestination(actor, 'reports') && RbacService.canUseModule(actor, 'planning') &&
    (RbacService.hasPermission(actor, 'reports.view_admin') || RbacService.hasPermission(actor, 'reports.export'));
  const key = eligible ? JSON.stringify([entry, actor.id, actor.stationId, actor.departmentId, revision]) : '';
  const [result, setResult] = useState<{ key: string; allowed: boolean | 'unavailable' }>();
  const [attempt, retry] = useState(0);
  // A failed hint can be retried when opening Reports, without rechecking every route.
  const failed = result?.allowed === 'unavailable';
  useEffect(() => {
    if (reportsOpen && failed) retry(n => n + 1);
  }, [reportsOpen, failed]);
  useEffect(() => {
    if (!key) { setResult(undefined); return; }
    let controller: AbortController | undefined;
    const check = () => {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      void apiFetch<{data:{available:boolean}}>('/api/v1/reports/availability?check=1', { cache: 'no-store', signal })
        .then(({data}) => { if (!signal.aborted) setResult({ key, allowed: data.available }); })
        .catch(() => { if (!signal.aborted) setResult({ key, allowed: 'unavailable' }); });
    };
    check();
    window.addEventListener('online', check);
    return () => { controller?.abort(); window.removeEventListener('online', check); };
  }, [key, attempt]);
  const allowed = !key ? false : result?.key === key ? result.allowed : 'checking';
  const access = useMemo(() => ({ allowed, retry: () => retry(n => n + 1) }) as const, [allowed]);
  return <StaffAccess.Provider value={access}>
    {children}
  </StaffAccess.Provider>;
}

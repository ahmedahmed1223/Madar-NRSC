import { createHash } from 'node:crypto';
import { workLogWorkbook } from './workLogWorkbook';

// Rehearsal only. No HTTP handler, production read, or task mutation. All inputs
// below must come from trusted server-side projections, never the v1 wire body.
type Scope = { stationId: string; departmentId: string; employeeId: string; workDay: string };
type Eligible = Scope & { title: string; approvalId?: string };
type PartnerKey = { connectionId: string; itemId: string };
export interface AqRehearsalSnapshot {
  viewerId: string;
  canExport: boolean;
  allowed: readonly Scope[];
  madar: readonly (Eligible & { id: string })[];
  aq: readonly (Eligible & PartnerKey & { confirmedMappingId?: string })[];
  links: readonly (PartnerKey & { madarId: string; auditId: string })[];
}

const scopeKey = (row: Scope) => JSON.stringify([row.stationId, row.departmentId, row.employeeId, row.workDay]);
const partnerKey = (row: PartnerKey) => JSON.stringify([row.connectionId, row.itemId]);
const present = (value?: string) => typeof value === 'string' && value.trim().length > 0;
const conflict = () => new Error('aq_report_conflicting_evidence');

export function aqAchievementReport(snapshot: AqRehearsalSnapshot) {
  if (!present(snapshot.viewerId)) throw new Error('aq_report_unavailable');
  const allowed = new Set(snapshot.allowed.filter(scope =>
    [scope.stationId, scope.departmentId, scope.employeeId, scope.workDay].every(present)).map(scopeKey));
  const eligible = (row: Eligible) => allowed.has(scopeKey(row)) && present(row.approvalId);
  const madar = new Map<string, AqRehearsalSnapshot['madar'][number]>();
  const aq = new Map<string, AqRehearsalSnapshot['aq'][number]>();
  for (const row of snapshot.madar) {
    if (!eligible(row) || !present(row.id)) continue;
    const prior = madar.get(row.id);
    if (prior && (scopeKey(prior) !== scopeKey(row) || prior.title !== row.title || prior.approvalId !== row.approvalId)) throw conflict();
    madar.set(row.id, row);
  }
  for (const row of snapshot.aq) {
    if (!eligible(row) || !present(row.confirmedMappingId) || !present(row.connectionId) || !present(row.itemId)) continue;
    const prior = aq.get(partnerKey(row));
    if (prior && (scopeKey(prior) !== scopeKey(row) || prior.title !== row.title || prior.approvalId !== row.approvalId ||
        prior.confirmedMappingId !== row.confirmedMappingId)) throw conflict();
    aq.set(partnerKey(row), row);
  }
  const matches = new Map<string, string>();
  const linked = new Map<string, string>();
  for (const link of snapshot.links) {
    const key = partnerKey(link);
    const local = madar.get(link.madarId);
    const partner = aq.get(key);
    if (!local || !partner || !present(link.auditId)) continue;
    if (scopeKey(local) !== scopeKey(partner) ||
        (linked.has(key) && linked.get(key) !== local.id) ||
        (matches.has(local.id) && matches.get(local.id) !== key)) throw conflict();
    matches.set(local.id, key);
    linked.set(key, local.id);
  }

  const rows = [
    ...Array.from(madar.values(), row => ({ day: row.workDay, title: row.title, source: matches.has(row.id) ? 'مدار وAQ' : 'مدار' })),
    ...Array.from(aq).filter(([key]) => !linked.has(key)).map(([, row]) => ({ day: row.workDay, title: row.title, source: 'AQ' })),
  ];
  const totals = { madar: madar.size, aq: aq.size, shared: matches.size, total: rows.length };
  const revision = createHash('sha256').update(JSON.stringify([
    snapshot.viewerId, [...madar], [...aq], [...matches],
  ])).digest('hex');
  return { rows, totals, revision };
}

// Require the same visible snapshot immediately before and after asynchronous XLSX creation.
export async function exportAqAchievementReport(revision: string, authorize: () => AqRehearsalSnapshot | undefined) {
  function current() {
    const snapshot = authorize();
    if (snapshot?.canExport !== true) throw new Error('aq_report_unavailable');
    const report = aqAchievementReport(snapshot);
    if (report.revision !== revision) throw new Error('aq_report_changed');
    return report;
  }
  const { rows, totals } = current();
  const bytes = await workLogWorkbook([
    { title: 'المجاميع', rows: [
      ['مدار', 'AQ', 'المشترك المؤكد', 'الإجمالي دون تكرار'],
      [totals.madar, totals.aq, totals.shared, totals.total],
    ] },
    { title: 'الإنجازات المؤهلة', filter: true, rows: [
      ['يوم العمل', 'الإنجاز', 'المصدر'], ...rows.map(row => [row.day, row.title, row.source]),
    ] },
  ]);
  current();
  return bytes;
}

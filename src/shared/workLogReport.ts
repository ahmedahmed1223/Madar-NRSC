import { workLogExcelFields } from './workLogExcel';
import { addDaysIso } from './dates';
import type { WorkLogFieldValue, WorkLogSource } from './workLogBatch';
import type { WorkLogTemplate } from './workLogTemplates';

export type WorkLogReviewStatus = 'recorded' | 'pending' | 'approved' | 'returned';

export type WorkLogReportTemplate = {
  departmentId: string;
  id: string;
  title: string;
  fields: { id: string; label: string }[];
};

export type WorkLogReportDelivery = { completedAt: string; stepId?: string };

export interface WorkLogReportEntry {
  employeeId: string;
  departmentId: string;
  stationId?: string;
  /** Internal aggregation scope; preserve the original station in report details and filters. */
  countStationId?: string;
  workDate: string;
  templateId: string;
  status: WorkLogReviewStatus;
  source?: WorkLogSource;
  delivery?: WorkLogReportDelivery;
  templateSnapshot?: WorkLogTemplate;
  values?: Readonly<Record<string, WorkLogFieldValue>>;
  referenceLabels?: Readonly<Record<string, string>>;
  referenceListLabels?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export interface WorkLogReportFilter {
  from?: string;
  to?: string;
  employeeId?: string;
  departmentId?: string;
  stationId?: string;
  templateId?: string;
  sourceKind?: WorkLogSource['kind'];
}

function confirmed(entry: WorkLogReportEntry) {
  return entry.status === 'recorded' || entry.status === 'approved';
}

export function confirmedDeliveryKeys(rows: readonly WorkLogReportEntry[]) {
  const events = new Map<WorkLogReportEntry, string>();
  const byTask = new Map<string, Set<string>>();
  const manualByTask = new Map<string, WorkLogReportEntry[]>();
  const sourceKey = (entry: WorkLogReportEntry) => JSON.stringify([
    entry.employeeId, entry.departmentId, entry.countStationId ?? entry.stationId ?? null, entry.workDate, entry.source?.kind, entry.source?.id,
  ]);
  for (const row of rows) {
    if (!confirmed(row) || !row.source || !row.delivery?.completedAt) continue;
    const parent = sourceKey(row);
    const event = JSON.stringify([parent, row.delivery.stepId ?? null, row.delivery.completedAt]);
    events.set(row, event);
    if (row.source.kind === 'task') {
      const matches = byTask.get(parent) ?? new Set<string>();
      matches.add(event);
      byTask.set(parent, matches);
    }
  }
  for (const row of rows) {
    if (!confirmed(row) || row.delivery || row.source?.kind !== 'task') continue;
    if (!row.departmentId || !(row.countStationId ?? row.stationId)) continue;
    const key = sourceKey(row);
    const entries = manualByTask.get(key) ?? [];
    entries.push(row);
    manualByTask.set(key, entries);
  }
  // A shared task ID is enough only for an unambiguous 1:1 match in the same known scope.
  // A manual link to a production-card parent has no step ID and could be separate work.
  for (const [key, manual] of manualByTask) {
    const matches = byTask.get(key);
    if (manual.length === 1 && matches?.size === 1) events.set(manual[0], matches.values().next().value!);
  }
  return events;
}

function summarize(entries: readonly WorkLogReportEntry[], deliveryKeys: ReadonlyMap<WorkLogReportEntry, string>) {
  const counts = { recorded: 0, pending: 0, approved: 0, returned: 0 };
  const confirmedEvents = new Set<string>();
  let independent = 0;
  for (const entry of entries) {
    counts[entry.status]++;
    if (!confirmed(entry)) continue;
    const key = deliveryKeys.get(entry);
    if (key) confirmedEvents.add(key);
    else independent++;
  }
  return {
    total: entries.length,
    counted: independent + confirmedEvents.size,
    ...counts,
  };
}

export function workLogReportTotals(entries: readonly WorkLogReportEntry[], authorizedContext = entries) {
  return summarize(entries, confirmedDeliveryKeys(authorizedContext));
}

export function filterWorkLogReportEntries<T extends WorkLogReportEntry>(entries: readonly T[], filter: WorkLogReportFilter) {
  return entries.filter(entry =>
    (!filter.from || entry.workDate >= filter.from) &&
    (!filter.to || entry.workDate <= filter.to) &&
    (!filter.employeeId || entry.employeeId === filter.employeeId) &&
    (!filter.departmentId || entry.departmentId === filter.departmentId) &&
    (!filter.stationId || entry.stationId === filter.stationId) &&
    (!filter.templateId || entry.templateId === filter.templateId) &&
    (!filter.sourceKind || entry.source?.kind === filter.sourceKind),
  );
}

/** Pass only rows authorized for the requesting manager before grouping them. */
export function workLogReport(entries: readonly WorkLogReportEntry[], filter: WorkLogReportFilter, authorizedContext = entries) {
  const rows = filterWorkLogReportEntries(entries, filter);
  const deliveryKeys = confirmedDeliveryKeys(authorizedContext);
  const materials = new Map<string, number>();
  const movements = rows.map(row => {
    const key = row.source && JSON.stringify([row.countStationId ?? row.stationId, row.source.kind, row.source.id]);
    if (key && !materials.has(key)) materials.set(key, materials.size + 1);
    return { material: key ? materials.get(key) : undefined, employeeId: row.employeeId, departmentId: row.departmentId,
      workDate: row.workDate, templateId: row.templateId, status: row.status };
  });
  const group = (key: (row: WorkLogReportEntry) => string | undefined) => {
    const groups = new Map<string, WorkLogReportEntry[]>();
    for (const row of rows) {
      const id = key(row) ?? '';
      const existing = groups.get(id);
      if (existing) existing.push(row);
      else groups.set(id, [row]);
    }
    return [...groups].map(([id, records]) => ({ id, ...summarize(records, deliveryKeys) }));
  };
  return {
    totals: summarize(rows, deliveryKeys),
    movements, uniqueMaterials: materials.size,
    employees: group(row => row.employeeId),
    departments: group(row => row.departmentId),
    stations: group(row => row.stationId),
    types: group(row => row.templateId),
    days: group(row => row.workDate),
    weeks: group(row => {
      const day = new Date(row.workDate + 'T00:00:00Z').getUTCDay();
      return Number.isFinite(day) ? addDaysIso(row.workDate, -((day + 1) % 7)) : undefined;
    }),
    months: group(row => row.workDate.slice(0, 7)),
    sources: summarizeSources(rows, deliveryKeys),
    customFields: summarizeCustomFields(rows),
    excelFields: workLogExcelFields(rows),
  };
}


function summarizeSources(rows: readonly WorkLogReportEntry[], deliveryKeys: ReadonlyMap<WorkLogReportEntry, string>) {
  const groups = new Map<WorkLogSource['kind'] | 'manual', WorkLogReportEntry[]>();
  for (const row of rows) {
    const kind = row.source?.kind ?? 'manual';
    const group = groups.get(kind);
    if (group) group.push(row);
    else groups.set(kind, [row]);
  }
  return [...groups].map(([kind, entries]) => ({ kind, ...summarize(entries, deliveryKeys) }));
}

function summarizeCustomFields(rows: readonly WorkLogReportEntry[]) {
  const groups = new Map<string, {
    departmentId: string;
    templateId: string;
    fieldId: string;
    label: string;
    kind: WorkLogTemplate['fields'][number]['kind'];
    filled: number;
    numbers: Map<string, { count: number; sum: number }>;
    choices: Map<string, number>;
  }>();
  for (const row of rows) {
    if (row.status !== 'approved' && row.status !== 'recorded') continue;
    for (const field of row.templateSnapshot?.fields ?? []) {
      // Different departments and changed field definitions can carry different units.
      const key = JSON.stringify([row.departmentId, row.templateId, field.id, field.label, field.kind, field.options, field.referenceKind,
        field.durationFrom, field.durationTo]);
      let group = groups.get(key);
      if (!group) {
        group = { departmentId: row.departmentId, templateId: row.templateId, fieldId: field.id,
          label: field.label, kind: field.kind, filled: 0, numbers: new Map(), choices: new Map() };
        groups.set(key, group);
      }
      const value = row.values?.[field.id];
      if (value === undefined || (typeof value === 'string' && !value.trim()) ||
          (Array.isArray(value) && !value.length)) continue;
      group.filled++;
      if ((field.kind === 'number' || field.kind === 'duration') && typeof value === 'number' && Number.isFinite(value)) {
        const day = group.numbers.get(row.workDate) ?? { count: 0, sum: 0 };
        day.count++;
        day.sum += value;
        group.numbers.set(row.workDate, day);
      }
      const options = field.kind === 'checkbox' && typeof value === 'boolean'
        ? [value ? 'نعم' : 'لا']
        : field.kind === 'choice' || field.kind === 'multiChoice' || field.kind === 'date' || field.kind === 'tags'
          ? Array.isArray(value) ? [...new Set(value)] : typeof value === 'string' ? [value] : []
          : (field.kind === 'reference' || field.kind === 'attachment') && row.referenceLabels?.[field.id] ? [row.referenceLabels[field.id]]
            : field.kind === 'referenceList' ? [...new Set(Object.values(row.referenceListLabels?.[field.id] ?? {}))] : [];
      for (const option of options) group.choices.set(option, (group.choices.get(option) ?? 0) + 1);
    }
  }
  return [...groups].map(([groupId, { numbers, choices, ...field }]) => {
    const numericDays = [...numbers].sort(([a], [b]) => a.localeCompare(b)).map(([date, day]) => ({
      date, count: day.count, sum: day.sum, average: day.sum / day.count,
    }));
    const sum = numericDays.reduce((total, day) => total + day.sum, 0);
    const count = numericDays.reduce((total, day) => total + day.count, 0);
    return {
      ...field, groupId,
      numeric: count ? { count, sum, average: sum / count } : null,
      numericDays,
      breakdown: [...choices].map(([value, count]) => ({ value, count })),
    };
  });
}

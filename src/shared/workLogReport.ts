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

export interface WorkLogReportEntry {
  employeeId: string;
  departmentId: string;
  stationId?: string;
  workDate: string;
  templateId: string;
  status: WorkLogReviewStatus;
  source?: WorkLogSource;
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

function summarize(entries: readonly WorkLogReportEntry[]) {
  const counts = { recorded: 0, pending: 0, approved: 0, returned: 0 };
  for (const entry of entries) counts[entry.status]++;
  return {
    total: entries.length,
    counted: counts.recorded + counts.approved,
    ...counts,
  };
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
export function workLogReport(entries: readonly WorkLogReportEntry[], filter: WorkLogReportFilter) {
  const rows = filterWorkLogReportEntries(entries, filter);
  const group = (key: (row: WorkLogReportEntry) => string | undefined) => {
    const groups = new Map<string, WorkLogReportEntry[]>();
    for (const row of rows) {
      const id = key(row) ?? '';
      const existing = groups.get(id);
      if (existing) existing.push(row);
      else groups.set(id, [row]);
    }
    return [...groups].map(([id, records]) => ({ id, ...summarize(records) }));
  };
  return {
    totals: summarize(rows),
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
    sources: summarizeSources(rows),
    customFields: summarizeCustomFields(rows),
  };
}


function summarizeSources(rows: readonly WorkLogReportEntry[]) {
  const groups = new Map<WorkLogSource['kind'] | 'manual', WorkLogReportEntry[]>();
  for (const row of rows) {
    const kind = row.source?.kind ?? 'manual';
    const group = groups.get(kind);
    if (group) group.push(row);
    else groups.set(kind, [row]);
  }
  return [...groups].map(([kind, entries]) => ({ kind, ...summarize(entries) }));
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

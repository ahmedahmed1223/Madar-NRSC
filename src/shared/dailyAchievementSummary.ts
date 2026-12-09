import type { CompletedWorkLogItem } from './workLogCompletedWork';
import type { WorkLogSource } from './workLogBatch';
import { WORK_LOG_ROW_LABELS } from './workLogListFilters';

export type DailyAchievementRow = {
  key: string;
  employeeId: string;
  workDate: string;
  title: string;
  kind: keyof typeof WORK_LOG_ROW_LABELS;
  status: string;
  entry?: { id: string; source?: WorkLogSource };
  completion?: Pick<CompletedWorkLogItem, 'source' | 'stepId' | 'completedAt'>;
};

export type DailyAchievementFact = { key: string; title: string; label: string };

const sourceKey = (source: WorkLogSource) => JSON.stringify([source.kind, source.id]);

/** Input rows have already passed the work-log server's account and source authorization. */
export function dailyAchievementFacts(rows: readonly DailyAchievementRow[], employeeId: string, day: string): DailyAchievementFact[] {
  const scoped = rows.filter(row => row.employeeId === employeeId && row.workDate === day);
  const originals = new Set(scoped.flatMap(row => row.kind !== 'manual' && row.completion &&
    (row.status === 'completed' || row.status === 'approved') ? [sourceKey(row.completion.source)] : []));
  const facts = new Map<string, DailyAchievementFact>();
  for (const row of scoped) {
    let key: string;
    if (row.kind === 'manual') {
      if (!row.entry || (row.status !== 'recorded' && row.status !== 'approved')) continue;
      // A manual link supplies context for a known automatic source, not a second completion.
      // Its schema has no step/event ID; keep every distinct automatic step/event instead.
      if (row.entry.source && originals.has(sourceKey(row.entry.source))) continue;
      key = JSON.stringify(['entry', row.entry.id]);
    } else {
      const work = row.completion;
      if (!work || (row.status !== 'completed' && row.status !== 'approved')) continue;
      key = JSON.stringify([work.source.kind, work.source.id, work.stepId ?? null, work.completedAt]);
    }
    const title = row.title.replace(/\s+/gu, ' ').trim().slice(0, 240);
    if (!facts.has(key)) facts.set(key, { key, title: title || 'عمل بلا عنوان', label: WORK_LOG_ROW_LABELS[row.kind] });
  }
  return Array.from(facts.values());
}

export function dailyAchievementText(facts: readonly DailyAchievementFact[], day: string, partial: boolean): string {
  const previewLimit = 25;
  return [
    'ملخص إنجازي ليوم ' + day,
    ...facts.slice(0, previewLimit).map(fact => '• ' + fact.title + ' (' + fact.label + ')'),
    ...(facts.length > previewLimit ? ['وأعمال أخرى مؤكدة: ' + (facts.length - previewLimit) + '.'] : []),
    ...(partial ? ['الملخص جزئي؛ راجع سجل العمل للاطلاع على بقية السجلات.'] : []),
  ].join('\n');
}

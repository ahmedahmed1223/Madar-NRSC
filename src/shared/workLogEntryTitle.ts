import { WORK_LOG_NO_REFERENCE } from './workLogTemplates';
import type { WorkLogFieldValue } from './workLogBatch';
import type { WorkLogTemplate } from './workLogTemplates';

export function workLogEntryTitle(entry: {
  templateSnapshot: WorkLogTemplate;
  values?: Record<string, WorkLogFieldValue>;
  referenceLabels?: Record<string, string>;
}): string {
  for (const id of ['summary', 'result', 'subject']) {
    const field = entry.templateSnapshot.fields?.find(candidate => candidate.id === id);
    if (field?.kind === 'longText' || field?.kind === 'attachment') continue;
    if (entry.values?.[id] === WORK_LOG_NO_REFERENCE && field?.kind === 'reference') continue;
    const value = field?.kind === 'reference' ? entry.referenceLabels?.[id] : entry.values?.[id];
    if (typeof value !== 'string' || !value.trim()) continue;
    const title = value.trim().replace(/\s+/g, ' ');
    return title.length > 160 ? title.slice(0, 159).trimEnd() + '…' : title;
  }
  return entry.templateSnapshot.title;
}

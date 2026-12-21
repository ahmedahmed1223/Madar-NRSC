import { assistanceFor, citedExtracts } from '../../shared/editorialAssistance';
import { ENTITY_ID_PATTERN } from '../../shared/collections';
import type { AuthContext } from '../auth';
import type { NewsroomDatabase } from '../db';
import { moduleAllowed } from '../moduleAccess';
import { stationBindingVisible } from '../policy';
import { resolvePublishedStudioEvidence, searchStudioEvidence } from '../studioEvidenceRouter';

export function stationArchiveQuotes(db: NewsroomDatabase, actor: AuthContext, query: string) {
  const station = actor.user.stationId;
  const settings = db.getRow('settings', 'singleton')?.d;
  if (!station || !stationBindingVisible(actor, station, settings) || !actor.can('news.view') ||
      !moduleAllowed(actor, 'news', station) || actor.moduleScopeAllowed?.('news', station) === false) return;
  const minimum = assistanceFor(settings?.editorialAssistance, station).minimumSources;
  const search = searchStudioEvidence(db, actor, 'newsroom', undefined, query, 60);
  const hits = search.items.filter(item => {
    if (item.kind !== 'news' || !item.publishedExcerpt || !ENTITY_ID_PATTERN.test(item.id) || ['.', '..'].includes(item.id)) return false;
    const row = db.getRow('news', item.id);
    return !!row && row.v === item.version && row.d.stationId === station &&
      (!row.d.ownerStationId || row.d.ownerStationId === station) &&
      (!row.d.departmentId || row.d.departmentId === actor.user.departmentId);
  });
  const quotes = citedExtracts(hits, query, minimum).map(quote => ({
    ...quote, version: hits.find(item => item.id === quote.source)!.version,
  }));
  return { minimum, quotes, partial: search.partial || search.total > search.items.length };
}

type Archive = NonNullable<ReturnType<typeof stationArchiveQuotes>>;

export function archiveStillVisible(db: NewsroomDatabase, actor: AuthContext, archive: Archive) {
  const station = actor.user.stationId;
  const settings = db.getRow('settings', 'singleton')?.d;
  if (!station || !stationBindingVisible(actor, station, settings) || !actor.can('news.view') ||
      !moduleAllowed(actor, 'news', station) || actor.moduleScopeAllowed?.('news', station) === false ||
      assistanceFor(settings?.editorialAssistance, station).minimumSources !== archive.minimum) return false;
  const references = archive.quotes.map(quote => ({ kind: 'news' as const, id: quote.source, version: quote.version }));
  return !!resolvePublishedStudioEvidence(db, actor, references) && references.every(ref => {
    const data = db.getRow('news', ref.id)?.d;
    return data?.stationId === station && (!data.departmentId || data.departmentId === actor.user.departmentId);
  });
}

// The model may select and order citations only. No model-authored prose can
// leave the server, including during streaming, failed attempts and journal replay.
export function archiveSelection(text: string, archive: Archive): string | null {
  if (!/^\s*(?:\[[1-6]\]\s*)+$/u.test(text)) return null;
  const selected = [...text.matchAll(/\[([1-6])\]/gu)].map(match => Number(match[1]));
  if (selected.length < archive.minimum || new Set(selected).size !== selected.length) return null;
  const lines: string[] = [];
  for (const number of selected) {
    const ref = archive.quotes.find(item => item.number === number);
    if (!ref) return null;
    lines.push('«' + ref.quote + '» [' + number + '] ' + ref.title + ' · /news/' + encodeURIComponent(ref.source));
  }
  return lines.join('\n\n');
}

import type { StudioEvidenceHit } from './studioEvidence';
import { foldArabic } from './arabicSearch';

export interface StationAssistance {
  minimumSources: number;
  wireSuggestions: boolean;
}

export type EditorialAssistance = Record<string, StationAssistance>;
export const assistanceDefaults: StationAssistance = { minimumSources: 2, wireSuggestions: true };

export function assistanceFor(settings: EditorialAssistance | undefined, station?: string) {
  return station && settings && Object.hasOwn(settings, station) ? settings[station] : assistanceDefaults;
}

export function validAssistance(settings: unknown, stations: readonly { id: string }[]) {
  if (settings === undefined) return true;
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return false;
  return Object.entries(settings).every(([key, item]) => stations.some(s => s.id === key) &&
    item && typeof item === 'object' && !Array.isArray(item) && Object.keys(item).length === 2 &&
    typeof item.wireSuggestions === 'boolean' && Number.isInteger(item.minimumSources) &&
    item.minimumSources >= 2 && item.minimumSources <= 6);
}

// Material IDs, never a model's numbering, determine the citation set.
export function citedExtracts(hits: StudioEvidenceHit[], query: string, minimum: number) {
  const ids = new Set<string>();
  const seenText = new Set<string>();
  const terms = new Set(foldArabic(query).split(/\s+/).filter(word => word.length > 1));
  const quotes: { source: string; quote: string; title: string; number: number }[] = [];
  if (!terms.size || !Number.isInteger(minimum) || minimum < 2 || minimum > 6) return [];
  for (const hit of hits) {
    if (hit.kind !== 'news' || hit.canAttach !== true || !hit.publishedExcerpt || ids.has(hit.id)) continue;
    const best = hit.publishedExcerpt.text.split(/(?<=[.!؟!?])\s+|\n+/u).map(quote => {
      const folded = foldArabic(quote);
      return { quote: quote.trim(), folded, score: [...terms].filter(term => folded.includes(term)).length };
    }).filter(row => row.score && row.quote.length <= 480 && !seenText.has(row.folded))
      .sort((a, b) => b.score - a.score)[0];
    if (!best) continue;
    quotes.push({ source: hit.id, title: hit.publishedExcerpt.title, quote: best.quote, number: quotes.length + 1 });
    ids.add(hit.id);
    seenText.add(best.folded);
    if (quotes.length >= Math.max(3, minimum)) break;
  }
  return quotes.length >= minimum ? quotes : [];
}

export function wireSuggestion(flash: boolean, categories: string[], hits: string[]) {
  if (flash) return 'أولوية عاجلة';
  const match = hits.find(value => value.trim()) || categories.find(value => value.trim());
  return match ? 'تغطية ' + match.trim().slice(0, 64) : 'أولوية عادية';
}

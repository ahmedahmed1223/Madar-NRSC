import { foldArabic, matchesSearch, normalizeSearchText } from '../../shared/arabicSearch';

export type ArchiveSearchMode = 'materials' | 'storage' | 'transcripts';

interface ArchiveSearchContext {
  mode: ArchiveSearchMode;
  source: string;
  folder: string;
  deep: boolean;
  state: string;
  category: string;
  tag: string;
  type: string;
  from: string;
  to: string;
  limit: string;
}

export function archiveSearchRequest(context: ArchiveSearchContext, query: string, cursor: string) {
  const { mode, source, folder, deep, state, category, tag, type, from, to, limit } = context;
  const path = mode === 'storage' ? '/storage/' + encodeURIComponent(source) + '/entries' : '/' + mode;
  const params = new URLSearchParams();
  if (mode === 'storage') {
    params.set('folder', folder);
    if (deep) params.set('deep', '1');
  } else {
    params.set('state', state);
    if (mode === 'materials') {
      if (category) params.set('category', category);
      if (tag) params.set('tag', tag);
      if (type) params.set('type', type);
      if (from) params.set('from', String(Date.parse(from + 'T00:00:00Z')));
      if (to) params.set('to', String(Date.parse(to + 'T23:59:59.999Z')));
    }
  }
  const scope = path + '?' + params;
  params.set('q', query);
  if (cursor && mode !== 'transcripts') params.set('cursor', cursor);
  if (mode === 'materials') params.set('limit', limit);
  return { path, params, scope };
}

interface SearchableArchiveItem {
  title?: string;
  tags?: string[];
  name?: string;
  matches?: { text: string }[];
}

const sampleLimit = 80;

export function archiveSearchSample(mode: ArchiveSearchMode, items: readonly SearchableArchiveItem[]): string[][] {
  return items.slice(0, sampleLimit).flatMap(item => {
    const title = item.title === 'مادة أرشيفية' ? undefined : item.title;
    const fields = mode === 'storage' ? [item.name] : mode === 'transcripts'
      ? item.matches?.slice(0, 4).map(match => match.text) ?? []
      : [title, ...(item.tags?.slice(0, 16) ?? [])];
    const visible = fields.flatMap(field => typeof field === 'string' && field.trim() ? [field.slice(0, 700)] : []);
    return visible.length ? [visible] : [];
  });
}

export function mergeArchiveSearchSample(current: string[][], previous: string[][]) {
  const distinct = new Map<string, string[]>();
  for (const fields of [...current, ...previous]) {
    const key = JSON.stringify(fields);
    if (!distinct.has(key)) distinct.set(key, fields);
    if (distinct.size >= sampleLimit) break;
  }
  return [...distinct.values()];
}

export function archiveSampleMatches(mode: ArchiveSearchMode, query: string, fields: string[]) {
  if (mode === 'transcripts') return matchesSearch(query, ...fields);
  const term = normalizeSearchText(query);
  return !!term && normalizeSearchText(fields.join(' ')).includes(term);
}

export function spellingAlternative(query: string): string | null {
  if (!/\p{Script=Arabic}/u.test(query)) return null;
  // Only fold Arabic runs. Preserve case-sensitive filename components, keys and separators.
  const normalized = query.replace(/[\p{Script=Arabic}\u0640\u064B-\u065F\u0670]+/gu, foldArabic);
  return normalized.trim() && normalized !== query ? normalized : null;
}

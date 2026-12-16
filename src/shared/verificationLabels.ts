/** Printable content identifier, not a signature. */
export function guideLabel(chapter: object) {
  const text = JSON.stringify(chapter);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function webOrigins(citations: { url: string; title: string }[]) {
  const origins = new Map<string, { host: string; count: number; title: string }>();
  for (const source of citations) {
    const url = new URL(source.url);
    url.hash = '';
    for (const key of Array.from(url.searchParams.keys())) {
      if (/^(utm_|fbclid$|gclid$)/i.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    const previous = origins.get(url.href);
    origins.set(url.href, { host: url.hostname, count: (previous?.count ?? 0) + 1, title: source.title.trim() });
  }
  const titles = new Set<string>();
  const duplicates = new Set<string>();
  for (const { title } of origins.values()) {
    const key = title.replace(/\s+/g, ' ').toLowerCase();
    if (key.length >= 12 && titles.has(key)) duplicates.add(key);
    titles.add(key);
  }
  return { origins, repeatedTitles: duplicates.size };
}

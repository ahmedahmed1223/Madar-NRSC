import { tokenize } from './arabicSearch';

const ARABIC_STOPWORDS = new Set([
  'من', 'في', 'علي', 'الي', 'عن', 'مع', 'ان', 'هذا', 'هذه', 'التي', 'الذي',
  'بعد', 'قبل', 'خلال', 'حول', 'بين', 'عند', 'ضد', 'نحو', 'كما', 'قد', 'كان',
  'كانت', 'تم', 'عبر', 'منذ', 'امس', 'اليوم', 'غدا', 'بسبب', 'وفقا', 'اكد',
  'قال', 'اشار', 'اوضح', 'اعلن', 'افاد', 'فيما', 'حيث', 'لكن', 'التي', 'الذين',
  'او', 'ثم', 'اي', 'كل', 'بعض', 'غير', 'دون', 'حتى', 'منه', 'منها', 'له', 'لها',
]);

export interface ClusterableWire {
  id: string;
  sourceId: string;
  sourceName: string;
  title: string;
  summary?: string;
  publishedAt: string;
  flash?: boolean;
}

export interface WireCluster<T extends ClusterableWire> {
  key: string;
  primary: T;
  members: T[];
  agencies: string[];
  sourcesCount: number;
}

function wireTokenSet(wire: ClusterableWire): Set<string> {
  const tokens = tokenize(`${wire.title} ${(wire.summary || '').slice(0, 220)}`);
  const kept = new Set<string>();
  for (const token of tokens) {
    if (token.length < 2 || ARABIC_STOPWORDS.has(token)) continue;
    kept.add(token);
  }
  return kept;
}

function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (!a.size || !b.size) return 0;
  let overlap = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const token of small) {
    if (large.has(token)) overlap++;
  }
  const union = a.size + b.size - overlap;
  return union === 0 ? 0 : overlap / union;
}

/**
 * Pure client-side Arabic-normalized clustering of wire items within a time window.
 * Preserves input order semantics and never drops any wire item.
 */
export function clusterWires<T extends ClusterableWire>(
  wires: readonly T[],
  options: { threshold?: number; windowHours?: number } = {},
): WireCluster<T>[] {
  const threshold = options.threshold ?? 0.42;
  const windowMs = Math.max(1, options.windowHours ?? 12) * 3_600_000;
  const clusters: Array<{
    key: string;
    anchorTime: number;
    anchorTokens: Set<string>;
    members: T[];
  }> = [];

  for (const wire of wires) {
    const tokens = wireTokenSet(wire);
    const parsedTime = Date.parse(wire.publishedAt);
    const time = Number.isFinite(parsedTime) ? parsedTime : 0;

    let bestCluster: (typeof clusters)[number] | undefined;
    let bestScore = threshold;

    for (const cluster of clusters) {
      if (time && cluster.anchorTime && Math.abs(cluster.anchorTime - time) > windowMs) {
        continue;
      }
      const score = jaccard(tokens, cluster.anchorTokens);
      if (score >= bestScore) {
        bestScore = score;
        bestCluster = cluster;
      }
    }

    if (bestCluster) {
      bestCluster.members.push(wire);
    } else {
      clusters.push({
        key: wire.id,
        anchorTime: time,
        anchorTokens: tokens,
        members: [wire],
      });
    }
  }

  return clusters.map((cluster) => {
    const primary = cluster.members.find((item) => item.flash) ?? cluster.members[0]!;
    const agencies = Array.from(new Set(cluster.members.map((item) => item.sourceName).filter(Boolean)));
    const sourcesCount = new Set(cluster.members.map((item) => item.sourceId || item.sourceName)).size;
    return {
      key: cluster.key,
      primary,
      members: cluster.members,
      agencies,
      sourcesCount,
    };
  });
}

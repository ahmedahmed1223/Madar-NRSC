/** Match occurrences first so an insertion never makes every following headline look edited. */
export function compareTicker(current: string[], proposed: string[]) {
  const key = (value: string) => value.trim().replace(/\s+/g, ' ');
  const remaining = new Map<string, number[]>();
  current.forEach((text, i) => {
    const title = key(text);
    const indices = remaining.get(title) ?? [];
    indices.push(i);
    remaining.set(title, indices);
  });
  const seen = new Set<string>();
  const rows = proposed.map((text, index) => {
    const title = key(text);
    const duplicate = seen.has(title);
    seen.add(title);
    const before = remaining.get(title)?.shift();
    return { text, index, duplicate, before };
  });
  const removed = new Set([...remaining.values()].flat());
  const changes = rows.map(row => {
    const changed = !row.duplicate && row.before === undefined && removed.delete(row.index);
    return { ...row, previous: changed ? current[row.index] : undefined };
  });
  return { changes, removed: [...removed].sort((a, b) => a - b).map(i => current[i]) };
}

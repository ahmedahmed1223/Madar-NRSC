/** Compare persisted JSON workflow values without depending on SQLite insertion order
 * or PostgreSQL JSONB object key order. List position, null, and primitive values are semantic. */
export function sameWorkflowValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
      left.every((value, index) => sameWorkflowValue(value, right[index]));
  }
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  // Optional undefined members are omitted at the JSON boundary; null is retained.
  const keys = Object.keys(a).filter(key => a[key] !== undefined);
  return keys.length === Object.values(b).filter(value => value !== undefined).length &&
    keys.every(key => Object.hasOwn(b, key) && sameWorkflowValue(a[key], b[key]));
}

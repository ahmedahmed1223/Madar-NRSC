import { globSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { ALL_PERMISSIONS } from '../../src/shared/rbac';

it('registers literal permission checks in the catalog shown in settings', () => {
  const codes = new Set(ALL_PERMISSIONS.map(permission => permission.code));
  expect(codes.size).toBe(ALL_PERMISSIONS.length);
  const checks = [
    /\b(?:can|require|requirePermission)\(\s*['"]([a-z_]+\.[a-z0-9_.]+)['"]/g,
    /\b(?:hasPermission|evaluatePermission)\(\s*[\w.]+\s*,\s*['"]([a-z_]+\.[a-z0-9_.]+)['"]/g,
  ];
  const missing: string[] = [];
  for (const path of globSync(['src/**/*.ts', 'src/**/*.tsx'])) {
    const source = readFileSync(path, 'utf8');
    for (const check of checks) {
      for (const match of source.matchAll(check)) {
        if (!codes.has(match[1])) missing.push(path + ': ' + match[1]);
      }
    }
  }
  expect(missing).toEqual([]);
});

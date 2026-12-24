import { expect, it } from 'vitest';
import { buildRehearsalSchedule } from './indexedTaskLauncherSchedule.mjs';

for (const rounds of [60, 300]) {
  it(`balances measured phase order and query kind across ${rounds} complete rounds`, () => {
    const plan = buildRehearsalSchedule(rounds);
    const warmup = plan.filter(round => round.warmup);
    const measured = plan.filter(round => !round.warmup);
    expect(plan.slice(0, 18)).toEqual(warmup);
    expect(warmup).toHaveLength(18);
    expect(measured.map(round => round.id)).toEqual(Array.from({ length: rounds }, (_, id) => id));
    for (const batch of [warmup, measured]) {
      const orders = new Map<string, number>();
      const perQuery = Array.from({ length: 3 }, () => new Map<string, number>());
      for (const round of batch) {
        expect([...round.order].sort()).toEqual(['incumbent', 'indexed', 'save-only']);
        const key = round.order.join(',');
        orders.set(key, (orders.get(key) ?? 0) + 1);
        const query = perQuery[round.queryIndex];
        query.set(key, (query.get(key) ?? 0) + 1);
      }
      expect(orders.size).toBe(6);
      expect([...orders.values()]).toEqual(Array(6).fill(batch.length / 6));
      for (const query of perQuery) {
        expect(query.size).toBe(6);
        const counts = [...query.values()];
        expect(counts.reduce((sum, count) => sum + count, 0)).toBe(batch.length / 3);
        expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
      }
    }
  });
}


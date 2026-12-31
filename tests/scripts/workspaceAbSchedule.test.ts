import { expect, it } from 'vitest';
import { existsSync } from 'node:fs';

it('predeclares a separate warm-up AB pair, then all 40 measured fresh pairs per profile', async () => {
  expect(existsSync('scripts/workspace-ab-schedule.ts')).toBe(true);
  const { workspaceAbSchedule, WORKSPACE_AB_PAIRS } = await import('../../scripts/workspace-ab-schedule');
  const profiles = [{ name: 'desktop' }, { name: 'mobile' }] as const;
  const schedule = workspaceAbSchedule(profiles, WORKSPACE_AB_PAIRS);
  const warmup = schedule.filter(row => row.phase === 'warmup');
  const measured = schedule.filter(row => row.phase === 'measured');
  expect(warmup).toEqual([
    { profile: profiles[0], sample: -1, variant: 'baseline', phase: 'warmup' },
    { profile: profiles[0], sample: -1, variant: 'candidate', phase: 'warmup' },
  ]);
  expect(schedule.slice(0, 2)).toEqual(warmup);
  expect(WORKSPACE_AB_PAIRS).toBe(40);
  expect(measured).toHaveLength(160);
  for (const profile of profiles) {
    const rows = measured.filter(row => row.profile === profile);
    expect(rows).toHaveLength(80);
    for (const variant of ['baseline', 'candidate']) {
      for (const parity of [0, 1]) expect(rows.filter(row => row.variant === variant && row.sample % 2 === parity)).toHaveLength(20);
    }
    for (let sample = 0; sample < 40; sample++) {
      expect(rows.filter(row => row.sample === sample).map(row => row.variant))
        .toEqual(sample % 2 ? ['candidate','baseline'] : ['baseline','candidate']);
    }
  }
});

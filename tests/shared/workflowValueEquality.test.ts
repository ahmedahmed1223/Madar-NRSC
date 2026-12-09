import { expect, it } from 'vitest';
import { sameWorkflowValue } from '../../src/shared/workflowValueEquality';

it('compares recursive JSON object values independent of key order but keeps array order and null semantic', () => {
  const rule = { level: 'A', members: [{ id: '1', required: false }, { id: '2', required: true }] };
  expect(sameWorkflowValue(rule, { members: [{ required: false, id: '1' }, { id: '2', required: true }], level: 'A' })).toBe(true);
  expect(sameWorkflowValue(rule, { level: 'A', members: [...rule.members].reverse() })).toBe(false);
  expect(sameWorkflowValue({ level: null }, {})).toBe(false);
  expect(sameWorkflowValue({ level: undefined }, {})).toBe(true);
  expect(sameWorkflowValue({ scope: 1 }, { scope: '1' })).toBe(false);
  expect(sameWorkflowValue(JSON.parse('{"__proto__":"raw"}'), {})).toBe(false);
});

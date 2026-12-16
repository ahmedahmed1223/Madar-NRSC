import { describe, expect, it } from 'vitest';
import { programAssignmentFields, programAssignmentLabel, programAssignmentsError } from '../src/shared/programAssignments';

describe('program assignment choices', () => {
  it('distinguishes the named producer, no producer, and pending assignment', () => {
    expect(programAssignmentLabel('ريم', 'ASSIGNED', 'بلا منتج')).toBe('ريم');
    expect(programAssignmentLabel('', 'NONE', 'بلا منتج')).toBe('بلا منتج');
    expect(programAssignmentLabel('', 'LATER', 'بلا منتج')).toBe('يُحدّد لاحقًا');
  });
  it('persists later separately from no assignment and never uses staff or studio placeholder names', () => {
    const data = { presenterId: 'creator', presenterName: 'Creator', producerId: 'creator', producerName: 'Creator', studioName: 'A1',
      presenterAssignment: 'LATER', producerAssignment: 'NONE', studioAssignment: 'NONE' } as const;
    const stored = {...data, ...programAssignmentFields(data)};
    expect(stored).toEqual({ presenterId: '', presenterName: '', producerId: '', producerName: '', studioName: '',
      presenterAssignment: 'LATER', producerAssignment: 'NONE', studioAssignment: 'NONE' });
    expect(programAssignmentLabel(stored.presenterName, stored.presenterAssignment, 'بلا مذيع')).toBe('يُحدّد لاحقًا');
    expect(programAssignmentLabel(stored.producerName, stored.producerAssignment, 'بلا منتج')).toBe('بلا منتج');
    expect(programAssignmentsError(stored)).toBeNull();
    expect(programAssignmentsError(data)).not.toBeNull();
  });

  it('preserves older records and does not overwrite omitted assignment fields on template-only edits', () => {
    expect(programAssignmentFields({ presenterName: 'اسم قديم', studioName: 'قديم' })).toEqual({});
    expect(programAssignmentsError({ presenterName: 'اسم قديم', studioName: 'قديم' })).toBeNull();
    expect(programAssignmentLabel('اسم قديم', undefined, 'بلا مذيع')).toBe('اسم قديم');
    expect(programAssignmentsError({producerAssignment: 'not-valid'})).not.toBeNull();
  });
});

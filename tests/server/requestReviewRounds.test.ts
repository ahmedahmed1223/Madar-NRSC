import { expect, it } from 'vitest';
import { stampRequest } from '../../src/server/syncStampers';

it('retains three deliveries and keeps a timed return attached to the second file', () => {
  const auth = { user: { id: 'test', fullName: 'موظف' } } as Parameters<typeof stampRequest>[2];
  let row: Record<string, any> = { type: 'GENERAL', status: 'ACCEPTED', history: [] };
  for (let round = 1; round <= 3; round++) {
    row = stampRequest(row, { ...row, status: 'DONE', resultMediaId: 'file-' + round }, auth);
    if (round < 3) row = stampRequest(row, { ...row, status: 'ACCEPTED', reviewNote: round === 2 ? '[42] تصحيح' : 'مراجعة' }, auth);
  }
  row = stampRequest(row, { ...row, reviewAccepted: true, reviewNote: 'مقبول' }, auth);
  expect(row.history.map((item: { reviewRound: number }) => item.reviewRound)).toEqual([1, 1, 2, 2, 3, 3]);
  expect(row.history[3]).toMatchObject({ atSeconds: 42, mediaId: 'file-2' });
  expect(row.history[5]).toMatchObject({ mediaId: 'file-3' });
});

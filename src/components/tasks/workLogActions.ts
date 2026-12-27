import type { RecordEntry } from './WorkLogPanel';

// Account permissions can narrow the per-entry decision. The server determines supervision and self-review.
export function workLogActions(can: (code: string) => boolean) {
  const view = can('workLog.view');
  const approve = view && can('workLog.approve');
  const sendBack = view && can('workLog.return');
  const correct = view && can('workLog.correct');
  return {
    view, approve, return: sendBack, correct, export: view && can('workLog.export'),
    entry(row?: Pick<RecordEntry, 'status' | 'canReview' | 'canApprove' | 'canReturn' | 'canCorrect'>) {
      const pending = row?.status === 'pending' && row.canReview === true;
      return {
        approve: pending && approve && row.canApprove === true,
        return: pending && sendBack && row.canReturn === true,
        correct: correct && row?.canCorrect === true,
      };
    },
  };
}

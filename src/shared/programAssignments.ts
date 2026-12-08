import type { Program, User } from '../types';
import { isPresenterAccount } from './onair';
import { departmentIdOf } from './departments';

export type ProgramAssignment = 'LATER' | 'NONE' | 'ASSIGNED';

export function isProgramPresenterAccount(user: User): boolean {
  return user.isActive !== false && !user.deletedAt && isPresenterAccount(user);
}

export function isProgramProducerAccount(user: User): boolean {
  return user.isActive !== false && !user.deletedAt &&
    (user.role === 'PRODUCER' || departmentIdOf(user) === 'production');
}

export function programRoleSuggestedName(
  name: string | undefined,
  assignment: ProgramAssignment | undefined,
  legacyFallback: string,
): string {
  if (assignment === 'LATER' || assignment === 'NONE') return '';
  return name || (assignment ? '' : legacyFallback);
}

export function programAssignmentFields(data: Partial<Program>): Partial<Program> {
  return {
    ...(data.presenterAssignment && data.presenterAssignment !== 'ASSIGNED' ? { presenterName: '', presenterId: '' } : {}),
    ...(data.producerAssignment && data.producerAssignment !== 'ASSIGNED' ? { producerName: '', producerId: '' } : {}),
    ...(data.studioAssignment && data.studioAssignment !== 'ASSIGNED' ? { studioName: '' } : {}),
  };
}

export function programAssignmentsError(row: Record<string, unknown>) {
  const entries = [
    ['presenterAssignment', 'presenterName', 'presenterId'],
    ['producerAssignment', 'producerName', 'producerId'],
    ['studioAssignment', 'studioName', undefined],
  ] as const;
  for (const [setting, name, id] of entries) {
    const choice = row[setting];
    if (choice === undefined) continue;
    if (choice === 'ASSIGNED') {
      if (typeof row[name] !== 'string' || !row[name].trim()) return 'أكمل بيانات التعيين أو اختر «يُحدّد لاحقًا».';
    } else if ((choice !== 'LATER' && choice !== 'NONE') || row[name] !== '' || (id && row[id] !== '')) {
      return 'خيار تعيين المذيع أو المنتج أو الاستديو غير صالح.';
    }
  }
  return null;
}

export function programAssignmentLabel(name: string | undefined, state: ProgramAssignment | undefined, none: string) {
  return state === 'NONE' ? none : state === 'LATER' ? 'يُحدّد لاحقًا' : name || 'غير محدد';
}

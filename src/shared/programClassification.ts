export const PROGRAM_CADENCES = {
  DAILY: 'يومي',
  WEEKLY: 'أسبوعي',
  MONTHLY: 'شهري',
  OCCASIONAL: 'حسب المناسبة',
} as const;

export type ProgramCadence = keyof typeof PROGRAM_CADENCES;

export function programClassificationError(value: { broadcastCadence?: unknown; isExclusive?: unknown }) {
  if (value.broadcastCadence !== undefined &&
      (typeof value.broadcastCadence !== 'string' || !Object.hasOwn(PROGRAM_CADENCES, value.broadcastCadence))) {
    return 'دورية عرض البرنامج غير معروفة';
  }
  return value.isExclusive !== undefined && typeof value.isExclusive !== 'boolean' ? 'خيار حصرية البرنامج غير صالح' : null;
}

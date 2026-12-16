export type PracticeRole = 'reporter' | 'desk';
export const practiceRoles = { reporter: 'المراسل', desk: 'الديسك' };
export const practiceActions = {
  send: 'التسليم الأول',
  reject: 'استلام وإعادة إلى المراسل لنقص المصدر',
  restore: 'استعادة البلاغ وتصحيح المصدر والتسليم الثاني',
  confirm: 'استلام البلاغ المصحح',
  blocked: 'تعطّل القرار لعدم التحقق من المصدر',
};
export type PracticeLog = { name: string; role: PracticeRole; action: keyof typeof practiceActions; seconds: number };
export interface PracticeSession {
  id: string;
  invite?: string;
  role: PracticeRole;
  step: number;
  revision: number;
  paired: boolean;
  log: PracticeLog[];
}
export const practiceSteps = ['send', 'reject', 'restore', 'confirm'] as const;
export const practiceSource = 'بلدية المدينة';

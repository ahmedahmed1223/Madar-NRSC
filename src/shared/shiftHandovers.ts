import { ENTITY_ID_PATTERN, type EntityRow } from './collections';
import { isDepartmentId, type DepartmentId } from './departments';
import { SHIFTS, type ShiftId } from './roster';
import { isFilterObject } from './savedNewsFilters';
import type { NewsStatus } from '../types';

export const HANDOVER_REFERENCE_COLLECTIONS = ['news', 'bulletinStories', 'bulletins', 'episodes', 'tasks', 'requests', 'productionCards'] as const;
export type HandoverReferenceCollection = typeof HANDOVER_REFERENCE_COLLECTIONS[number];
export const HANDOVER_REFERENCE_LIMIT = 100;
export interface HandoverReference { collection: HandoverReferenceCollection; id: string; note: string; offerNews?: boolean; dueAt?: string }
export interface HandoverNewsSnapshot {
  version: number; status: NewsStatus; ownerId?: string; ownerName?: string;
  acceptance?: { userId: string; userName: string; acceptedAt: string; version: number };
}
export interface HandoverNewsState {
  atPublication: HandoverNewsSnapshot;
  current: HandoverNewsSnapshot;
  changes: string[];
  canAccept: boolean;
}
export interface HandoverDraftInput {
  aiAssisted?: true;
  id: string; schemaVersion: 1; departmentId: DepartmentId;
  sourceDate: string; sourceShift: ShiftId; recipientDate: string; recipientShift: ShiftId;
  /** Overrides the incoming roster for this handover only. */
  recipientUserId?: string;
  title: string; note: string; references: HandoverReference[]; supersedesId?: string;
}
export interface ShiftHandover extends HandoverDraftInput {
  aiReview?: import('./aiHumanReview').AiReviewReceipt;
  authorId: string; authorName: string; createdAt: string; updatedAt: string;
  state: 'DRAFT' | 'PUBLISHED'; publishedAt?: string; lastRemindedAt?: string;
  publicationDigest?: string;
}
export type HandoverOpenStatus = 'TODO' | 'IN_PROGRESS' | 'BLOCKED' | 'IN_REVIEW';
export const handoverOpenStatusLabel: Record<HandoverOpenStatus, string> = {
  TODO: 'لم يبدأ', IN_PROGRESS: 'قيد التنفيذ', BLOCKED: 'متعطل', IN_REVIEW: 'بانتظار المراجعة',
};
export interface HandoverWorkSummary {
  open: boolean;
  openSteps: number;
  openWork: string[];
  openWorkDetails?: { title: string; status: HandoverOpenStatus }[];
  completedWork?: string[];
  attachments?: { id: string; name: string; url: string }[];
  latestUpdate?: string;
  nearestDueAt?: string;
  decision?: string;
}
export interface PublicationState { title: string; status?: string; version: number }
export type ProjectedReference = ({ available: true; title: string; atPublication?: PublicationState; work?: HandoverWorkSummary; newsState?: HandoverNewsState } & HandoverReference) | { available: false };
export function editableReference({ collection, id, note, offerNews, dueAt }: HandoverReference): HandoverReference {
  return { collection, id, note, ...(offerNews && { offerNews }), ...(dueAt && { dueAt }) };
}
export interface HandoverReceipt { id: string; publicationId: string; userId: string; userName: string; createdAt: string; note: string; taskIds?: string[] }
export type HandoverRow = Omit<EntityRow, 'd'> & { d: Omit<ShiftHandover, 'references' | 'lastRemindedAt'> & { references: ProjectedReference[] }; receipts: HandoverReceipt[]; recipients: { userId: string; userName: string; received: boolean }[]; canAcknowledge: boolean; canPublish: boolean; canRemind: boolean; lastReminderAt?: string };

export function personalHandoverReceiptState(row: HandoverRow, userId: string): 'pending' | 'confirmed' | null {
  if (row.d.state !== 'PUBLISHED') return null;
  if (row.receipts.some(receipt => receipt.userId === userId)) return 'confirmed';
  return row.canAcknowledge ? 'pending' : null;
}

export const shiftHandoverPath = (id: string) => `/roster/handover/${encodeURIComponent(id)}`;

const fields = new Set(['id', 'schemaVersion', 'departmentId', 'sourceDate', 'sourceShift', 'recipientDate', 'recipientShift', 'recipientUserId', 'title', 'note', 'references', 'supersedesId', 'aiAssisted']);
export const handoverPlainText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max && !/[<>\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);
export function handoverDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export function handoverDraftError(value: unknown): string | null {
  if (!isFilterObject(value) || Object.keys(value).some(key => !fields.has(key))) return 'حقول تسليم الوردية غير صالحة';
  if (value.aiAssisted !== undefined && value.aiAssisted !== true) return 'وسم مساعدة الذكاء الاصطناعي غير صالح';
  if (typeof value.id !== 'string' || !ENTITY_ID_PATTERN.test(value.id) || value.schemaVersion !== 1) return 'معرّف أو إصدار التسليم غير صالح';
  if (!isDepartmentId(value.departmentId)) return 'اختر قسماً صالحاً';
  if (value.recipientUserId !== undefined && (typeof value.recipientUserId !== 'string' || !ENTITY_ID_PATTERN.test(value.recipientUserId))) return 'اختر مستلماً صالحاً';
  if (!handoverDate(value.sourceDate) || !handoverDate(value.recipientDate)) return 'اختر تاريخاً صالحاً';
  if (![value.sourceShift, value.recipientShift].every(shift => SHIFTS.some(s => s.id === shift))) return 'اختر وردية صالحة';
  if (!handoverPlainText(value.title, 120) || !value.title.trim() || !handoverPlainText(value.note, 2000)) return 'العنوان أو الملاحظات غير صالحة';
  if (value.supersedesId !== undefined && (typeof value.supersedesId !== 'string' || !ENTITY_ID_PATTERN.test(value.supersedesId) || value.supersedesId === value.id)) return 'مرجع التصحيح غير صالح';
  if (!Array.isArray(value.references) || value.references.length > HANDOVER_REFERENCE_LIMIT) return 'يسمح بمئة مرجع كحد أقصى';
  const seen = new Set<string>();
  for (const ref of value.references) {
    if (!isFilterObject(ref) || Object.keys(ref).some(k => !['collection', 'id', 'note', 'offerNews', 'dueAt'].includes(k)) || !HANDOVER_REFERENCE_COLLECTIONS.includes(ref.collection as HandoverReferenceCollection) || typeof ref.id !== 'string' || !ENTITY_ID_PATTERN.test(ref.id) || !handoverPlainText(ref.note, 500)) return 'مرجع التسليم غير صالح';
    if (ref.offerNews !== undefined && (ref.collection !== 'news' || ref.offerNews !== true)) return 'تُعرض مسؤولية تحرير الأخبار فقط';
    if (ref.dueAt !== undefined && (ref.collection !== 'news' || typeof ref.dueAt !== 'string' ||
        !Number.isFinite(Date.parse(ref.dueAt)) || new Date(ref.dueAt).toISOString() !== ref.dueAt)) return 'موعد الخبر غير صالح';
    const key = `${ref.collection}:${ref.id}`;
    if (seen.has(key)) return 'لا يمكن تكرار المرجع';
    seen.add(key);
  }
  return null;
}

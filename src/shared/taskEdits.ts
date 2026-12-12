import type { EditorialTask } from '../types';
import { taskAssigneeId } from './assignedWork';
import { normalizeTaskStatus, type TaskWorkflowRules } from './taskWorkflow';

const editLabels = {
  title: 'العنوان', description: 'الوصف', priority: 'الأولوية', categoryId: 'التصنيف', dueDate: 'الموعد النهائي',
  assigneeId: 'المكلّف', departmentId: 'القسم', stationId: 'المحطة', startDate: 'موعد البدء',
  checklist: 'قائمة التحقق', customFieldValues: 'الحقول المخصصة', reminderOptions: 'التذكيرات',
  recurrence: 'التكرار', dependsOnTaskIds: 'المهام السابقة', relatedEntityId: 'السجل المرتبط',
  relatedEntityType: 'نوع السجل المرتبط', relatedSegmentId: 'الفقرة المرتبطة', productionDuty: 'مسؤولية الإنتاج',
  deliveryNote: 'ملاحظة التسليم', deliverables: 'مرفقات التسليم',
} as const;
type TaskEditField = keyof typeof editLabels;

export interface TaskEditRecord {
  at: string;
  byId: string;
  byName: string;
  fields: TaskEditField[];
  event?: import('./taskTimeline').TaskTimelineEvent;
  sequence?: number;
  assignedToName?: string;
  outputs?: import('./taskTimeline').TaskOutputRef[];
  reason?: string;
}

export function taskEditFieldLabel(field: TaskEditField) {
  return editLabels[field] || 'حقل مهمة';
}

// PostgreSQL JSONB may return keys in a different order. Array order still matters.
function comparableField(value: unknown) {
  return JSON.stringify(value ?? '', (_, entry) =>
    entry && typeof entry === 'object' && !Array.isArray(entry)
      ? Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]]))
      : entry);
}

export function taskEditedFields(before: EditorialTask, after: EditorialTask): TaskEditField[] {
  const value = (task: EditorialTask, field: TaskEditField) => {
    if (field === 'assigneeId') return taskAssigneeId(task);
    if (field === 'checklist') return Array.isArray(task.checklist)
      ? task.checklist.map(item => ({ id: item?.id, text: item?.text })) : [];
    if (field === 'dependsOnTaskIds' || field === 'deliverables') return task[field] ?? [];
    if (field === 'customFieldValues') return task.customFieldValues ?? {};
    return task[field];
  };
  return (Object.keys(editLabels) as TaskEditField[]).filter(field =>
    comparableField(value(before, field)) !== comparableField(value(after, field)));
}

export function mayEditOwnTaskDetails(task: EditorialTask, userId: string, rules: TaskWorkflowRules | undefined) {
  return rules?.allowAssigneeCreateOwn === true && task.creatorId === userId && taskAssigneeId(task) === userId &&
    !task.cgOrigin && !task.recurrenceSourceId && ['TODO', 'IN_PROGRESS', 'BLOCKED'].includes(normalizeTaskStatus(task.status));
}

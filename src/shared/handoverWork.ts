import { cardHoldReason, isStepOpen, stepTypeName, type ProductionCard, type StepType } from './productionCards';
import { isTaskClosed, normalizeTaskStatus } from './taskWorkflow';
import type { EditorialTask } from '../types';
import type { HandoverOpenStatus, HandoverWorkSummary } from './shiftHandovers';

function openStatus(status: string): HandoverOpenStatus {
  return status === 'IN_PROGRESS' || status === 'BLOCKED' || status === 'IN_REVIEW' ? status : 'TODO';
}

/** Project current work only after validating the viewer's access to the linked card. */
export function handoverWork(card: ProductionCard, types: StepType[]): HandoverWorkSummary {
  const open = card.status === 'OPEN';
  const allSteps = card.steps || [];
  const steps = open ? allSteps.filter(isStepOpen) : [];
  const deadlines = open ? [card.dueAt, card.airAt, ...steps.map(step => step.dueAt)]
    .filter((date): date is string => !!date && Number.isFinite(Date.parse(date)))
    .sort((a, b) => Date.parse(a) - Date.parse(b)) : [];
  const notes = [
    ...(card.log || []).filter(entry => entry.kind === 'NOTE').map(entry => ({ at: entry.at, text: entry.text })),
    ...allSteps.filter(step => step.note).map(step => ({ at: step.doneAt, text: step.note })),
  ].sort((a, b) => (Date.parse(b.at || '') || 0) - (Date.parse(a.at || '') || 0));
  const openWorkDetails = steps.map(step => ({
    title: [step.title || stepTypeName(types, step.type), step.assigneeName].filter(Boolean).join(' — '),
    status: openStatus(step.status),
  }));
  return { open, openSteps: steps.length, openWork: openWorkDetails.map(step => step.title), openWorkDetails,
    completedWork: allSteps.filter(step => step.status === 'DONE').map(step => step.title || stepTypeName(types, step.type)),
    attachments: card.deliverables?.map(({ id, name, url }) => ({ id, name, url })),
    nearestDueAt: deadlines[0], latestUpdate: notes[0]?.text,
    decision: open ? cardHoldReason(card, types) || undefined : undefined };
}

export function handoverTaskWork(task: EditorialTask): HandoverWorkSummary {
  const status = normalizeTaskStatus(task.status);
  const open = !isTaskClosed(status);
  return {
    open, openSteps: open ? 1 : 0, openWork: open ? [task.title] : [],
    openWorkDetails: open ? [{ title: task.title, status: openStatus(status) }] : [],
    completedWork: status === 'COMPLETED' ? [task.title] : [],
    attachments: task.deliverables?.map(({ id, name, url }) => ({ id, name, url })),
    latestUpdate: task.deliveryNote,
    nearestDueAt: open ? task.dueDate : undefined,
    decision: status === 'BLOCKED' ? task.blockedReason : undefined,
  };
}

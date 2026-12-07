import { apiFetch } from './http';
import { dataStore } from './dataStore';

export async function approveCgWorkTask(taskId: string, version?: number) {
  await saveDecision(taskId, 'approve', { version });
}

export async function reopenCgWorkTask(taskId: string, version: number, reason: string) {
  await saveDecision(taskId, 'reopen', { version, reason });
}

async function saveDecision(taskId: string, action: 'approve' | 'reopen', json: object) {
  await apiFetch('/api/v1/cg/work-review/' + encodeURIComponent(taskId) + '/' + action, { method: 'POST', json });
  void dataStore.pull();
}

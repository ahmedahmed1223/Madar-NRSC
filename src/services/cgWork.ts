import { apiFetch } from './http';
import { dataStore } from './dataStore';

export async function approveCgWorkTask(taskId: string) {
  await apiFetch('/api/v1/cg/work-review/' + encodeURIComponent(taskId) + '/approve', { method: 'POST', json: {} });
  void dataStore.pull();
}

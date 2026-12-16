import type { PersonalTask } from '../shared/personalTasks';

/** Record the exact reminder instant, so rescheduling the same task can produce a new reminder. */
export function collectMissedReminders(tasks: readonly PersonalTask[], userId: string, now: number,
  storage: Pick<Storage, 'getItem' | 'setItem'>) {
  const key = 'madar:seen-personal-reminders:' + userId;
  let seen = new Set<string>();
  try {
    const previous = JSON.parse(storage.getItem(key) ?? '[]');
    if (Array.isArray(previous)) seen = new Set(previous);
  } catch { /* Do not suppress unseen reminders when storage is unavailable. */ }
  const missed = tasks.filter(task => {
    if (task.ownerId !== userId || task.completed || !task.reminderAt || !(Date.parse(task.reminderAt) <= now)) return false;
    const id = JSON.stringify([task.id, task.reminderAt]);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  if (missed.length) {
    try { storage.setItem(key, JSON.stringify([...seen])); } catch { /* Keep this view usable. */ }
  }
  return missed.sort((a, b) => Date.parse(a.reminderAt!) - Date.parse(b.reminderAt!));
}

import { sanitizeScreenShortcuts } from '../shared/commandPalette';

const key = (userId: string) => `nrcs-command-shortcuts:${userId}`;

export function loadCommandShortcuts(userId: string): string[] {
  try { return sanitizeScreenShortcuts(JSON.parse(localStorage.getItem(key(userId)) || 'null')); }
  catch { return []; }
}

export function saveCommandShortcuts(userId: string, screenIds: string[]): boolean {
  try { localStorage.setItem(key(userId), JSON.stringify(sanitizeScreenShortcuts(screenIds))); return true; }
  catch { return false; }
}

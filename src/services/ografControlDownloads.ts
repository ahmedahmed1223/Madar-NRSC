import { apiFetch } from './http';

export const controlProgramPath = '/downloads/MadarGraphics.exe';
const stale = 'تغيّر ترتيب الجرافيك أو إحدى القصص. حدّث النشرة ثم أعد التنزيل.';

export type ControlSelection = {
  bulletinId: string;
  version: number;
  stories: { id: string; version: number }[];
};

type ControlManifest = {
  schemaVersion: number;
  purpose: string;
  bulletinId: string;
  version: number;
  snapshot: string;
  designs: { format: string; document?: unknown }[];
  rundown: { storyId: string; slug?: string; version: number; cues: unknown[] }[];
};

export async function fetchControlRundown(selection: ControlSelection, signal: AbortSignal, documents: boolean) {
  const { bulletinId, version, stories } = selection;
  const path = '/api/v1/bulletins/' + encodeURIComponent(bulletinId) + '/ograf-rundown?version=' + version +
    (documents ? '&includeDocuments=1' : '');
  const result = await apiFetch<{ data: ControlManifest }>(path, { signal, cache: 'no-store', redirect: 'error' });
  signal.throwIfAborted();
  const data = result?.data;
  if (!data || data.schemaVersion !== 1 || data.purpose !== 'REHEARSAL_ONLY' ||
      data.bulletinId !== bulletinId || data.version !== version || !Array.isArray(data.rundown) ||
      !data.rundown.length || data.rundown.length !== stories.length ||
      data.rundown.some((row, i) => row.storyId !== stories[i].id || row.version !== stories[i].version || !row.cues?.length) ||
      !Array.isArray(data.designs) || !data.designs.length ||
      (documents && data.designs.some(design => design.format !== 'madar-template-v1' || !design.document))) {
    throw new Error(stale);
  }
  return data;
}

export async function controlRundownFile(selection: ControlSelection, signal: AbortSignal) {
  return new Blob([JSON.stringify(await fetchControlRundown(selection, signal, true))], { type: 'application/json' });
}

export async function issueControlCode(selection: ControlSelection, signal: AbortSignal, follow = false) {
  if (window.location.protocol !== 'https:') throw new Error('افتح مدار عبر HTTPS لإنشاء رمز التسليم، أو نزّل ملف الكنترول.');
  const { version, snapshot } = await fetchControlRundown(selection, signal, false);
  if (!/^[a-f0-9]{64}$/.test(snapshot)) throw new Error(stale);
  const start = Date.now();
  const response = await apiFetch<{ token: string; expiresAt: string }>(
    '/api/v1/bulletins/' + encodeURIComponent(selection.bulletinId) + '/ograf-handoff',
    { method: 'POST', json: follow ? { version, snapshot, follow: true } : { version, snapshot }, signal, cache: 'no-store', redirect: 'error' });
  signal.throwIfAborted();
  if (!/^[a-f0-9]{64}$/.test(response?.token) || !Number.isFinite(Date.parse(response.expiresAt))) {
    throw new Error('تعذّر إنشاء رمز التسليم. أعد المحاولة.');
  }
  // Start the local countdown conservatively, without depending on the workstation's clock matching the server.
  const fragment = follow ? '/#madar-graphics-follow=' : '/#madar-graphics=';
  return { code: window.location.origin + fragment + response.token, deadline: start + 90_000, follow };
}

export async function revokeControlFollow(bulletinId: string, signal: AbortSignal) {
  return apiFetch<{ revoked: number }>('/api/v1/bulletins/' + encodeURIComponent(bulletinId) + '/ograf-disconnect',
    { method: 'POST', json: {}, signal, cache: 'no-store', redirect: 'error' });
}

// Static hosting can return the application HTML with HTTP 200 for an unpublished executable.
export async function controlWindowsFile(signal: AbortSignal, kind: 'graphics' | 'prompter' = 'graphics') {
  const missingProgram = kind === 'graphics' ? 'برنامج الكنترول غير متاح على هذا الخادم. اطلب من مسؤول المحطة نشر نسخة ويندوز.'
    : 'برنامج القارئ غير متاح على هذا الخادم. يمكنك استخدام كنترول الويب.';
  const response = await fetch(kind === 'graphics' ? controlProgramPath : '/downloads/MadarPrompter.exe',
    { signal, cache: 'no-store', redirect: 'error', credentials: 'same-origin' });
  if (response.status !== 200 || /html|json|^text\//i.test(response.headers.get('content-type') || '')) {
    await response.body?.cancel();
    throw new Error(missingProgram);
  }
  const file = await response.blob();
  const header = new DataView(await file.slice(0, 64).arrayBuffer());
  if (header.byteLength < 64 || header.getUint16(0) !== 0x4d5a) throw new Error(missingProgram);
  const pe = header.getUint32(60, true);
  if (pe < 64 || pe + 4 > file.size || new DataView(await file.slice(pe, pe + 4).arrayBuffer()).getUint32(0) !== 0x50450000) {
    throw new Error(missingProgram);
  }
  signal.throwIfAborted();
  return file;
}

export function saveControlFile(file: Blob, name: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

export type OgrafStudioArchiveKind = 'project' | 'export';

type StudioArchive = {
  kind: OgrafStudioArchiveKind;
  fileName: string;
  bytes: ArrayBuffer;
  baseRevision: number;
};

type StudioSession = {
  /** The configured trusted origin and the specific mounted iframe window. */
  origin: string;
  frame: object;
  nonce: string;
  revision: number;
};

const messageType = 'madar.ograf.artifact.v1';
const fields = new Set(['type', 'nonce', 'baseRevision', 'kind', 'fileName', 'bytes']);
const maxBytes = { project: 32 * 1024 * 1024, export: 64 * 1024 * 1024 } as const;

/**
 * Validates the in-memory handoff only; it does not authorise storage,
 * certify an archive's contents, or approve a template revision.
 */
export function readOgrafStudioArchive(
  event: { origin: string; source: object | null; data: unknown },
  session: StudioSession,
): StudioArchive | null {
  if (event.source !== session.frame || event.origin !== session.origin || !session.nonce ||
      !Number.isSafeInteger(session.revision) || session.revision < 0) return null;
  if (!event.data || typeof event.data !== 'object' || Array.isArray(event.data)) return null;
  const message = event.data as Record<string, unknown>;
  if (Object.keys(message).length !== fields.size || Object.keys(message).some(key => !fields.has(key))) return null;
  const { kind, fileName, bytes, baseRevision } = message;
  if (message.type !== messageType || message.nonce !== session.nonce || baseRevision !== session.revision) return null;
  if (kind !== 'project' && kind !== 'export') return null;
  if (typeof fileName !== 'string' || !fileName || fileName.length > 120 || fileName !== fileName.trim() ||
      fileName.startsWith('.') || /[\\/:\u0000-\u001f\u007f]/.test(fileName) ||
      !fileName.toLowerCase().endsWith(kind === 'project' ? '.ogs' : '.ograf.zip')) return null;
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength <= 0 || bytes.byteLength > maxBytes[kind]) return null;
  return { kind, fileName, bytes, baseRevision: session.revision };
}

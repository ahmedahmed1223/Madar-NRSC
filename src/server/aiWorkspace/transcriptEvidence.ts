import type { AiWorkspaceEvidenceReference } from '../../shared/aiWorkspaceGeneration';
import type { NewsroomDatabase } from '../db';
import { archiveProjectBinding, archiveRequest, readArchiveConnection } from '../mediaArchiveConnection';
import { archiveTranscriptPage } from '../mediaArchiveMedia';

// Resolve references against the signed archive, without persisting a second index.
export async function verifyTranscriptEvidence(db: NewsroomDatabase, userId: string,
  references: readonly AiWorkspaceEvidenceReference[]) {
  const refs = references.filter(ref => ref.kind === 'transcript');
  if (!refs.length) return true;
  try {
    const connection = readArchiveConnection(db);
    if (connection.state !== 'configured' || refs.some(ref => ref.binding !== archiveProjectBinding(connection.base))) return false;
    const signal = AbortSignal.timeout(8000);
    for (const q of new Set(refs.map(ref => ref.query))) {
      const params = new URLSearchParams({ q: q.normalize('NFC'), state: 'all' });
      const response = await archiveRequest(connection, userId, '/transcripts?' + params, { signal });
      if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
        await response.body?.cancel();
        return false;
      }
      const { items } = archiveTranscriptPage(await response.json());
      for (const ref of refs.filter(item => item.query === q)) {
        if (!items.some(item => item.materialId === ref.materialId && item.title.trim() === ref.title &&
            item.matches.some(match => match.startMs === ref.startMs && match.text.trim().slice(0, 500).trim() === ref.quote))) return false;
      }
    }
    const fresh = readArchiveConnection(db);
    return fresh.state === 'configured' && fresh.base.href === connection.base.href && fresh.key.equals(connection.key);
  } catch {
    return false;
  }
}

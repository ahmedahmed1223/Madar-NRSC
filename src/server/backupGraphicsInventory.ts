import type Database from 'better-sqlite3';
import { graphicsCandidateMetaPrefix, maxPrivateGraphicsPackageBytes, privateGraphicsDirectory, privateGraphicsRefPattern } from './graphicsCertificationArtifacts';

export const isPrivateGraphicsBackupPath = (relative: string) => {
  const prefix = privateGraphicsDirectory + '/';
  return relative.startsWith(prefix) && relative.endsWith('.zip') &&
    privateGraphicsRefPattern.test(relative.slice(prefix.length, -4));
};
export type BackupGraphicsEntry = { ref: string; path: string; bytes: number; sha256: string };

/** Only committed certification artifacts referenced by this exact snapshot. */
export function backupGraphicsInventory(db: Database.Database): BackupGraphicsEntry[] {
  const entries = new Map<string, BackupGraphicsEntry>();
  const rows = db.prepare("SELECT value FROM meta WHERE key GLOB ?").iterate(graphicsCandidateMetaPrefix + '*') as Iterable<{ value: string }>;
  for (const row of rows) {
    const candidates = JSON.parse(row.value);
    if (!Array.isArray(candidates)) throw new Error('Invalid graphics snapshot inventory');
    for (const candidate of candidates) {
      if (candidate?.state !== 'approved' && candidate?.state !== 'verified_evidence') continue;
      const ref = candidate.artifactRef;
      const bytes = candidate.evidence?.packageSize;
      const sha256 = candidate.evidence?.packageSha256;
      if (typeof ref !== 'string' || !privateGraphicsRefPattern.test(ref) ||
          !Number.isSafeInteger(bytes) || bytes < 1 || bytes > maxPrivateGraphicsPackageBytes ||
          typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Invalid committed graphics reference in snapshot');
      const entry = { ref, path: privateGraphicsDirectory + '/' + ref + '.zip', bytes, sha256 };
      const previous = entries.get(entry.path);
      if (previous && (previous.bytes !== bytes || previous.sha256 !== sha256)) throw new Error('Conflicting graphics snapshot references');
      entries.set(entry.path, entry);
    }
  }
  return [...entries.values()];
}

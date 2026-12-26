import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { canCreateInfographics } from '../media/graphicsStudioNavigation';
import type { MediaFile } from '../../types';
import { audioPath, MAX_AUDIO_BYTES } from './sourcePolicy';
import { decodeTrack } from './projectFile';
import type { Track, Tracks } from './transport';

export type LibraryPin = { scope:string; id:string; version:number; expiresAt?:string };

export function audioScope() {
  try {
    const user = apiService.getCurrentUser();
    const scope = dataStore.foregroundScope(user.id);
    if (scope && canCreateInfographics(user)) return JSON.stringify([scope,user.stationId,user.departmentId]);
  } catch { /* Session closed. */ }
}

function current(pin: LibraryPin, seconds = 0) {
  if (!pin.scope || pin.scope !== audioScope()) return;
  const row = dataStore.confirmedRow('media',pin.id);
  if (!row || row.v !== pin.version) return;
  const asset = row.d as MediaFile;
  const path = audioPath(asset,new Date(),new Date(Date.now()+seconds*1000));
  return path ? {asset,path} : undefined;
}

export function mayUseAudio(tracks: Tracks, seconds = 0) {
  return Object.values(tracks).every(t => !t?.library || !!current(t.library,seconds));
}

export async function importLibraryAudio(pin: LibraryPin, signal: AbortSignal): Promise<Track> {
  const selected = current(pin);
  if (!selected) throw Error();
  // Use the authenticated media download endpoint only. Never follow asset redirects.
  const response = await fetch(selected.path + '?download=1', {
    method:'GET', mode:'same-origin', credentials:'same-origin', redirect:'error', cache:'no-store', signal,
  });
  const type = response.headers.get('content-type')?.split(';')[0].trim() || '';
  if (response.status !== 200 || !response.body || !/^audio\/[a-z0-9.+-]+$/i.test(type) ||
    Number(response.headers.get('content-length')) > MAX_AUDIO_BYTES) {
    await response.body?.cancel();
    throw Error();
  }
  const reader = response.body.getReader();
  const parts: BlobPart[] = [];
  let total = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > MAX_AUDIO_BYTES) { await reader.cancel(); throw Error(); }
      parts.push(chunk.value);
    }
  } finally { reader.releaseLock(); }
  signal.throwIfAborted();
  const file = new File(parts, selected.asset.fileName || 'madar.audio', {type});
  const track = await decodeTrack(file);
  signal.throwIfAborted();
  if (!current(pin)) throw Error();
  return { ...track, library:pin };
}

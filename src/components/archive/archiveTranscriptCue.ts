export function transcriptTimecode(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const milliseconds = ms % 1000;
  const pair = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(minutes / 60);
  return `${hours ? pair(hours) + ':' : ''}${pair(minutes % 60)}:${pair(seconds % 60)}${milliseconds ? '.' + String(milliseconds).padStart(3, '0') : ''}`;
}

// The address carries only a source identifier, material ID and exact millisecond offset.
export function transcriptCuePath(binding: string, materialId: string, startMs: number) {
  return '/media-archive/' + encodeURIComponent(`cue:${binding}:${startMs}:${materialId}`);
}

export function parseTranscriptCue(address: string) {
  const match = /^cue:([a-f0-9]{64}):(0|[1-9][0-9]{0,15}):([\w:.-]{1,200})$/.exec(address);
  if (!match || match[3] === '.' || match[3] === '..') return;
  const startMs = Number(match[2]);
  if (!Number.isSafeInteger(startMs)) return;
  return { binding: match[1]!, startMs, id: match[3]! };
}

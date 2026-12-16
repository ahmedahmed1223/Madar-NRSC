export type ProjectExcerpt = { id: string; title: string; binding: string; startMs: number; endMs: number };

/** A rejected excerpt stays in the picker. Preserve the order and in/out points of every accepted one. */
export async function reviewExcerpts(clips: ProjectExcerpt[], binding: string | undefined,
  read: (item: ProjectExcerpt) => Promise<{ materialId: string; canPlay: boolean }>) {
  const allowed: ProjectExcerpt[] = [];
  const rejected: ProjectExcerpt[] = [];
  for (const clip of clips) {
    if (!binding || clip.binding !== binding || !Number.isSafeInteger(clip.startMs) || !Number.isSafeInteger(clip.endMs)
      || clip.startMs < 0 || clip.endMs <= clip.startMs) { rejected.push(clip); continue; }
    try {
      const item = await read(clip);
      if (item.materialId !== clip.id || !item.canPlay) rejected.push(clip);
      else allowed.push(clip);
    } catch { rejected.push(clip); }
  }
  return { allowed, rejected };
}

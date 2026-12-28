import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Only verified playlist digests and design identities enter the local file.
// Neither the launcher nor a graphic chooses a path, cue index or package key.
const maxBytes = 128 * 1024;
const validLayer = value => Number.isInteger(value) && value >= 0 && value <= 99;

async function load(file, digest, vault, designs) {
  const info = await stat(file).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!info) return new Map();
  if (!info.isFile() || info.size > maxBytes) throw Error();
  const { result } = await vault.decryptStringAsync(await readFile(file));
  const data = JSON.parse(result);
  if (data?.version !== 1 || data.digest !== digest || !Array.isArray(data.entries)) throw Error();
  const preferences = new Map();
  for (const entry of data.entries) {
    if (!designs.has(entry?.file) || !validLayer(entry.layer) || preferences.has(entry.file)) throw Error();
    preferences.set(entry.file, entry.layer);
  }
  return preferences;
}

async function save(directory, vault, { file, digest }, entries) {
  const bytes = await vault.encryptStringAsync(JSON.stringify({ version: 1, digest, entries }));
  if (!bytes.length || bytes.length > maxBytes) throw Error();
  await mkdir(directory, { recursive: true });
  const temporary = file + '.' + randomUUID() + '.part';
  try {
    await writeFile(temporary, bytes, { flag: 'wx', flush: true });
    await rename(temporary, file);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

// A primary cue may also move from layer zero. Recheck the complete timed
// schedule for each story, including the primary, on the proposed layers.
function conflict(list, layers) {
  const stories = new Map();
  for (const { index, cue } of list.timed) {
    let ends = stories.get(cue.storyId);
    if (!ends) stories.set(cue.storyId, ends = new Map());
    const layer = layers[index];
    if (ends.get(layer) > cue.startMs) return layer;
    ends.set(layer, cue.startMs + cue.durationMs);
  }
}

export async function planPlaylistLayers(directory, digests, vault, { playlists, packages, cues }) {
  if (digests.length !== playlists.length || digests.some(value => !/^[a-f0-9]{64}$/.test(value))) {
    throw Error('Expected verified playlists');
  }
  let canSave = false, hasSaved = false, readError = false, count = 0;
  try { canSave = await vault.isAsyncEncryptionAvailable(); } catch { /* Session-only choices remain available. */ }
  const positions = [];
  const plans = [];
  for (const [number, { first, count: size, name }] of playlists.entries()) {
    const digest = digests[number];
    const file = join(directory, digest + '.bin');
    const designs = new Map(), timed = [];
    for (let index = first; index < first + size; index++) {
      const cue = cues[index];
      if (!designs.has(cue.file)) designs.set(cue.file, {
        position: count++, name: packages.get(cue.file).name, original: new Set(), count: 0,
      });
      const row = designs.get(cue.file);
      row.original.add(cue.layer);
      row.count++;
      positions[index] = row.position;
      if (cue.startMs != null) timed.push({ index, cue });
    }
    timed.sort((a, b) => a.cue.startMs - b.cue.startMs);
    let saved = new Map();
    try { saved = await load(file, digest, vault, designs); }
    catch { canSave = false; readError = true; } // Never overwrite unreadable preferences.
    hasSaved ||= saved.size > 0;
    plans.push({ digest, file, designs, timed, name, saved });
  }
  return {
    canSave, hasSaved, readError,
    lists: plans.map(plan => ({
      name: plan.name,
      designs: Array.from(plan.designs, ([key, row]) => ({
        name: row.name, original: [...row.original], count: row.count,
        preferred: plan.saved.get(key) ?? null,
      })),
    })),
    async apply(values, remember) {
      if (!Array.isArray(values) || values.length !== count || typeof remember !== 'boolean' ||
          positions.some(i => values[i] !== null && !validLayer(values[i]))) {
        return { error: 'أدخل رقمًا صحيحًا من 0 إلى 99 أو اترك الحقل فارغًا.' };
      }
      const layers = cues.map((cue, i) => values[positions[i]] ?? cue.layer);
      for (const [index, plan] of plans.entries()) {
        const layer = conflict(plan, layers);
        if (layer != null) return { error: 'يتزامن ظهور شارتين على الطبقة ' + layer +
          ' في القائمة ' + (index + 1) + '. اختر طبقة أخرى أو استعد طبقات الحزمة.' };
      }
      if (remember) {
        if (!canSave) return { error: 'الحفظ غير متاح. افتح لهذه الجلسة فقط.' };
        try {
          for (const plan of plans) {
            const entries = [];
            for (const [file, row] of plan.designs) {
              const layer = values[row.position];
              if (layer !== null) entries.push({ file, layer });
            }
            if (entries.length || plan.saved.size) await save(directory, vault, plan, entries);
          }
        } catch {
          return { error: 'تعذّر حفظ تفضيلات بعض القوائم. أعد المحاولة أو افتح لهذه الجلسة فقط.' };
        }
      }
      return { layers };
    },
  };
}

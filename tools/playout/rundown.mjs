import { studioIdentity } from './model.mjs';

// Pure import of editorial metadata. A local file cannot grant a media link,
// download permission, schedule, or playback command.
function label(value) {
  return typeof value === 'string' && value.length <= 240 && value.trim() &&
    !/[<>\\/\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]|\b(?:file|javascript|https?|data):/iu.test(value);
}

function mediaNameValid(name) {
  return label(name) && name === name.trim() &&
    !/[:*?"|]|\.$|%(?:2e|2f|5c|3a)/i.test(name) &&
    !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i.test(name);
}

export function parseRundown(text) {
  let data;
  try {
    if (typeof text !== 'string') throw new TypeError();
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw Error('تعذّرت قراءة ملف النشرة. تحقّق من صيغة JSON.');
  }

  // A combined .madar.json may also contain prompter items and graphics cues.
  // Never fall back to those fields when the designated playout section is invalid.
  const local = data?.playout !== undefined;
  const section = local && !Array.isArray(data.playout) ? data.playout : null;
  const items = local ? (section ? section.items : data.playout) : data?.items;
  const title = data?.title ?? (local ? data.bulletinTitle ?? section?.title : undefined);
  if (!label(title) || !Array.isArray(items) || !items.length || items.length > 5000)
    throw Error('تحقّق من عنوان النشرة وقائمة مواد التشغيل. الحد الأقصى ٥٠٠٠ مادة.');

  const explicit = [data.bulletinId, data.showId, section?.showId].filter(value => value !== undefined);
  // Episode IDs can represent a segment plus a media key, not a bulletin story.
  const bulletin = [data, section].every(part => !part?.episodeId &&
    (part?.kind === undefined || part.kind === 'bulletin' || part.kind === 'BULLETIN'));
  const showId = bulletin &&
    explicit.every(value => value === explicit[0]) ? explicit[0] : undefined;
  const ids = new Set();
  const rows = items.map((item, i) => {
    const invalid = reason => { throw Error('المادة رقم ' + (i + 1) + ' — ' + reason); };
    if (!label(item?.title)) invalid('راجع عنوان المادة.');
    const { id: itemId = '', mediaName = '', end = 'hold', kind = local && mediaName === '' ? 'placeholder' : undefined } = item;
    const placeholder = local && kind === 'placeholder';
    const duration = placeholder && item.duration === undefined ? 0 : item.duration;
    if (!placeholder && !['video', 'audio', 'image'].includes(kind)) invalid('نوع الوسيط غير صالح.');
    if (mediaName === '' ? !placeholder : !mediaNameValid(mediaName)) invalid('أدخل اسم الملف وحده دون مسار.');
    if (!Number.isFinite(duration) || duration > 86400 || duration < 0 || (!placeholder && duration === 0))
      invalid('راجع مدة المادة بالثواني.');
    if (!['hold', 'next', 'loop', 'cue'].includes(end)) invalid('خيار نهاية المادة غير صالح.');
    if (itemId !== '') {
      if (typeof itemId !== 'string' || !/^[\w.:-]{1,257}$/.test(itemId) || ids.has(itemId))
        invalid('معرّف المادة غير صالح أو مكرّر.');
      ids.add(itemId);
    }
    const sync = studioIdentity(showId, itemId);
    return { title: item.title.trim(), mediaName, kind, duration, end, itemId, ...(sync && { sync }) };
  });
  return { title: title.trim(), rows };
}

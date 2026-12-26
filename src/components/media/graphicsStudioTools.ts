import { ografCanvasSizes, parseOgrafTemplateDocument, type OgrafTemplateDocument as Doc, type OgrafTemplateLayer as Layer } from '../../shared/ografTemplateDocument';

export type Arrangement = 'left' | 'right' | 'top' | 'bottom' | 'across' | 'down';

export function arrangeLayers(doc: Doc, selected: Set<string>, mode: Arrangement): Doc {
  const horizontal = mode === 'left' || mode === 'right' || mode === 'across';
  const axis = horizontal ? 'x' : 'y';
  const size = horizontal ? 'width' : 'height';
  const layers = doc.layers.filter(l => selected.has(l.id) && !l.locked).sort((a, b) => a[axis] - b[axis]);
  if (layers.length < 2) return doc;
  const first = layers[0][axis];
  const last = Math.max(...layers.map(l => l[axis] + l[size]));
  const gap = (last - first - layers.reduce((n, l) => n + l[size], 0)) / (layers.length - 1);
  const distribute = mode === 'across' || mode === 'down';
  if (distribute && gap < 0) return doc;
  let cursor = first;
  const positions = new Map<string, number>();
  for (const layer of layers) {
    positions.set(layer.id, distribute ? Math.round(cursor) : mode === 'right' || mode === 'bottom' ? last - layer[size] : first);
    cursor += layer[size] + gap;
  }
  return { ...doc, layers: doc.layers.map(l => positions.has(l.id) ? { ...l, [axis]: positions.get(l.id)! } : l) };
}

export function moveSelection(doc: Doc, target: string, selected: Set<string>, x: number, y: number): Doc {
  const current = doc.layers.find(l => l.id === target);
  if (!current || current.locked) return doc;
  const moving = doc.layers.filter(l => (current.group && current.group === l.group) ||
    (selected.has(target) && selected.has(l.id)) || l.id === target);
  if (moving.some(l => l.locked)) return doc;
  const size = ografCanvasSizes[doc.aspectRatio];
  let dx = x - current.x, dy = y - current.y;
  for (const l of moving) {
    dx = Math.max(-l.x, Math.min(dx, size.width - l.width - l.x));
    dy = Math.max(-l.y, Math.min(dy, size.height - l.height - l.y));
  }
  if (!dx && !dy) return doc;
  return { ...doc, layers: doc.layers.map(l => moving.includes(l) ? { ...l, x: l.x + dx, y: l.y + dy,
    ...(l.frames && { frames: l.frames.map(f => ({ ...f, x: Math.max(0, Math.min(size.width - l.width, f.x + dx)),
      y: Math.max(0, Math.min(size.height - l.height, f.y + dy)) })) }) } : l) };
}

export const motionStyles = {
  'ظهور هادئ': { entrance: 'fade', entranceMs: 400, exit: 'fade', exitMs: 300, easing: 'smooth' },
  'عنوان متحرّك': { entrance: 'slideRight', entranceMs: 350, exit: 'slideUp', exitMs: 220, easing: 'easeOut' },
  'كشف الشريط': { entrance: 'reveal', entranceMs: 500, exit: 'reveal', exitMs: 350, easing: 'linear' },
  'تعريف ضيف': { entrance: 'slideUp', entranceMs: 460, exit: 'fade', exitMs: 280, easing: 'smooth' },
  'تنبيه سريع': { entrance: 'slideRight', entranceMs: 160, exit: 'slideRight', exitMs: 160, easing: 'easeOut' },
  'كشف تدريجي': { entrance: 'reveal', entranceMs: 800, exit: 'fade', exitMs: 450, easing: 'smooth' },
  'صعود متدرّج': { entrance: 'slideUp', entranceMs: 540, exit: 'slideUp', exitMs: 480, easing: 'smooth' },
  'بلا حركة': { entrance: undefined, entranceMs: undefined, exit: undefined, exitMs: undefined, easing: undefined },
} as const;

export function applyMotion(doc: Doc, selected: Set<string>, name: keyof typeof motionStyles): Doc {
  const preset = motionStyles[name];
  return { ...doc, layers: doc.layers.map(l => {
    if (l.locked || !selected.has(l.id)) return l;
    const span = l.endMs - l.startMs;
    if (!preset.entrance) return { ...l, ...preset, frames: undefined,
      ...(l.kind === 'text' && (l.textMode === 'words' || l.textMode === 'ticker') && { textMode: undefined, textMs: undefined }) };
    if (span < 160) throw new Error('تحتاج حركتا الدخول والخروج إلى ١٦٠ مللي ثانية على الأقل.');
    const entranceMs = Math.min(preset.entranceMs, Math.floor(span / 2));
    return { ...l, ...preset, entranceMs, exitMs: Math.min(preset.exitMs, span - entranceMs) };
  }) };
}

export function copyGraphicMotion(layer: Layer) {
  const { entrance, entranceMs, exit, exitMs, easing, frames, scale, rotation } = layer;
  return { entrance, entranceMs, exit, exitMs, easing, scale, rotation,
    ...(layer.kind === 'text' && (layer.textMode === 'words' || layer.textMode === 'ticker') &&
      { textMode: layer.textMode, textMs: layer.textMs }),
    frames: frames?.map(f => ({ ...f, x: f.x - layer.x, y: f.y - layer.y })) };
}

export type Motion = ReturnType<typeof copyGraphicMotion>;
export type StudioClipboard = { layers?: Doc; motion?: Motion };

export function pasteGraphicMotion(doc: Doc, ids: Set<string>, motion: Motion): Doc {
  const layers = doc.layers.map(l => {
    if (!ids.has(l.id)) return l;
    if (l.locked) throw new Error('افتح قفل الطبقات المحددة قبل لصق الحركة.');
    if ((motion.entranceMs ?? 0) + (motion.exitMs ?? 0) > l.endMs - l.startMs) throw new Error('مدّة الطبقة أقصر من الحركة المنسوخة.');
    if (motion.textMode && (l.kind !== 'text' || l.textMode === 'clockLocal' || l.textMode === 'clockUtc'))
      throw new Error('تُطبّق حركة الكلمات والشريط على طبقات النص فقط.');
    const { entrance, entranceMs, exit, exitMs, easing, frames, rotation, scale } = motion;
    return { ...l, entrance, entranceMs, exit, exitMs, easing, rotation, scale,
      ...(motion.textMode && { textMode: motion.textMode, textMs: motion.textMs }),
      frames: frames?.map(f => ({ ...f, x: f.x + l.x, y: f.y + l.y })) };
  });
  return parseOgrafTemplateDocument({ ...doc, layers });
}

// IDs, groups and bound fields belong to the target document. Preserve links only within the copy.
export function pasteGraphicLayers(doc: Doc, source: Layer[]) {
  const fields = new Set(doc.layers.flatMap(l => l.kind === 'text' && l.field ? [l.field] : []));
  const links = new Map<string, string>();
  const groups = new Map<string, string>();
  const layers = source.map(layer => {
    const copy = { ...layer, id: 'l' + crypto.randomUUID() };
    if (layer.group) {
      if (!groups.has(layer.group)) groups.set(layer.group, 'g' + crypto.randomUUID());
      copy.group = groups.get(layer.group);
    }
    if (copy.kind === 'text' && copy.field) {
      if (!links.has(copy.field)) {
        const key = fields.has(copy.field) ? 'f' + crypto.randomUUID().replaceAll('-', '').slice(0, 30) : copy.field;
        links.set(copy.field, key);
        fields.add(key);
      }
      copy.field = links.get(copy.field);
    }
    return copy;
  });
  if (fields.size > 16) throw new Error('يتجاوز اللصق حدّ 16 حقلًا.');
  return parseOgrafTemplateDocument({ ...doc, layers: [...doc.layers, ...layers] });
}

// Compile data elements to bounded, editable native layers. No client-only renderer or network links.
export function dataGraphic(ratio: Doc['aspectRatio'], mode: 'chart' | 'counter' | 'table', input: string, accent: string): Layer[] {
  const { width, height } = ografCanvasSizes[ratio];
  const group = 'g' + crypto.randomUUID();
  const label = (value: string, y: number, startMs: number, endMs: number): Extract<Layer, { kind: 'text' }> => ({
    kind: 'text', group, id: 'l' + crypto.randomUUID(), x: 100, y, width: width - 200, height: 74,
    alignment: 'right', direction: 'rtl', color: '#ffffff', fontSize: 50, value, startMs, endMs,
  });
  const normalize = (value: string) => value.replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).replace('٫', '.');
  if (mode === 'table') {
    const separator = input.includes('\t') ? '\t' : input.includes('|') ? '|' : /[,،]/;
    const rows = input.trim().split(/\r?\n/).map(line => line.split(separator).map(cell => cell.trim()));
    const columns = rows[0].length;
    if (rows.length < 2 || rows.length > 8 || columns < 2 || columns > 5 ||
        rows.some(row => row.length !== columns || row.some(cell => !cell.length || cell.length > 80)))
      throw new Error('استخدم ٢ إلى ٨ صفوف متساوية من ٢ إلى ٥ خلايا. الحدّ ٨٠ حرفًا للخلية ولا تُقبل الخلايا الفارغة.');
    const cellWidth = Math.floor((width - 160) / columns);
    const layers: Layer[] = [];
    rows.forEach((row, i) => {
      const y = Math.floor((height - rows.length * 92) / 2) + i * 92;
      layers.push({ kind: 'shape', group, id: 'l' + crypto.randomUUID(), x: 80, y, width: cellWidth * columns, height: 90,
        color: i === 0 ? accent : i % 2 ? '#20324a' : '#142237', startMs: 0, endMs: 10000 });
      row.forEach((cell, j) => layers.push({ ...label(cell, y, 0, 10000), x: 90 + (columns - j - 1) * cellWidth,
        width: cellWidth - 20, height: 90, alignment: 'center', fontSize: 42, autoFit: true }));
    });
    return parseOgrafTemplateDocument({ schemaVersion: 1, aspectRatio: ratio, name: 'جدول', layers }).layers;
  }
  if (mode === 'counter') {
    const target = Number(normalize(input.trim()));
    if (!input.trim() || !Number.isSafeInteger(target) || target < 1 || target > 999999999) throw new Error('أدخل عددًا صحيحًا موجبًا حتى تسعة أرقام.');
    const steps = Math.min(target, 10);
    return Array.from({ length: steps + 1 }, (_, i) => ({
      ...label(String(Math.round(target * i / steps)), Math.round(height * .42), i * 140, i === steps ? 10000 : (i + 1) * 140),
      alignment: 'center' as const, color: accent, fontSize: 132, height: 180,
    }));
  }
  const rows = input.trim().split(/\r?\n/).map(line => {
    const match = /^(.{1,60})[:،,]\s*(\d+(?:\.\d+)?)$/.exec(normalize(line.trim()));
    if (!match || !match[1].trim() || Number(match[2]) > 1e12) throw new Error('اكتب اسم البند ثم فاصلة وقيمة موجبة في كل سطر.');
    return { name: match[1].trim(), value: Number(match[2]) };
  });
  const peak = Math.max(...rows.map(row => row.value));
  if (!peak || rows.length < 2 || rows.length > 6) throw new Error('أدخل من بندين إلى ستة وقيمة واحدة أكبر من الصفر على الأقل.');
  const layers: Layer[] = [];
  rows.forEach(({ name, value }, i) => {
    const y = Math.round((height - rows.length * 118) / 2) + i * 118;
    const bar = Math.round((width - 200) * value / peak);
    const startMs = i * 150;
    layers.push({ ...label(name + ' · ' + value, y, startMs, 10000), entrance: 'fade', entranceMs: 240 });
    if (bar) layers.push({ kind: 'shape', color: accent, id: 'l' + crypto.randomUUID(), group,
      x: width - 100 - bar, y: y + 78, width: bar, height: 26, startMs, endMs: 10000, entrance: 'reveal', entranceMs: 600 });
  });
  return layers;
}

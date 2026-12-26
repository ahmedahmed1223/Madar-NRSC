import { ografCanvasSizes, type OgrafTemplateDocument as Doc, type OgrafTemplateLayer as Layer } from '../../shared/ografTemplateDocument';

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
  return { ...doc, layers: doc.layers.map(l => moving.includes(l) ? { ...l, x: l.x + dx, y: l.y + dy } : l) };
}

export const motionStyles = {
  'ظهور هادئ': { entrance: 'fade', entranceMs: 400, exit: 'fade', exitMs: 300, easing: 'smooth' },
  'عنوان متحرّك': { entrance: 'slideRight', entranceMs: 350, exit: 'slideUp', exitMs: 220, easing: 'easeOut' },
  'كشف الشريط': { entrance: 'reveal', entranceMs: 500, exit: 'reveal', exitMs: 350, easing: 'linear' },
  'بلا حركة': { entrance: undefined, entranceMs: undefined, exit: undefined, exitMs: undefined, easing: undefined },
} as const;

export function applyMotion(doc: Doc, selected: Set<string>, name: keyof typeof motionStyles): Doc {
  const preset = motionStyles[name];
  return { ...doc, layers: doc.layers.map(l => {
    if (l.locked || !selected.has(l.id)) return l;
    const span = l.endMs - l.startMs;
    if (!preset.entrance) return { ...l, ...preset };
    if (span < 160) throw new Error('تحتاج حركتا الدخول والخروج إلى ١٦٠ مللي ثانية على الأقل.');
    const entranceMs = Math.min(preset.entranceMs, Math.floor(span / 2));
    return { ...l, ...preset, entranceMs, exitMs: Math.min(preset.exitMs, span - entranceMs) };
  }) };
}

// Compile data elements to bounded, editable native layers. No client-only renderer or network links.
export function dataGraphic(ratio: Doc['aspectRatio'], mode: 'chart' | 'counter', input: string, accent: string): Layer[] {
  const { width, height } = ografCanvasSizes[ratio];
  const group = 'g' + crypto.randomUUID();
  const label = (value: string, y: number, startMs: number, endMs: number): Layer => ({
    kind: 'text', group, id: 'l' + crypto.randomUUID(), x: 100, y, width: width - 200, height: 74,
    alignment: 'right', direction: 'rtl', color: '#ffffff', fontSize: 50, value, startMs, endMs,
  });
  const normalize = (value: string) => value.replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).replace('٫', '.');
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

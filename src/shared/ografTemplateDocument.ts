// Data-only graphics authored in Madar. Deliberately independent of the legacy story cue.
export const ografCanvasSizes = {
  '16:9': { width: 1920, height: 1080 },
  '9:16': { width: 1080, height: 1920 },
} as const;

type AspectRatio = keyof typeof ografCanvasSizes;
type LayerBase = {
  id: string; x: number; y: number; width: number; height: number;
  startMs: number; endMs: number;
};
export type OgrafTemplateLayer = LayerBase & (
  | { kind: 'shape'; color: string }
  | { kind: 'image'; mediaId: string }
  | { kind: 'text'; value: string; field?: string; color: string; fontSize: number; alignment: 'left' | 'center' | 'right'; direction: 'ltr' | 'rtl' }
);
export type OgrafTemplateDocument = {
  schemaVersion: 1; name: string; aspectRatio: AspectRatio; layers: OgrafTemplateLayer[];
};

const invalid = (field: string): never => { throw new TypeError('حقل غير صالح في قالب الجرافيك: ' + field); };

function record(input: unknown): Record<string, unknown> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return invalid('البيانات');
  const proto = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) return invalid('البيانات');
  return input as Record<string, unknown>;
}

function keys(value: Record<string, unknown>, allowed: readonly string[]) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) invalid('بنية القالب');
}

function text(input: unknown, max: number, label: string): string {
  if (typeof input !== 'string' || !input.trim() || input.length > max || /[\u0000-\u001f\u007f]/.test(input)) return invalid(label);
  return input;
}

function pattern(input: unknown, match: RegExp, label: string): string {
  if (typeof input !== 'string' || !match.test(input)) return invalid(label);
  return input;
}

function integer(input: unknown, lo: number, hi: number, label: string): number {
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < lo || input > hi) return invalid(label);
  return input;
}

const baseKeys = ['kind', 'id', 'x', 'y', 'width', 'height', 'startMs', 'endMs'];

function layer(input: unknown, canvas: { width: number; height: number }): OgrafTemplateLayer {
  const value = record(input);
  const x = integer(value.x, 0, canvas.width - 1, 'الموضع الأفقي');
  const y = integer(value.y, 0, canvas.height - 1, 'الموضع الرأسي');
  const startMs = integer(value.startMs, 0, 86_399_999, 'وقت الظهور');
  const base = {
    id: pattern(value.id, /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, 'معرّف الطبقة'),
    x, y, startMs,
    width: integer(value.width, 1, canvas.width - x, 'العرض'),
    height: integer(value.height, 1, canvas.height - y, 'الارتفاع'),
    endMs: integer(value.endMs, startMs + 1, 86_400_000, 'وقت الاختفاء'),
  };
  const color = () => pattern(value.color, /^#[0-9a-fA-F]{6}$/, 'اللون');
  switch (value.kind) {
    case 'shape':
      keys(value, [...baseKeys, 'color']);
      return { ...base, kind: value.kind, color: color() };
    case 'image':
      keys(value, [...baseKeys, 'mediaId']);
      return { ...base, kind: value.kind, mediaId: pattern(value.mediaId, /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/, 'مادة من المكتبة') };
    case 'text': {
      keys(value, [...baseKeys, 'value', 'field', 'color', 'fontSize', 'alignment', 'direction']);
      const { alignment, direction } = value;
      if (alignment !== 'left' && alignment !== 'center' && alignment !== 'right') return invalid('المحاذاة');
      if (direction !== 'rtl' && direction !== 'ltr') return invalid('اتجاه النص');
      const field = value.field === undefined ? undefined : pattern(value.field, /^[A-Za-z][A-Za-z0-9_]{0,31}$/, 'حقل التحرير');
      return { ...base, kind: value.kind, value: text(value.value, 240, 'النص'), ...(field === undefined ? {} : { field }),
        color: color(), fontSize: integer(value.fontSize, 8, 240, 'حجم الخط'), alignment, direction };
    }
    default: return invalid('نوع الطبقة');
  }
}

export function parseOgrafTemplateDocument(input: unknown): OgrafTemplateDocument {
  const value = record(input);
  keys(value, ['schemaVersion', 'name', 'aspectRatio', 'layers']);
  const { schemaVersion, aspectRatio } = value;
  if (schemaVersion !== 1) return invalid('إصدار القالب');
  if (aspectRatio !== '16:9' && aspectRatio !== '9:16') return invalid('نسبة أبعاد اللوحة');
  if (!Array.isArray(value.layers) || value.layers.length > 48) return invalid('عدد الطبقات');
  const ids = new Set<string>();
  const layers = value.layers.map(item => {
    const result = layer(item, ografCanvasSizes[aspectRatio]);
    if (ids.has(result.id)) return invalid('معرّف طبقة مكرر');
    ids.add(result.id);
    return result;
  });
  return { schemaVersion, name: text(value.name, 100, 'اسم القالب'), aspectRatio, layers };
}

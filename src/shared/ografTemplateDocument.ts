// Data-only graphics authored in Madar. Deliberately independent of the legacy story cue.
export const ografCanvasSizes = {
  '16:9': { width: 1920, height: 1080 },
  '9:16': { width: 1080, height: 1920 },
} as const;

type AspectRatio = keyof typeof ografCanvasSizes;
export type GraphicEntrance = 'fade' | 'slideRight' | 'slideUp' | 'reveal';
export type GraphicEasing = 'linear' | 'smooth' | 'easeOut';
export type GraphicTextMode = 'ticker' | 'words' | 'clockLocal' | 'clockUtc';
type Transform = { scale?: number; rotation?: number };
export type GraphicKeyframe = Transform & { at: number; x: number; y: number; opacity: number };
type LayerBase = Transform & {
  id: string; x: number; y: number; width: number; height: number;
  startMs: number; endMs: number;
  entrance?: GraphicEntrance;
  entranceMs?: number;
  exit?: GraphicEntrance;
  exitMs?: number;
  easing?: GraphicEasing;
  opacity?: number;
  group?: string;
  locked?: boolean;
  frames?: GraphicKeyframe[];
};
export type OgrafTemplateLayer = LayerBase & (
  | { kind: 'shape'; color: string }
  | { kind: 'image'; mediaId: string }
  | { kind: 'logo'; png: string; clipMs?: number }
  | { kind: 'text'; value: string; field?: string; fieldLabel?: string; fieldMin?: number; fieldMax?: number; fieldRequired?: boolean;
      textMode?: GraphicTextMode; textMs?: number; autoFit?: boolean;
      color: string; fontSize: number; alignment: 'left' | 'center' | 'right'; direction: 'ltr' | 'rtl' }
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

const baseKeys = ['kind', 'id', 'x', 'y', 'width', 'height', 'startMs', 'endMs', 'entrance', 'entranceMs',
  'exit', 'exitMs', 'easing', 'opacity', 'group', 'locked', 'frames', 'scale', 'rotation'];
const fieldKeys = ['fieldMin', 'fieldMax', 'fieldLabel', 'fieldRequired'];

function transform(value: Record<string, unknown>): Transform {
  return {
    ...(value.rotation !== undefined && { rotation: integer(value.rotation, -720, 720, 'زاوية الدوران') }),
    ...(value.scale !== undefined && { scale: integer(value.scale, 1, 400, 'نسبة الحجم') }),
  };
}

// A small, local raster only. No URLs, SVG, scripts or remote media identifiers.
function graphicLogo(input: unknown, clip = false) {
  if (typeof input !== 'string' || input.length > 349528 || input.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(input)) return invalid('صورة الشعار');
  const bytes = Uint8Array.from(atob(input), c => c.charCodeAt(0));
  if (bytes.length < 57 || bytes.length > 262144 || ![137,80,78,71,13,10,26,10].every((v,i) => bytes[i] === v)) return invalid('صورة الشعار');
  const data = new DataView(bytes.buffer);
  const width = data.getUint32(16), height = data.getUint32(20);
  if (clip && (width % 4 || height % 4)) return invalid('أبعاد إطارات الفيديو');
  if (!width || !height || width > 1024 || height > 1024 || data.getUint32(8) !== 13 || bytes[24] !== 8 ||
      ![2,6].includes(bytes[25]) || bytes[26] || bytes[27] || bytes[28]) return invalid('أبعاد الشعار');
  let pixels = false;
  for (let i = 8; i + 12 <= bytes.length;) {
    const type = String.fromCharCode(...bytes.subarray(i + 4, i + 8));
    const length = data.getUint32(i);
    if (i === 8 ? type !== 'IHDR' : !['IDAT', 'IEND', 'sRGB', 'pHYs', 'gAMA', 'cHRM'].includes(type)) return invalid('محتوى الشعار');
    if (type === 'IEND') return pixels && length === 0 && i + 12 === bytes.length ? input : invalid('خاتمة الشعار');
    if (type === 'IDAT' && length) pixels = true;
    i += length + 12;
  }
  return invalid('بيانات الشعار');
}

function layer(input: unknown, canvas: { width: number; height: number }): OgrafTemplateLayer {
  const value = record(input);
  const x = integer(value.x, 0, canvas.width - 1, 'الموضع الأفقي');
  const y = integer(value.y, 0, canvas.height - 1, 'الموضع الرأسي');
  const startMs = integer(value.startMs, 0, 86_399_999, 'وقت الظهور');
  const entrance = value.entrance;
  if (entrance !== undefined && entrance !== 'fade' && entrance !== 'slideRight' && entrance !== 'slideUp' && entrance !== 'reveal') return invalid('حركة الطبقة');
  if (entrance === undefined && value.entranceMs !== undefined) return invalid('مدة الحركة');
  const { exit, easing, locked } = value;
  if (exit !== undefined && exit !== 'fade' && exit !== 'slideRight' && exit !== 'slideUp' && exit !== 'reveal') return invalid('حركة الخروج');
  if (exit === undefined && value.exitMs !== undefined) return invalid('مدة الخروج');
  if (easing !== undefined && easing !== 'linear' && easing !== 'smooth' && easing !== 'easeOut') return invalid('تسارع الحركة');
  if (locked !== undefined && typeof locked !== 'boolean') return invalid('قفل الطبقة');
  const base: LayerBase = {
    id: pattern(value.id, /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, 'معرّف الطبقة'),
    x, y, startMs, ...transform(value),
    ...(entrance && { entrance: entrance as GraphicEntrance, entranceMs: integer(value.entranceMs, 80, 3000, 'مدة الحركة') }),
    ...(exit && { exit: exit as GraphicEntrance, exitMs: integer(value.exitMs, 80, 3000, 'مدة الخروج') }),
    ...(easing && { easing: easing as GraphicEasing }),
    ...(locked !== undefined && { locked: locked as boolean }),
    ...(value.opacity !== undefined && { opacity: integer(value.opacity, 0, 100, 'عتامة الطبقة') }),
    ...(value.group !== undefined && { group: pattern(value.group, /^[A-Za-z0-9_-]{1,64}$/, 'مجموعة الطبقات') }),
    width: integer(value.width, 1, canvas.width - x, 'العرض'),
    height: integer(value.height, 1, canvas.height - y, 'الارتفاع'),
    endMs: integer(value.endMs, startMs + 1, 86_400_000, 'وقت الاختفاء'),
  };
  if (base.exitMs && (base.entranceMs ?? 0) + base.exitMs > base.endMs - startMs) return invalid('تداخل حركتي الدخول والخروج');
  if (value.frames !== undefined) {
    if (!Array.isArray(value.frames) || !value.frames.length || value.frames.length > 12) return invalid('عدد نقاط الحركة');
    let previous = 0;
    base.frames = value.frames.map(entry => {
      const frame = record(entry);
      keys(frame, ['at', 'x', 'y', 'opacity', 'rotation', 'scale']);
      previous = integer(frame.at, previous + 1, 100, 'توقيت نقطة الحركة');
      return { at: previous, x: integer(frame.x, 0, canvas.width - base.width, 'موضع نقطة الحركة'),
        y: integer(frame.y, 0, canvas.height - base.height, 'موضع نقطة الحركة'),
        opacity: integer(frame.opacity, 0, 100, 'عتامة نقطة الحركة'), ...transform(frame) };
    });
  }
  const color = () => pattern(value.color, /^#[0-9a-fA-F]{6}$/, 'اللون');
  switch (value.kind) {
    case 'logo': {
      keys(value, [...baseKeys, 'png', 'clipMs']);
      const clipMs = value.clipMs === undefined ? undefined : integer(value.clipMs, 640, 4000, 'دورة الفيديو');
      return { ...base, kind: value.kind, png: graphicLogo(value.png, !!clipMs), ...(clipMs && { clipMs }) };
    }
    case 'shape':
      keys(value, [...baseKeys, 'color']);
      return { ...base, kind: value.kind, color: color() };
    case 'image':
      keys(value, [...baseKeys, 'mediaId']);
      return { ...base, kind: value.kind, mediaId: pattern(value.mediaId, /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/, 'مادة من المكتبة') };
    case 'text': {
      keys(value, [...baseKeys, ...fieldKeys, 'value', 'field', 'color', 'fontSize', 'alignment', 'direction', 'textMode', 'textMs', 'autoFit']);
      const { textMode, textMs, autoFit } = value;
      if (textMode !== undefined && textMode !== 'words' && textMode !== 'ticker' && textMode !== 'clockUtc' && textMode !== 'clockLocal')
        return invalid('نمط النص');
      if (textMs !== undefined && textMode !== 'ticker' && textMode !== 'words') return invalid('مدة حركة النص');
      if ((textMode === 'clockUtc' || textMode === 'clockLocal') && value.field !== undefined) return invalid('الساعة غير قابلة للربط');
      if (autoFit !== undefined && typeof autoFit !== 'boolean') return invalid('ضبط الخط');
      const { alignment, direction } = value;
      if (alignment !== 'left' && alignment !== 'center' && alignment !== 'right') return invalid('المحاذاة');
      if (direction !== 'rtl' && direction !== 'ltr') return invalid('اتجاه النص');
      const field = value.field === undefined ? undefined : pattern(value.field, /^[A-Za-z][A-Za-z0-9_]{0,31}$/, 'حقل التحرير');
      if (!field && fieldKeys.some(key => value[key] !== undefined)) return invalid('خصائص حقل غير مرتبط');
      if (value.fieldRequired !== undefined && typeof value.fieldRequired !== 'boolean') return invalid('إلزام الحقل');
      const min = value.fieldMin === undefined ? 1 : integer(value.fieldMin, 0, 240, 'الحد الأدنى للحقل');
      const max = value.fieldMax === undefined ? 240 : integer(value.fieldMax, 1, 240, 'الحد الأعلى للحقل');
      if (min > max) return invalid('حدود الحقل');
      return { ...base, kind: value.kind, value: text(value.value, 240, 'النص'), ...(field === undefined ? {} : { field }),
        ...(textMode && { textMode: textMode as GraphicTextMode }),
        ...(autoFit !== undefined && { autoFit: autoFit as boolean }),
        ...(textMs !== undefined && { textMs: integer(textMs, 160, 120000, 'مدة حركة النص') }),
        ...(value.fieldLabel !== undefined && { fieldLabel: text(value.fieldLabel, 80, 'تسمية الحقل') }),
        ...(value.fieldMin !== undefined && { fieldMin: min }), ...(value.fieldMax !== undefined && { fieldMax: max }),
        ...(value.fieldRequired !== undefined && { fieldRequired: value.fieldRequired as boolean }),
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
  const bindings = new Map<string, string>();
  const layers = value.layers.map(item => {
    const result = layer(item, ografCanvasSizes[aspectRatio]);
    if (result.kind === 'text' && result.field) {
      const contract = JSON.stringify([result.fieldMin ?? 1, result.fieldMax ?? 240, result.fieldRequired ?? true, result.fieldLabel]);
      if (bindings.has(result.field) && bindings.get(result.field) !== contract) return invalid('تعارض خصائص الحقل المشترك');
      bindings.set(result.field, contract);
    }
    if (ids.has(result.id)) return invalid('معرّف طبقة مكرر');
    ids.add(result.id);
    return result;
  });
  return { schemaVersion, name: text(value.name, 100, 'اسم القالب'), aspectRatio, layers };
}

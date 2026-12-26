import { graphicPose } from './ografMotion';
import { ografCanvasSizes, parseOgrafTemplateDocument, type OgrafTemplateDocument, type OgrafTemplateLayer } from './ografTemplateDocument';

// OGraf Studio 0.50.0 standalone document v37 (integrations/ograf-studio/upstream.json).
// Emit only authored data. No plugin, project code, external URL, approval or media credential is copied.
type Layer = OgrafTemplateLayer;
type Text = Extract<Layer, { kind: 'text' }>;
type Warn = (reason: string) => void;
const fps = 50;
const frameAt = (ms: number) => Math.round(ms * fps / 1000);

function timeline(layer: Layer, id: string, warn: Warn) {
  const span = layer.endMs - layer.startMs;
  const first = frameAt(layer.startMs);
  const last = Math.max(first + 1, frameAt(layer.endMs));
  const points = new Map<number, number>();
  const key = (ms: number) => {
    const frame = Math.min(last, Math.max(first, frameAt(ms)));
    if (frame * 1000 !== ms * fps) warn('قُرّب توقيت الحركة إلى أقرب إطار عند ٥٠ إطارًا بالثانية.');
    if (points.has(frame) && points.get(frame) !== ms) warn('دُمجت نقاط حركة تقع ضمن الإطار نفسه.');
    points.set(frame, ms);
  };
  key(layer.startMs);
  if (layer.entranceMs) key(layer.startMs + Math.min(layer.entranceMs, span));
  if (layer.exitMs) key(layer.endMs - layer.exitMs);
  for (const frame of layer.frames ?? []) key(layer.startMs + span * frame.at / 100);
  if (!layer.exitMs && !points.has(last - 1)) points.set(last - 1, layer.endMs - 1);
  if (first > 0) {
    points.set(0, layer.startMs - 1);
    points.set(first - 1, layer.startMs - 1);
  }
  if (last !== frameAt(layer.endMs) || frameAt(layer.endMs) * 1000 !== layer.endMs * fps)
    warn('قُرّب وقت اختفاء الطبقة إلى حدود الإطار.');
  points.set(last, layer.endMs);
  if (layer.entrance === 'reveal' || layer.exit === 'reveal') warn('استُبدل كشف القناع بتدرّج العتامة.');
  if (layer.easing === 'smooth') warn('استُخدم منحنى التدرج السلس المتاح في الاستوديو.');
  if (layer.frames?.length && (layer.entrance || layer.exit)) warn('جُمعت حركة النقاط والدخول والخروج في مسار واحد. راجع التدرّج بينها.');
  const easing = layer.easing === 'linear' ? 'linear' : layer.easing === 'smooth' ? 'ease-in-out' : 'cubic-out';
  return [...points.entries()].sort(([a], [b]) => a - b).map(([frame, ms]) => {
    const pose = graphicPose(layer, ms);
    const width = Math.max(1, Math.round(layer.width * pose.scale / 100));
    const height = Math.max(1, Math.round(layer.height * pose.scale / 100));
    const opacity = ms < layer.startMs || ms >= layer.endMs ? 0 : pose.opacity;
    return { id: id + '-key-' + frame, frame, easing, transform: {
      x: Math.round(pose.x + (layer.width - width) / 2), y: Math.round(pose.y + (layer.height - height) / 2),
      width, height, rotation: pose.rotation, opacity, transformOriginX: .5, transformOriginY: .5,
    } };
  });
}

function textElement(layer: Text, warn: Warn) {
  const span = layer.endMs - layer.startMs;
  const words = layer.textMode === 'words';
  const ticker = layer.textMode === 'ticker';
  const clock = layer.textMode === 'clockLocal' || layer.textMode === 'clockUtc';
  if (ticker) warn('حُوّل الشريط إلى تمرير مستمر بسرعة تقديرية. راجع السرعة وبداية النص.');
  if (words) warn('نُقل كشف الكلمات إلى حركة الاستوديو التي تبدأ مع المشهد. راجع توقيت الكلمات.');
  if (layer.frames?.some(f => f.scale !== undefined)) warn('يتحرك حجم صندوق النص دون تحريك حجم الخط نفسه.');
  if (layer.autoFit) warn('يحسب الاستوديو تصغير الخط بطريقته. راجع ملاءمة النص.');
  const fontSize = Math.max(1, Math.round(layer.fontSize * (layer.scale ?? 100) / 100));
  return {
    type: 'text', content: layer.value, color: layer.color, strokeColor: 'transparent', strokeWidth: 0,
    fontFamily: 'Segoe UI, sans-serif', fontWeight: 400, fontSize, textAlign: layer.alignment, lineHeight: 1.2,
    letterSpacing: 0, textTransform: 'none', verticalAlign: 'middle', baselineShift: 0, minFontSize: 1,
    overflowPolicy: 'clip', autoFit: layer.autoFit && !ticker ? 'shrink-to-fit' : 'fixed',
    direction: layer.direction, language: '', runs: [],
    textAnimation: { type: words ? 'word-reveal' : 'none', split: words ? 'word' : 'grapheme',
      durationFrames: words ? Math.max(1, frameAt(layer.textMs ?? Math.min(1500, span))) : 12,
      cursor: 'none', cursorBlinkFrames: 12, replayOnUpdate: false, customActionId: null, countFrom: null, countRoll: 'none' },
    ...(ticker && { crawl: { direction: layer.direction === 'rtl' ? 'right' : 'left', gap: layer.width,
      speedPixelsPerSecond: Math.min(2000, Math.max(1, Math.round((layer.width + layer.value.length * fontSize * .55) * 1000 / (layer.textMs ?? span)))) } }),
    ...(clock && { clock: { mode: 'clock', source: 'automatic', manualValue: 0, format: 'hh:mm:ss', hourCycle: '24',
      timeZone: layer.textMode === 'clockUtc' ? 'UTC' : 'local', padHours: true, padMinutes: true, padSeconds: true,
      showAmPm: false, uppercaseAmPm: true, initialValueMs: 0, limitMs: null, endBehavior: 'stop',
      autoStart: true, pauseWhenOffAir: true, referenceTimeMs: 0, prefix: '', suffix: '' } }),
  };
}

function textField(layer: Text, key: string) {
  const minLength = layer.fieldMin ?? 1;
  const maxLength = layer.fieldMax ?? 240;
  if (key === 'constructor' || key === 'prototype') throw new Error('غيّر اسم الحقل المحجوز قبل التحويل.');
  if (layer.value.length < minLength || layer.value.length > maxLength)
    throw new Error('راجع طول القيمة الافتراضية للحقل «' + key + '» قبل التحويل.');
  return { id: 'field-' + key, key, label: (layer.fieldLabel || layer.value).trim().slice(0, 80).replace(/[\uD800-\uDBFF]$/, '').trimEnd(),
    type: 'text', defaultValue: layer.value, required: layer.fieldRequired ?? true, constraints: { minLength, maxLength },
    description: '', options: [], fileExtensions: [], properties: [], items: null };
}

export function toOgrafStudio(doc: OgrafTemplateDocument): { source: string; omitted: string[] } {
  const native = parseOgrafTemplateDocument(doc);
  const omitted = new Set<string>();
  const fields = new Map<string, ReturnType<typeof textField>>();
  const images = new Map<string, string>();
  const groups = new Map<string, string>();
  const size = ografCanvasSizes[native.aspectRatio];
  const id = 'comp-' + crypto.randomUUID();
  const timings: { start: number; hold: number; end: number }[] = [];
  const layers = native.layers.flatMap((layer, index) => {
    const n = index + 1;
    const warn: Warn = reason => omitted.add('الطبقة ' + n + ' · ' + reason);
    if (layer.kind === 'image') { warn('لم تُنقل صورة المكتبة غير المضمّنة. أضفها من ملف محلي.'); return []; }
    if (layer.kind === 'logo' && layer.clipMs) { warn('لم يُنقل المقطع المصغّر. أضف ملف الفيديو الأصلي في الاستوديو.'); return []; }
    const layerId = 'layer-' + n;
    if (layer.group && !groups.has(layer.group)) groups.set(layer.group, 'group-' + (groups.size + 1));
    const bindings = [];
    let element: Record<string, unknown>, role: string, name: string;
    if (layer.kind === 'text') {
      name = layer.fieldLabel || layer.value;
      role = layer.textMode === 'ticker' ? 'ticker' : /^(headline|title)$/i.test(layer.field || '') ? 'headline'
        : layer.field ? 'value' : 'label';
      element = textElement(layer, warn);
      if (layer.field) {
        const field = fields.get(layer.field) ?? textField(layer, layer.field);
        if (field.label !== (layer.fieldLabel || layer.value).trim()) warn('استُخدمت تسمية الحقل المشتركة بحدّ ٨٠ حرفًا.');
        if (field.defaultValue !== layer.value) warn('استُخدمت القيمة الأولى للحقل المشترك عند تعبئة البيانات.');
        fields.set(layer.field, field);
        if (fields.size > 16) throw new Error('يتجاوز القالب حد ١٦ حقلًا تحريريًا في مدار.');
        bindings.push({ fieldId: field.id, targetProperty: 'content' });
      }
    } else if (layer.kind === 'logo') {
      const asset = images.get(layer.png) ?? 'image-' + n;
      images.set(layer.png, asset);
      name = 'صورة ' + n;
      role = 'logo';
      element = { type: 'image', src: 'asset:' + asset, fit: 'contain' };
    } else {
      name = 'مستطيل ' + n;
      role = layer.width === size.width && layer.height === size.height ? 'background' : 'accent';
      element = { type: 'rectangle', fill: layer.color, strokeColor: 'transparent', strokeWidth: 0,
        borderRadius: { topLeft: 0, topRight: 0, bottomLeft: 0, bottomRight: 0 } };
    }
    const keyframes = timeline(layer, layerId, warn);
    const end = keyframes.at(-1)!.frame;
    timings.push({ start: frameAt(layer.startMs + (layer.entranceMs ?? 0)), end,
      hold: layer.exitMs ? frameAt(layer.endMs - layer.exitMs) : end - 1 });
    return [{ id: layerId, name, isVisible: true, isGuide: false, isLocked: !!layer.locked, blendMode: 'normal',
      groupId: layer.group ? groups.get(layer.group) : null, parentId: null, clipChildren: false, isMaskOnly: false, mask: null,
      constraints: { horizontal: 'left', vertical: 'top' },
      autoLayout: { direction: 'none', gap: 0, paddingTop: 0, paddingRight: 0, paddingBottom: 0, paddingLeft: 0,
        align: 'start', hugWidth: false, hugHeight: false, minWidth: 0, maxWidth: 0, collapseHidden: true },
      updateTransition: { style: 'inherit', durationFrames: 0, distance: 24 }, motionPath: null,
      keyframes, animationTracks: {}, loop: null, element, bindings,
      effects: { blur: 0, dropShadowEnabled: false, dropShadowColor: '#000000', dropShadowOpacity: .65,
        dropShadowOffsetX: 8, dropShadowOffsetY: 8, dropShadowBlur: 12 },
      semantics: { role, tags: [], description: '' }, designTokenBindings: [], componentLink: null, visualRules: [] }];
  });
  if (!layers.length) throw new Error(['لا توجد طبقات يمكن نقلها إلى الاستوديو.', ...omitted].join(' '));
  // Pause before the first exit in the final group. A static background must not push Step
  // into the last nearly-transparent frame of a foreground lower third.
  const end = Math.max(...timings.map(t => t.end));
  const final = timings.filter(t => t.end === end);
  const hold = Math.min(end - 1, ...final.map(t => t.hold));
  if (final.some(t => t.start > hold)) omitted.add('لا تتشارك الطبقات الأخيرة وقت ثبات. راجع نقطة توقّف العرض قبل الخروج.');
  const scene = { id, name: native.name, ...size, frameRate: fps, backgroundColor: 'transparent',
    updateTransitionFrames: 0, updateInterruption: 'queue',
    layout: { showRulers: true, showActionSafe: false, showTitleSafe: false, showCenterMarker: false,
      dimOutsideCanvas: true, presentationBackground: 'none', presentationBackgroundImageSource: '',
      presentationBackgroundImageName: '', snappingEnabled: true, snapToGrid: false, snapToGuides: true,
      snapToLayers: true, gridSize: 10, snapThreshold: 6, boundsMode: 'allow', overflowPreview: 'visible',
      guides: [], timelineFolders: [], layerGroups: Array.from(groups.values(), (groupId, i) => ({
        id: groupId, name: 'مجموعة ' + (i + 1), color: '#007c86', collapsed: false, parentGroupId: null })) },
    layers, dataFields: [...fields.values()], nodosInputFieldIds: [], runtimeCollections: [], dataConnections: [],
    mediaCues: [], frameCues: [], patterns: [], rendererPlugins: [], customActions: [], components: [],
    assets: Array.from(images, ([png, assetId]) => ({ id: assetId, name: assetId + '.png', kind: 'image',
      mimeType: 'image/png', dataUri: 'data:image/png;base64,' + png })),
    designSystem: { name: 'مدار', tokens: [] },
    keyframes: [{ id: 'start', name: 'دخول', role: 'start' }, { id: 'hold', name: 'عرض', role: 'step' },
      { id: 'end', name: 'خروج', role: 'end' }],
    transitions: [{ id: 'in', fromKeyframeId: 'start', toKeyframeId: 'hold', durationFrames: hold, easing: 'linear' },
      { id: 'out', fromKeyframeId: 'hold', toKeyframeId: 'end', durationFrames: end - hold, easing: 'linear' }],
  };
  const source = JSON.stringify({ documentVersion: 37, id: 'project-' + crypto.randomUUID(), name: native.name,
    description: '', version: '0.1.0', author: { name: 'مدار' }, supportsRealTime: true, supportsNonRealTime: true,
    mainCompositionId: id, compositions: [scene], shaders: [], outputLayer: 0 });
  if (new TextEncoder().encode(source).byteLength > 1_048_576)
    throw new Error('تجاوز مشروع الاستوديو ١ ميغابايت. قلّل حجم الصور أو عدد الطبقات قبل التحويل.');
  return { source, omitted: [...omitted] };
}

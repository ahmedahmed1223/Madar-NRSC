import { parseOgrafTemplateDocument, type OgrafTemplateLayer } from './ografTemplateDocument';

type Data = Record<string, unknown>;
const record = (v: unknown): Data => typeof v === 'object' && v && !Array.isArray(v) ? v as Data : {};
const rows = (v: unknown) => Array.isArray(v) ? v.map(record) : [];

// Project the main scene to explicit data. Never retain code, plugins, actions, URLs or raw objects.
export function importStudioLayers(source: string) {
  const project = record(JSON.parse(source));
  const scene = rows(project.compositions).find(c => c.id === project.mainCompositionId);
  const ratio = scene?.width === 1920 && scene.height === 1080 ? '16:9'
    : scene?.width === 1080 && scene.height === 1920 ? '9:16' : null;
  if (!scene || !ratio) throw new Error('يتطلب التحويل لوحة 1920×1080 أو 1080×1920.');
  const fields = new Map(rows(scene.dataFields).filter(f => f.type === 'text').map(f => [f.id, f]));
  const layers: OgrafTemplateLayer[] = [];
  const omitted: number[] = [];
  const document = { name: project.name, schemaVersion: 1, aspectRatio: ratio };
  for (const [index, row] of rows(scene.layers).entries()) {
    const element = record(row.element);
    const frame = rows(row.keyframes)[0];
    const transform = record(frame?.transform);
    const bindings = rows(row.bindings);
    const field = fields.get(bindings.find(b => b.targetProperty === 'content')?.fieldId);
    const layer = { id: 'studio-' + index, startMs: 0, endMs: 10000,
      color: element.type === 'rectangle' ? element.fill ?? element.color : element.color,
      x: transform.x, y: transform.y, width: transform.width, height: transform.height };
    const supported = row.isVisible !== false && !row.isGuide && !row.parentId && !row.mask && !row.isMaskOnly &&
      !transform.rotation && transform.opacity === 1 && layers.length < 48 && bindings.length === (field ? 1 : 0);
    const data = element.type === 'text' ? { ...layer, kind: 'text', value: field?.label || element.content,
      field: field?.key, fontSize: element.fontSize, direction: element.direction === 'ltr' ? 'ltr' : 'rtl',
      alignment: element.textAlign } : element.type === 'rectangle' && !bindings.length ? { ...layer, kind: 'shape' } : null;
    if (supported && data) {
      try {
        layers.push(parseOgrafTemplateDocument({ ...document, layers: [data] }).layers[0]);
        continue;
      } catch { /* Unsupported field, style or out-of-frame geometry. */ }
    }
    omitted.push(index + 1);
  }
  if (!layers.length) throw new Error('لا توجد طبقات نص أو مستطيلات متوافقة في المشهد الرئيسي. بقي الأصل محفوظًا.');
  return { document: parseOgrafTemplateDocument({ ...document, layers }), omitted };
}

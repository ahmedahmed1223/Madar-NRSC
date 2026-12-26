import { parseOgrafTemplateDocument, type OgrafTemplateLayer } from './ografTemplateDocument';
import { ografEditorialFieldsSchema } from './ografEditorialFields';

type Data = Record<string, unknown>;
const record = (v: unknown): Data => typeof v === 'object' && v && !Array.isArray(v) ? v as Data : {};
const rows = (v: unknown) => Array.isArray(v) ? v.map(record) : [];

// Project the main scene to explicit data. Never retain code, plugins, actions, URLs or raw objects.
export function importStudioLayers(source: string) {
  const project = record(JSON.parse(source));
  const scenes = rows(project.compositions);
  const scene = scenes.find(c => c.id === project.mainCompositionId);
  const ratio = scene?.width === 1920 && scene.height === 1080 ? '16:9'
    : scene?.width === 1080 && scene.height === 1920 ? '9:16' : null;
  if (!scene || !ratio) throw new Error('يتطلب التحويل لوحة 1920×1080 أو 1080×1920.');
  const fields = new Map<string, Data | null>();
  for (const field of rows(scene.dataFields)) {
    if (typeof field.id === 'string' && field.id) fields.set(field.id, fields.has(field.id) ? null : field);
  }
  const importedKeys = new Map<string, string>();
  const layers: OgrafTemplateLayer[] = [];
  const omitted: number[] = [];
  const issues = new Map<string, number[]>();
  const exclude = (index: number, reason: string) => {
    omitted.push(index + 1);
    const indices = issues.get(reason) ?? [];
    indices.push(index + 1);
    issues.set(reason, indices);
  };
  const document = { name: project.name, schemaVersion: 1, aspectRatio: ratio };
  parseOgrafTemplateDocument({ ...document, layers: [] });
  for (const [index, row] of rows(scene.layers).entries()) {
    const element = record(row.element);
    const frame = rows(row.keyframes)[0];
    const transform = record(frame?.transform);
    const bindings = rows(row.bindings);
    const fieldId = bindings.find(b => b.targetProperty === 'content')?.fieldId;
    const field = typeof fieldId === 'string' ? fields.get(fieldId) : undefined;
    if (row.isVisible === false || row.isGuide) { exclude(index, 'مخفية أو إرشادية'); continue; }
    if (row.parentId || row.mask || row.isMaskOnly || transform.rotation || transform.opacity !== 1) {
      exclude(index, 'تركيب أو قناع أو دوران أو شفافية غير مدعومة'); continue;
    }
    if (element.type !== 'text' && element.type !== 'rectangle') { exclude(index, 'نوع الطبقة غير مدعوم'); continue; }
    if ((row.bindings != null && !Array.isArray(row.bindings)) ||
        (bindings.length && (bindings.length !== 1 || element.type !== 'text' || field?.type !== 'text'))) {
      exclude(index, 'ربط غير مدعوم أو حقل غير محدد'); continue;
    }
    if (layers.length >= 48) { exclude(index, 'تجاوز حد 48 طبقة'); continue; }
    if (field) {
      const key = field.key;
      const valid = ografEditorialFieldsSchema.safeParse([{ key, label: field.label || element.content,
        required: true, minLength: 1, maxLength: 240 }]);
      if (typeof key !== 'string' || !valid.success || (importedKeys.has(key) && importedKeys.get(key) !== fieldId)) {
        exclude(index, 'اسم الحقل أو معرّفه غير صالح أو ملتبس'); continue;
      }
      if (!importedKeys.has(key) && importedKeys.size >= 16) { exclude(index, 'تجاوز حد 16 حقلًا'); continue; }
    }
    const layer = { id: 'studio-' + index, startMs: 0, endMs: 10000,
      color: element.type === 'rectangle' ? element.fill ?? element.color : element.color,
      x: transform.x, y: transform.y, width: transform.width, height: transform.height };
    const data = element.type === 'text' ? { ...layer, kind: 'text', value: field?.label || element.content,
      field: field?.key, fontSize: element.fontSize, direction: element.direction === 'ltr' ? 'ltr' : 'rtl',
      alignment: element.textAlign } : { ...layer, kind: 'shape' };
    try {
      const checked = parseOgrafTemplateDocument({ ...document, layers: [data] }).layers[0];
      layers.push(checked);
      if (checked.kind === 'text' && checked.field && typeof fieldId === 'string') importedKeys.set(checked.field, fieldId);
    } catch {
      exclude(index, 'خصائص النص أو اللون أو الأبعاد أو الموضع غير صالحة');
    }
  }
  if (!layers.length) throw new Error(['لا توجد طبقات نص أو مستطيلات متوافقة في المشهد الرئيسي. بقي الأصل محفوظًا.', ...issues.keys()].join(' · '));
  return { document: parseOgrafTemplateDocument({ ...document, layers }), omitted,
    exclusions: [...issues].map(([reason, indices]) => ({ reason, indices })),
    otherScenes: scenes.length - 1, fieldCount: importedKeys.size };
}

import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { importStudioLayers } from '../src/shared/ografStudioImport';
import { nativeFields } from '../src/server/graphicsBuiltinCertification';

function fixture() {
  const project = JSON.parse(readFileSync('tests/fixtures/ograf-output-rehearsal/arabic-two-items.ogs', 'utf8'));
  return { project, scene: project.compositions[0] };
}

it('maps repeated text bindings to a single required field and keeps unbound copy static', () => {
  const { project, scene } = fixture();
  scene.layers.push(scene.layers[0], { ...scene.layers[0], bindings: [] });
  project.compositions.push({ id: 'secondary', layers: [] });
  const result = importStudioLayers(JSON.stringify(project));
  expect(result).toMatchObject({ fieldCount: 2, otherScenes: 1 });
  expect(result.omitted).toEqual([]);
  expect(result.document.layers[3]).toMatchObject({ kind: 'text', value: 'نص القالب' });
  expect(result.document.layers[3]).not.toHaveProperty('field');
  expect(nativeFields(result.document)).toMatchObject([
    { key: 'guest', label: 'اسم الضيف', required: true },
    { key: 'role', label: 'الصفة', required: true },
  ]);
});

it('reports omitted layers by their original number without forwarding unsafe or invalid data', () => {
  const { project, scene } = fixture();
  const base = scene.layers[0];
  scene.layers.push({ ...base, isVisible: false }, { ...base, element: { type: 'script', payload: 'DO_NOT_COPY' } },
    { ...base, bindings: [{ targetProperty: 'content', fieldId: 'missing' }] });
  scene.dataFields[1].key = 'constructor';
  const result = importStudioLayers(JSON.stringify(project));
  expect(result.omitted).toEqual([2, 3, 4, 5]);
  expect(result.exclusions.flatMap(issue => issue.indices)).toEqual(result.omitted);
  expect(JSON.stringify(result)).not.toContain('DO_NOT_COPY');
  expect(nativeFields(result.document)).toHaveLength(1);
});

it('preserves a certifiable field count and reports excess bindings without silently making them static', () => {
  const { project, scene } = fixture();
  for (let n = 3; n <= 17; n++) {
    const id = 'item' + n;
    scene.dataFields.push({ id, key: id, label: id, type: 'text' });
    scene.layers.push({ ...scene.layers[0], bindings: [{ targetProperty: 'content', fieldId: id }] });
  }
  const result = importStudioLayers(JSON.stringify(project));
  expect(result.omitted).toEqual([17]);
  expect(nativeFields(result.document)).toHaveLength(16);
});

it('rejects a fully unsupported scene instead of creating a blank template', () => {
  const { project, scene } = fixture();
  scene.layers = [{ element: { type: 'video' } }];
  expect(() => importStudioLayers(JSON.stringify(project))).toThrow('بقي الأصل محفوظًا');
});

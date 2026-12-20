import { describe, expect, it } from 'vitest';
import { parseOgrafTemplateDocument } from '../src/shared/ografTemplateDocument';

const template = () => ({
  schemaVersion: 1,
  name: 'اسم المراسل',
  aspectRatio: '16:9',
  layers: [
    { id: 'back', kind: 'shape', x: 30, y: 800, width: 800, height: 180, startMs: 0, endMs: 4000, color: '#123456' },
    { id: 'name', kind: 'text', x: 60, y: 820, width: 650, height: 84, startMs: 100, endMs: 3900, value: 'مراسل مدار', field: 'reporter_name', color: '#ffffff', fontSize: 44, alignment: 'right', direction: 'rtl' },
    { id: 'logo', kind: 'image', x: 750, y: 820, width: 75, height: 75, startMs: 0, endMs: 4000, mediaId: 'media-17' },
  ],
});

describe('Madar Graphics Studio template documents', () => {
  it('preserves Arabic binding, layer order and approved library asset references', () => {
    expect(parseOgrafTemplateDocument(template())).toEqual(template());
  });

  it('rejects executable fields and remote or disk asset references', () => {
    const a = template();
    for (const mediaId of ['https://example.com/logo.svg', '../../logo.svg', 'C:\\logo.svg']) {
      expect(() => parseOgrafTemplateDocument({ ...a, layers: [{ ...a.layers[2], mediaId }] })).toThrow();
    }
    expect(() => parseOgrafTemplateDocument({ ...a, layers: [{ ...a.layers[1], html: '<script></script>' }] })).toThrow();
  });

  it('rejects duplicate layer keys, clipped geometry and empty time ranges', () => {
    const a = template();
    expect(() => parseOgrafTemplateDocument({ ...a, layers: [a.layers[0], a.layers[0]] })).toThrow();
    expect(() => parseOgrafTemplateDocument({ ...a, layers: [{ ...a.layers[0], width: 1000, x: 1000 }] })).toThrow();
    expect(() => parseOgrafTemplateDocument({ ...a, layers: [{ ...a.layers[0], endMs: 0 }] })).toThrow();
  });

  it('uses real canvas dimensions for vertical graphics', () => {
    const a = template();
    const b = { ...a, aspectRatio: '9:16', layers: [{ ...a.layers[0], x: 0, y: 1700, width: 1080 }] };
    expect(parseOgrafTemplateDocument(b)).toEqual(b);
    expect(() => parseOgrafTemplateDocument({ ...b, aspectRatio: '16:9' })).toThrow();
  });
});

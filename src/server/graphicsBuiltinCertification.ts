import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { ografEditorialFieldsSchema, type OgrafEditorialFields } from '../shared/ografEditorialFields';
import { parseOgrafTemplateDocument, type OgrafTemplateDocument } from '../shared/ografTemplateDocument';

// A Madar data package is not an OGraf executable. Its only inputs are the
// bounded native document and the identity of a server-frozen revision.
export const nativeFormat = 'madar-template-v1';

export function nativeTemplate(source: string): OgrafTemplateDocument | null {
  try {
    return parseOgrafTemplateDocument(JSON.parse(source));
  } catch { return null; }
}

export function nativeFields(document: OgrafTemplateDocument): OgrafEditorialFields | null {
  if (!document.layers.length || document.layers.some(layer => layer.kind === 'image')) return null;
  const fields = new Map<string, OgrafEditorialFields[number]>();
  for (const layer of document.layers) {
    if (layer.kind !== 'text' || !layer.field || fields.has(layer.field)) continue;
    fields.set(layer.field, {
      key: layer.field, label: (layer.fieldLabel ?? layer.value).trim().slice(0, 80).replace(/[\uD800-\uDBFF]$/, '').trimEnd(),
      minLength: layer.fieldMin ?? 1, maxLength: layer.fieldMax ?? 240, required: layer.fieldRequired ?? true,
    });
  }
  const parsed = ografEditorialFieldsSchema.safeParse([...fields.values()]);
  return parsed.success ? parsed.data : null;
}

const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

export async function certifyNativeTemplate(item: { id: string; revision: number; sha256: string; source: string }) {
  if (digest(item.source) !== item.sha256) throw new Error('Frozen graphics source mismatch');
  const document = nativeTemplate(item.source);
  const editorialFields = document && nativeFields(document);
  if (!document || !editorialFields) throw new Error('Invalid native graphics template');
  const identity = { candidateId: item.id, revision: item.revision, sourceSha256: item.sha256 };
  const manifest = JSON.stringify({ format: nativeFormat, ...identity, editorialFields });
  const zip = new JSZip();
  const date = new Date('2000-01-01T00:00:00Z');
  zip.file('manifest.json', manifest, { date });
  zip.file('template.json', item.source, { date });
  const packageBytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
  // Only re-open bytes we just generated. Do not load or execute uploaded archives.
  const saved = await JSZip.loadAsync(packageBytes, { checkCRC32: true });
  if (Object.keys(saved.files).length !== 2 ||
      await saved.file('manifest.json')?.async('string') !== manifest ||
      await saved.file('template.json')?.async('string') !== item.source) {
    throw new Error('Native graphics package verification failed');
  }
  return { packageBytes, evidence: {
    ...identity, build: nativeFormat, packageSha256: digest(packageBytes), packageSize: packageBytes.length,
    editorialFields,
  } };
}

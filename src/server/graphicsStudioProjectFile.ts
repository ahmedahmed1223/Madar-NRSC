import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { crc32, inflateRaw } from 'node:zlib';

export const maxProjectFile = 32 * 1024 * 1024;
export const quickSourceLimit = 1024 * 1024;
const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const inflate = promisify(inflateRaw);
const safeId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const validId = (id: unknown): id is string => typeof id === 'string' && id.length <= 128 && !!id.trim();
const validName = (name: unknown): name is string => typeof name === 'string' && name.length <= 160 && !!name.trim();
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid Studio document');
}

// Validate the editable envelope only. Projects are data here and never run on the server.
export function studioProject(source: string, fragment = false) {
  const data = JSON.parse(source);
  check(validId(data?.id) && validName(data.name) && validId(data.mainCompositionId));
  check(!data.archiveFragment || fragment && data.archiveFragment.format === 'ograf-template-fragment' &&
    data.archiveFragment.schemaVersion === 1);
  check(Array.isArray(data.compositions) && data.compositions.length > 0 && data.compositions.length <= 128);
  const ids = new Set<string>();
  for (const item of data.compositions) {
    check(validId(item?.id) && !ids.has(item.id));
    ids.add(item.id);
  }
  check(ids.has(data.mainCompositionId));
  return { id: data.id as string, name: data.name.trim() as string };
}

// The pinned adapter writes simple ZIPs with known ASCII names, no encryption,
// descriptors, ZIP64 or comments. Cross-check local headers before reading data.
// Nothing is extracted to the filesystem. Limit both declared and actual output.
function archiveEntries(bytes: Buffer) {
  const end = bytes.length - 22;
  check(end > 0 && bytes.readUInt32LE(end) === 0x06054b50 && !bytes.readUInt32LE(end + 4) && !bytes.readUInt16LE(end + 20));
  const count = bytes.readUInt16LE(end + 10);
  const directory = bytes.readUInt32LE(end + 16);
  check(count > 0 && count <= 8500 && count === bytes.readUInt16LE(end + 8) && directory + bytes.readUInt32LE(end + 12) === end);
  const entries = new Map<string, { compressed: Buffer; size: number; method: number; checksum: number }>();
  let total = 0, position = directory, local = 0;
  for (let i = 0; i < count; i++) {
    check(position + 46 <= end && bytes.readUInt32LE(position) === 0x02014b50 &&
      bytes.readUInt32LE(position + 42) === local && bytes.readUInt32LE(local) === 0x04034b50);
    const method = bytes.readUInt16LE(position + 10);
    const checksum = bytes.readUInt32LE(position + 16);
    const packed = bytes.readUInt32LE(position + 20);
    const size = bytes.readUInt32LE(position + 24);
    const length = bytes.readUInt16LE(position + 28);
    check(!bytes.readUInt16LE(position + 8) && (method === 0 || method === 8) &&
      !bytes.readUInt32LE(position + 30) && !bytes.readUInt16LE(position + 34) &&
      !bytes.readUInt16LE(local + 28) && length > 0 && length <= 160 &&
      bytes.subarray(position + 8, position + 30).equals(bytes.subarray(local + 6, local + 28)));
    const name = bytes.toString('latin1', position + 46, position + 46 + length);
    const start = local + 30 + length;
    check(name === bytes.toString('latin1', local + 30, start) && start + packed <= directory &&
      !entries.has(name) && (method !== 0 || packed === size));
    total += size;
    check(total <= 128 * 1024 * 1024);
    if (name.endsWith('/')) check(!size && !packed && /^(templates|assets|resources|components)\/$/.test(name));
    else {
      check(size > 0 && size <= (name === 'manifest.json' ? 4 * quickSourceLimit : maxProjectFile));
      entries.set(name, { compressed: bytes.subarray(start, start + packed), size, method, checksum });
    }
    position += 46 + length;
    local = start + packed;
  }
  check(position === end && local === directory);
  return entries;
}

async function studioSet(bytes: Buffer) {
  const entries = archiveEntries(bytes);
  async function read(name: string, hash?: string) {
    const part = entries.get(name);
    check(part);
    entries.delete(name);
    const content = part.method === 0 ? part.compressed : await inflate(part.compressed, { maxOutputLength: part.size });
    check(content.length === part.size && crc32(content) === part.checksum && (!hash || digest(content) === hash));
    return content;
  }
  const data = JSON.parse(decode.decode(await read('manifest.json')));
  check(data?.format === 'ograf-template-set' && [5, 6, 7].includes(data.schemaVersion) &&
    validId(data.id) && safeId.test(data.id) && validName(data.name) &&
    Array.isArray(data.templates) && data.templates.length <= 256 &&
    Array.isArray(data.controls) && Array.isArray(data.assetSlots) && Array.isArray(data.assets));
  const ids = new Set<string>();
  for (const row of data.templates) {
    check(validId(row?.id) && safeId.test(row.id) && !ids.has(row.id) && row.source === 'templates/' + row.id + '.ogs' &&
      validName(row.name) && typeof row.sha256 === 'string' && hashPattern.test(row.sha256));
    ids.add(row.id);
    const content = await read(row.source, row.sha256);
    check(studioProject(decode.decode(content), data.schemaVersion >= 6).id === row.projectId);
  }
  check(data.activeTemplateId == null || ids.has(data.activeTemplateId));
  const resources = data.resources ?? [];
  check(Array.isArray(resources) && resources.length <= 8192);
  const seen = new Set<string>();
  for (const row of resources) {
    check(typeof row?.sha256 === 'string' && hashPattern.test(row.sha256) && row.path === 'resources/' + row.sha256 + '.uri');
    const content = await read(row.path, row.sha256);
    check(row.encoding === 'data-uri-utf8' && content.length === row.byteLength && /^data:/i.test(content.toString('ascii', 0, 5)));
    seen.add(row.path);
  }
  for (const row of data.assets) {
    check(typeof row?.sha256 === 'string' && hashPattern.test(row.sha256));
    if (row.path === 'resources/' + row.sha256 + '.uri') check(seen.has(row.path));
    else {
      check(row.path === 'assets/' + row.sha256 + '.bin');
      if (!seen.has(row.path)) await read(row.path, row.sha256);
      seen.add(row.path);
    }
  }
  if (data.sharedComponents) {
    const row = data.sharedComponents;
    check(row.path === 'components/shared.json' && typeof row.sha256 === 'string' && hashPattern.test(row.sha256));
    check(Array.isArray(JSON.parse(decode.decode(await read(row.path, row.sha256)))));
  }
  check(!entries.size);
  return { id: data.id as string, name: data.name.trim() as string };
}

export async function inspectProjectFile(bytes: Buffer) {
  check(Buffer.isBuffer(bytes) && bytes.length >= 4 && bytes.length <= maxProjectFile);
  const fileType = bytes.readUInt32LE(0) === 0x04034b50 ? 'set' : 'project';
  const project = fileType === 'set' ? await studioSet(bytes) : studioProject(decode.decode(bytes));
  return { projectId: project.id, name: project.name, byteLength: bytes.length, fileType, sha256: digest(bytes) } as const;
}

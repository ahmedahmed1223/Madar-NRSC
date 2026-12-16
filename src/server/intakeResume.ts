import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { mkdir, open, readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { INTAKE_CHUNK_BYTES } from '../shared/intakeChunk';
import { newId } from '../shared/ids';
import { readIntakeTicket, type IntakeTicket } from './externalIntakeTickets';
import type { NewsroomDatabase } from './db';

type PartialUpload = NonNullable<IntakeTicket['partial']>;
const dir = (root: string) => join(root, 'external-intake-parts');
const location = (root: string, ticket: IntakeTicket) =>
  join(dir(root), Date.parse(ticket.expiresAt) + '-' + ticket.partial!.id + '.part');

export async function cleanIntakeParts(root: string) {
  await mkdir(dir(root), { recursive: true });
  for (const name of await readdir(dir(root))) {
    if (/^\d+-[\w-]+\.part$/.test(name) && Number(name.split('-')[0]) <= Date.now()) {
      await unlink(join(dir(root), name)).catch(() => undefined);
    }
  }
}

export function startIntakeParts(db: NewsroomDatabase, token: string, input: Pick<PartialUpload, 'size' | 'name' | 'mime' | 'hashes'>) {
  return db.transaction(() => {
    const current = readIntakeTicket(db, token, true);
    if (!current) return;
    const { size, mime, name, hashes } = input;
    const partial = current.ticket.partial;
    if (partial) {
      if (partial.size !== size || partial.mime !== mime || partial.name !== name || partial.hashes.join() !== hashes.join()) return;
      return partial;
    }
    const created = { size, mime, name, hashes, next: 0, id: newId('intake') };
    db.setMeta(current.key, JSON.stringify({ ...current.ticket, partial: created }));
    return created;
  });
}

export async function saveIntakePart(db: NewsroomDatabase, root: string, token: string, ticket: IntakeTicket, data: Buffer) {
  const partial = ticket.partial!;
  const offset = INTAKE_CHUNK_BYTES * partial.next;
  if (data.length !== Math.min(INTAKE_CHUNK_BYTES, partial.size - offset) ||
      createHash('sha256').update(data).digest('hex') !== partial.hashes[partial.next]) return false;
  const file = await open(location(root, ticket), constants.O_RDWR | constants.O_CREAT, 0o600);
  try {
    const { bytesWritten } = await file.write(data, 0, data.length, offset);
    if (bytesWritten !== data.length) return false;
    await file.sync();
  } finally { await file.close(); }
  return db.transaction(() => {
    const latest = readIntakeTicket(db, token, true);
    if (!latest || latest.ticket.partial?.id !== partial.id || latest.ticket.partial.next !== partial.next) return false;
    latest.ticket.partial.next++;
    db.setMeta(latest.key, JSON.stringify(latest.ticket));
    return true;
  });
}

export async function intakeSource(root: string, ticket: IntakeTicket) {
  const partial = ticket.partial!;
  const file = location(root, ticket);
  if (partial.next !== partial.hashes.length || (await stat(file)).size !== partial.size) return;
  return Object.assign(createReadStream(file), {
    headers: { 'content-type': partial.mime, 'content-length': String(partial.size), 'x-file-name': encodeURIComponent(partial.name) },
  });
}

export function removeIntakeParts(root: string, ticket: IntakeTicket) {
  if (ticket.partial) void unlink(location(root, ticket)).catch(() => undefined);
}

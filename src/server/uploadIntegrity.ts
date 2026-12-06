import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

const startsWith = (data: Buffer, value: Buffer | string, offset = 0) => {
  const expected = typeof value === 'string' ? Buffer.from(value) : value;
  return data.subarray(offset, offset + expected.length).equals(expected);
};

const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const ebmlSignature = Buffer.from('1a45dfa3', 'hex');
const waveHeaders = new Set(['RIFF', 'RIFX', 'RF64', 'BW64']);
const mediaBoxes = new Set(['ftyp', 'moov', 'mdat', 'moof', 'wide', 'free', 'skip', 'pnot', 'styp', 'uuid']);

function isMediaBox(bytes: Buffer, fileSize: number) {
  if (bytes.length < 8 || !mediaBoxes.has(bytes.toString('ascii', 4, 8))) return false;
  const size = bytes.readUInt32BE();
  if (size === 1) {
    return bytes.length >= 16 && bytes.readBigUInt64BE(8) >= 16n && bytes.readBigUInt64BE(8) <= BigInt(fileSize);
  }
  return size === 0 || (size >= 8 && size <= fileSize);
}

function id3End(bytes: Buffer) {
  if (bytes.length < 10 || !startsWith(bytes, 'ID3') || bytes[3] < 2 || bytes[3] > 4) return 0;
  let tagSize = 0;
  for (const byte of bytes.subarray(6, 10)) {
    if (byte >= 128) return 0;
    tagSize = (tagSize << 7) | byte;
  }
  return 10 + tagSize + (bytes[3] === 4 && (bytes[5] & 0x10) !== 0 ? 10 : 0);
}

function isMpegAudio(bytes: Buffer) {
  return bytes.length >= 4 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0
    && (bytes[1] & 0x18) !== 0x08 && (bytes[1] & 0x06) !== 0
    && (bytes[2] & 0xf0) !== 0xf0 && (bytes[2] & 0x0c) !== 0x0c;
}

/** A bounded container signature check. It does not decode media or certify a file as safe. */
export async function uploadSignatureMatches(file: string, mimeType: string, size: number): Promise<boolean> {
  // Documents with no distinct magic and downloadable Office/archive formats aren't served as media.
  if (!/^(?:image|audio|video)\//.test(mimeType) && mimeType !== 'application/pdf') return true;
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(1032);
    const read = await handle.read(buffer, 0, buffer.length, 0);
    const bytes = buffer.subarray(0, read.bytesRead);
    switch (mimeType) {
      case 'image/jpeg': return startsWith(bytes, Buffer.from([0xff, 0xd8, 0xff]));
      case 'image/png': return startsWith(bytes, pngSignature);
      case 'image/gif': return startsWith(bytes, 'GIF87a') || startsWith(bytes, 'GIF89a');
      case 'image/webp': return startsWith(bytes, 'RIFF') && startsWith(bytes, 'WEBP', 8);
      case 'video/mp4':
      case 'video/quicktime':
      case 'audio/mp4':
      case 'audio/x-m4a': return isMediaBox(bytes, size);
      case 'audio/webm':
      case 'video/webm': return startsWith(bytes, ebmlSignature) && bytes.includes(Buffer.from([0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]));
      case 'audio/wav':
      case 'audio/x-wav': return waveHeaders.has(bytes.toString('ascii', 0, 4)) && startsWith(bytes, 'WAVE', 8);
      case 'audio/ogg': return startsWith(bytes, 'OggS') && bytes[4] === 0;
      case 'audio/mpeg':
      case 'audio/aac': {
        const start = id3End(bytes);
        // Artwork in an ID3 tag can exceed the prefix buffer.
        const audio = Buffer.alloc(4);
        const signature = start
          ? audio.subarray(0, (await handle.read(audio, 0, audio.length, start)).bytesRead)
          : bytes;
        return mimeType === 'audio/mpeg'
          ? isMpegAudio(signature)
          : startsWith(signature, 'ADIF') || (signature.length >= 4 && signature[0] === 0xff && (signature[1] & 0xf6) === 0xf0);
      }
      case 'application/pdf': return /%PDF-[12]\.[0-9]/.test(bytes.toString('latin1'));
      default: return true;
    }
  } finally { await handle.close(); }
}

export async function sha256Of(stream: AsyncIterable<Buffer | string>): Promise<string> {
  const digest = createHash('sha256');
  for await (const chunk of stream) digest.update(chunk);
  return digest.digest('hex');
}

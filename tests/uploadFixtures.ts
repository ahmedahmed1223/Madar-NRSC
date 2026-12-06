// Synthetic container headers for tests that exercise transport, not decoding.
const fileTypeBox = Buffer.from('000000146674797069736f6d0000020069736f6d', 'hex');

export function mp4Fixture(payload: string | Buffer) {
  const bytes = typeof payload === 'string' ? Buffer.from(payload) : payload;
  const mediaDataBox = Buffer.from('000000006d646174', 'hex');
  mediaDataBox.writeUInt32BE(bytes.length + mediaDataBox.length);
  return Buffer.concat([fileTypeBox, mediaDataBox, bytes]);
}

export function sizedMp4Fixture(size: number, value: number) {
  return mp4Fixture(Buffer.alloc(size - fileTypeBox.length - 8, value));
}

export const mp3Fixture = Buffer.concat([Buffer.from('fffb9064', 'hex'), Buffer.alloc(413)]);
export const webmFixture = Buffer.from('1a45dfa3874282847765626d1853806780', 'hex');
export const pngFixture = Buffer.from('89504e470d0a1a0a00000000', 'hex');

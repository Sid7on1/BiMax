import { publicMcpFetch } from '../../../src/engine/desktop.extensions.api';

const limit = 192 * 1024;
const mimeTypes = ['image/png', 'image/jpeg'];

function pngSize(bytes: Buffer): [number, number] | undefined {
  if (bytes.length < 33 || bytes.readBigUInt64BE() !== 0x89504e470d0a1a0an || bytes.readUInt32BE(8) !== 13
    || bytes.toString('ascii', 12, 16) !== 'IHDR') return;
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

function jpegSize(bytes: Buffer): [number, number] | undefined {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return;
  let offset = 2;
  while (offset + 4 < bytes.length && bytes[offset++] === 0xff) {
    while (bytes[offset] === 0xff) offset++;
    if (offset + 2 >= bytes.length) return;
    const marker = bytes[offset++];
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length || marker === 0xda || marker === 0xd9) return;
    if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8) {
      return [bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3)];
    }
    offset += length;
  }
}

function rasterIcon(bytes: Buffer, mime: string): string | undefined {
  const size = mime === 'image/png' ? pngSize(bytes) : mime === 'image/jpeg' ? jpegSize(bytes) : undefined;
  if (!size?.every(value => value > 0 && value <= 1024)) return;
  return 'data:' + mime + ';base64,' + bytes.toString('base64');
}

export async function fetchExtensionIcon(source: string, fetcher = publicMcpFetch): Promise<string | undefined> {
  if (source.startsWith('data:')) {
    const match = /^data:(image\/(?:png|jpeg));base64,([a-z0-9+/]+={0,2})$/i.exec(source);
    if (!match || match[2].length > Math.ceil(limit / 3) * 4) return;
    const bytes = Buffer.from(match[2], 'base64');
    if (bytes.length <= limit) return rasterIcon(bytes, match[1].toLowerCase());
    return;
  }
  const signal = AbortSignal.timeout(3500);
  const response = await fetcher(source, { headers: { Accept: mimeTypes.join(', ') }, signal });
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const mime = type === 'image/jpg' ? 'image/jpeg' : type ?? '';
  if (!response.ok || !response.body || !mimeTypes.includes(mime)
    || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel().catch(() => {});
    return;
  }
  const reader = response.body.getReader();
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return rasterIcon(Buffer.concat(chunks, size), mime);
      size += value.length;
      if (size > limit) return;
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
}

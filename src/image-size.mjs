// Read an image's pixel size from the first bytes of the file (no image library, no full
// download): JPEG SOF marker, PNG IHDR, GIF header, WebP VP8 / VP8L / VP8X. Returns null when the
// format is unknown or the header isn't within the first MAX_BYTES.
import { safeFetch } from './safe-fetch.mjs';
const MAX_BYTES = 64 * 1024;

export function sizeFromBytes(b) {
  if (b.length < 30) return null;
  // PNG
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  // GIF
  if (b.toString('ascii', 0, 3) === 'GIF') return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
  // WebP
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    const kind = b.toString('ascii', 12, 16);
    if (kind === 'VP8 ' && b.length >= 30) return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
    if (kind === 'VP8L' && b.length >= 25) {
      const bits = b.readUInt32LE(21);
      return { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (kind === 'VP8X' && b.length >= 30) return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
    return null;
  }
  // AVIF / HEIF (ISO BMFF): the 'ispe' property carries width and height.
  if (b.toString('ascii', 4, 8) === 'ftyp') {
    const i = b.indexOf('ispe');
    if (i > 0 && i + 16 <= b.length) return { w: b.readUInt32BE(i + 8), h: b.readUInt32BE(i + 12) };
    return null;
  }
  // JPEG: walk the markers to the first start-of-frame
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const marker = b[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const len = b.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
      i += 2 + len;
    }
  }
  return null;
}

// Fetch just enough of an image to read its size.
export async function probeImageSize(url, { timeoutMs = 6000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    // Through the guard: photo addresses come from feeds, including ones users add, so they must
    // never reach this computer or the local network.
    const res = await safeFetch(url, {
      headers: { Range: `bytes=0-${MAX_BYTES - 1}`, 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 NewsdeskBot/0.1', Accept: 'image/avif,image/webp,image/*;q=0.8' },
      signal: ctrl.signal, timeoutMs,
    });
    if (!res.ok || !res.body) return null;
    // Read with an explicit reader and cancel once the header is parsed. (Aborting inside a
    // for-await loop throws on exit, which would turn every success into "unknown".)
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0, size = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
      total += value.length;
      size = sizeFromBytes(Buffer.concat(chunks));
      if (size || total >= MAX_BYTES) break;
    }
    reader.cancel().catch(() => {});
    return size;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Image services that put the width in the URL: ask for a sharp version instead of the tiny
// thumbnail many feeds use (e.g. every BBC language service ships 240px images in RSS).
export function upgradeImageUrl(url) {
  if (!url) return url;
  return url
    .replace(/(ichef\.bbci\.co\.uk\/(?:ace\/ws|ace\/standard|news))\/\d{2,3}\//, '$1/800/')
    // CBS: the feed gives a 60x60 thumbnail; the same address serves any size.
    .replace(/(cbsnewsstatic\.com\/hub\/i\/r\/.*?\/thumbnail\/)\d{2,4}x\d{2,4}\//, '$11280x720/');
}

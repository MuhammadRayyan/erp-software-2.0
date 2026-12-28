/**
 * Pixel size of an image stored as a base64 data URL (how the app stores
 * logos, letterheads and signatures), read from the file's own header.
 * Works in the browser and on the server (no Buffer, no canvas), so the
 * printed page can reserve the right height for a header or footer image.
 *
 * Returns null for anything it cannot read: a corrupt or truncated file, an
 * unknown format, or an SVG without a size. Callers then leave the image out.
 */
export type ImageSize = { width: number; height: number };

const DATA_URL = /^data:image\/(png|jpe?g|gif|webp|svg\+xml);base64,([A-Za-z0-9+/]+={0,2})$/i;
const cache = new Map<string, ImageSize | null>();
const CACHE_LIMIT = 32;

function decodeBase64(value: string, maxBytes: number): Uint8Array | null {
  // Decode only as much as needed (whole 4-character groups).
  const chars = Math.min(value.length, Math.ceil(maxBytes / 3) * 4);
  let binary: string;
  try {
    binary = atob(value.slice(0, chars - (chars % 4)));
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const u16be = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1];
const u16le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u24le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const u32be = (b: Uint8Array, i: number) => ((b[i] << 24) >>> 0) + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
const ascii = (b: Uint8Array, i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));

function png(b: Uint8Array): ImageSize | null {
  if (b.length < 24 || b[0] !== 0x89 || ascii(b, 1, 3) !== "PNG" || ascii(b, 12, 4) !== "IHDR") return null;
  return { width: u32be(b, 16), height: u32be(b, 20) };
}

function gif(b: Uint8Array): ImageSize | null {
  if (b.length < 10 || ascii(b, 0, 3) !== "GIF") return null;
  return { width: u16le(b, 6), height: u16le(b, 8) };
}

function webp(b: Uint8Array): ImageSize | null {
  if (b.length < 30 || ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 4) !== "WEBP") return null;
  const chunk = ascii(b, 12, 4);
  if (chunk === "VP8 ") return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
  if (chunk === "VP8L") {
    const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8X") return { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 };
  return null;
}

function jpeg(b: Uint8Array): ImageSize | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) { i += 1; continue; }
    // Start-of-frame markers carry the size (C4 = Huffman table, C8 = reserved, CC = arithmetic table).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { width: u16be(b, i + 7), height: u16be(b, i + 5) };
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { i += 2; continue; }
    i += 2 + u16be(b, i + 2);
  }
  return null;
}

function svg(b: Uint8Array): ImageSize | null {
  const text = new TextDecoder().decode(b);
  const tag = /<svg\b[^>]*>/i.exec(text)?.[0];
  if (!tag) return null;
  const attr = (name: string) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag)?.[1];
  const length = (value: string | undefined) => {
    const match = value ? /^\s*([\d.]+)\s*(px)?\s*$/.exec(value) : null;
    return match ? Number(match[1]) : NaN;
  };
  const width = length(attr("width"));
  const height = length(attr("height"));
  if (width > 0 && height > 0) return { width, height };
  const box = attr("viewBox")?.trim().split(/[\s,]+/).map(Number);
  if (box && box.length === 4 && box[2] > 0 && box[3] > 0) return { width: box[2], height: box[3] };
  return null;
}

/** The type and pixel size of a PNG or JPEG file, from its own header; null for anything else. */
export function imageBytesSize(bytes: Uint8Array): (ImageSize & { type: "image/png" | "image/jpeg" }) | null {
  const asPng = png(bytes);
  const size = asPng ?? jpeg(bytes);
  return size && size.width > 0 && size.height > 0 ? { ...size, type: asPng ? "image/png" : "image/jpeg" } : null;
}

/** Width and height in pixels of a base64 image data URL, or null when it cannot be read. */
export function imageSize(dataUrl: unknown): ImageSize | null {
  if (typeof dataUrl !== "string") return null;
  if (cache.has(dataUrl)) return cache.get(dataUrl) ?? null;
  const match = DATA_URL.exec(dataUrl);
  let size: ImageSize | null = null;
  if (match) {
    const kind = match[1].toLowerCase();
    // JPEG sizes can sit after large metadata; SVG needs its root tag; the others are in the first bytes.
    const bytes = decodeBase64(match[2], kind === "jpeg" || kind === "jpg" ? Infinity : kind === "svg+xml" ? 64 * 1024 : 64);
    if (bytes) {
      size = kind === "png" ? png(bytes) : kind === "gif" ? gif(bytes) : kind === "webp" ? webp(bytes) : kind === "svg+xml" ? svg(bytes) : jpeg(bytes);
    }
    if (size && !(size.width > 0 && size.height > 0 && Number.isFinite(size.width) && Number.isFinite(size.height))) size = null;
  }
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
  cache.set(dataUrl, size);
  return size;
}

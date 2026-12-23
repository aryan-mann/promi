import { deflateSync, inflateSync } from 'node:zlib';
import { hueShiftPixels } from './pwa-color.mjs';

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_SIDE = 512;
const MAX_FILE = 4 * 1024 * 1024;
const BACKGROUND = [14, 17, 22];
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function crc(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = CRC_TABLE[(value ^ byte) & 255] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}
function invalid(message) { throw new Error(`Invalid PNG: ${message}`); }
function paeth(a, b, c) {
  const p = a + b - c, x = Math.abs(p - a), y = Math.abs(p - b), z = Math.abs(p - c);
  return x <= y && x <= z ? a : y <= z ? b : c;
}

/** Bounded decoder for 8-bit, noninterlaced RGBA PNGs, including all five filters. */
export function decodePng(input) {
  if (!Buffer.isBuffer(input) || input.length > MAX_FILE || input.length < 33
    || !input.subarray(0, 8).equals(SIGNATURE)) invalid('signature or file size');
  let offset = 8, width = 0, height = 0, ended = false, dataEnded = false;
  const compressed = [];
  let chunks = 0;
  while (offset < input.length) {
    if (++chunks > 4096) invalid('too many chunks');
    if (offset + 12 > input.length) invalid('truncated chunk');
    const length = input.readUInt32BE(offset);
    if (length > input.length - offset - 12) invalid('chunk length');
    const type = input.toString('ascii', offset + 4, offset + 8);
    const typeBytes = input.subarray(offset + 4, offset + 8);
    if (![...typeBytes].every((c) => c >= 65 && c <= 90 || c >= 97 && c <= 122)
      || (typeBytes[2] & 32)) invalid('chunk type');
    const payload = input.subarray(offset + 8, offset + 8 + length);
    if (crc(input.subarray(offset + 4, offset + 8 + length)) !== input.readUInt32BE(offset + 8 + length)) {
      invalid('CRC');
    }
    if (!width && type !== 'IHDR') invalid('IHDR must be first');
    if (type === 'IHDR') {
      if (width || length !== 13) invalid('IHDR');
      width = payload.readUInt32BE(0); height = payload.readUInt32BE(4);
      if (!width || !height || width > MAX_SIDE || height > MAX_SIDE) invalid('dimensions');
      if (payload[8] !== 8 || payload[9] !== 6 || payload[10] || payload[11] || payload[12]) {
        invalid('only 8-bit noninterlaced RGBA is supported');
      }
    } else if (type === 'IDAT') {
      if (dataEnded) invalid('nonconsecutive IDAT');
      compressed.push(payload);
    } else if (type === 'IEND') {
      if (length || !compressed.length) invalid('IEND');
      ended = true; offset += 12; break;
    } else {
      if (compressed.length) dataEnded = true;
      if (type === 'PLTE') {
        if (compressed.length || !length || length > 768 || length % 3) invalid('PLTE');
      } else if (!(typeBytes[0] & 32)) invalid('unsupported critical chunk');
      // Ancillary metadata is not needed; never propagate it into generated icons.
    }
    offset += 12 + length;
  }
  if (!ended || offset !== input.length) invalid('missing IEND or trailing bytes');
  const stride = width * 4, expected = height * (stride + 1);
  const raw = inflateSync(Buffer.concat(compressed), { maxOutputLength: expected });
  if (raw.length !== expected) invalid('decompressed length');
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1), filter = raw[row];
    if (filter > 4) invalid('filter');
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x;
      const a = x >= 4 ? pixels[i - 4] : 0, b = y ? pixels[i - stride] : 0;
      const c = y && x >= 4 ? pixels[i - stride - 4] : 0;
      const prediction = filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b
        : filter === 3 ? Math.floor((a + b) / 2) : paeth(a, b, c);
      pixels[i] = (raw[row + 1 + x] + prediction) & 255;
    }
  }
  return { width, height, pixels };
}

function chunk(type, data) {
  const output = Buffer.alloc(data.length + 12);
  output.writeUInt32BE(data.length, 0); output.write(type, 4, 4, 'ascii');
  data.copy(output, 8);
  output.writeUInt32BE(crc(output.subarray(4, -4)), output.length - 4);
  return output;
}
function encode(size, pixels) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4);
  header[8] = 8; header[9] = 6;
  const stride = size * 4, raw = Buffer.alloc(size * (stride + 1));
  for (let y = 0; y < size; y++) pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// Exact box-area downsampling, accumulating premultiplied color to avoid dark fringes.
function resize(pixels, size) {
  if (size === MAX_SIDE) return Buffer.from(pixels);
  const output = Buffer.alloc(size * size * 4), scale = MAX_SIDE / size;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const left = x * scale, right = (x + 1) * scale, top = y * scale, bottom = (y + 1) * scale;
    let alpha = 0, r = 0, g = 0, b = 0;
    for (let sy = Math.floor(top); sy < Math.ceil(bottom); sy++) {
      const wy = Math.min(sy + 1, bottom) - Math.max(sy, top);
      for (let sx = Math.floor(left); sx < Math.ceil(right); sx++) {
        const weight = wy * (Math.min(sx + 1, right) - Math.max(sx, left));
        const i = (sy * MAX_SIDE + sx) * 4, a = pixels[i + 3] * weight;
        alpha += a; r += pixels[i] * a; g += pixels[i + 1] * a; b += pixels[i + 2] * a;
      }
    }
    const i = (y * size + x) * 4;
    if (alpha) {
      output[i] = Math.round(r / alpha); output[i + 1] = Math.round(g / alpha); output[i + 2] = Math.round(b / alpha);
    }
    output[i + 3] = Math.round(alpha / (scale * scale));
  }
  return output;
}

function padded(pixels, size, emblemSize) {
  const emblem = resize(pixels, emblemSize), output = Buffer.alloc(size * size * 4);
  const offset = (size - emblemSize) / 2;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4, ex = x - offset, ey = y - offset;
    const inside = ex >= 0 && ey >= 0 && ex < emblemSize && ey < emblemSize;
    const j = (ey * emblemSize + ex) * 4, a = inside ? emblem[j + 3] / 255 : 0;
    for (let c = 0; c < 3; c++) output[i + c] = Math.round((inside ? emblem[j + c] * a : 0) + BACKGROUND[c] * (1 - a));
    output[i + 3] = 255;
  }
  return output;
}

export function generatePwaIcons(source, color) {
  const image = decodePng(source);
  if (image.width !== MAX_SIDE || image.height !== MAX_SIDE) throw new Error('Expected the standard 512x512 emblem');
  const pixels = hueShiftPixels(image.pixels, color);
  const icons = new Map();
  for (const size of [192, 512, 32, 16]) {
    icons.set(size >= 192 ? `pwa-${size}.png` : `favicon-${size}.png`, encode(size, resize(pixels, size)));
  }
  // 288px square has a 407.3px diagonal: wholly inside the 409.6px safe circle.
  icons.set('pwa-maskable-512.png', encode(512, padded(pixels, 512, 288)));
  icons.set('apple-touch-icon.png', encode(180, padded(pixels, 180, 144)));
  return icons;
}

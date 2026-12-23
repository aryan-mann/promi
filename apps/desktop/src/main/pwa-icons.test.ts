import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decodePng, generatePwaIcons } from '../../scripts/pwa-icons.mjs';
import { hueFromHex, hueShiftPixels } from '../../scripts/pwa-color.mjs';

const source = readFileSync(new URL('../renderer/public/assets/pwa-512.png', import.meta.url));
const original = decodePng(source);
const icons = generatePwaIcons(source, null);

// Independent fixture writer, so decoder rejection tests include valid CRCs.
function chunk(name: string, payload: Buffer): Buffer {
  const typeAndData = Buffer.concat([Buffer.from(name), payload]);
  let crc = 0xffffffff;
  for (const byte of typeAndData) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  const length = Buffer.alloc(4), checksum = Buffer.alloc(4);
  length.writeUInt32BE(payload.length); checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, typeAndData, checksum]);
}
function fixture(width = 1, height = 1, raw = Buffer.from([0, 200, 0, 0, 255]), options: { depth?: number; type?: number; interlace?: number } = {}): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4);
  header[8] = options.depth ?? 8; header[9] = options.type ?? 6; header[12] = options.interlace ?? 0;
  return Buffer.concat([source.subarray(0, 8), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function pixel(pixels: Uint8Array, size: number, x: number, y: number): number[] {
  return Array.from(pixels.slice((y * size + x) * 4, (y * size + x) * 4 + 4));
}

describe('PWA emblem icons', () => {
  it('uses the real standard emblem and emits all six correctly sized PNGs', () => {
    expect([original.width, original.height]).toEqual([512, 512]);
    expect([...icons.keys()].sort()).toEqual([
      'apple-touch-icon.png', 'favicon-16.png', 'favicon-32.png', 'pwa-192.png', 'pwa-512.png', 'pwa-maskable-512.png',
    ]);
    for (const [name, buffer] of icons) {
      const size = name === 'apple-touch-icon.png' ? 180 : Number(name.match(/(\d+)\.png$/)?.[1]);
      const decoded = decodePng(buffer);
      expect([decoded.width, decoded.height]).toEqual([size, size]);
    }
    expect(decodePng(icons.get('pwa-512.png')!).pixels).toEqual(original.pixels);
  });

  it('preserves regular-icon transparency and all full-size alpha bytes after recoloring', () => {
    const colored = decodePng(generatePwaIcons(source, '#00ff00').get('pwa-512.png')!);
    let visible = 0;
    for (let i = 0; i < original.pixels.length; i += 4) {
      expect(colored.pixels[i + 3]).toBe(original.pixels[i + 3]);
      if (original.pixels[i + 3] && original.pixels[i]! > original.pixels[i + 1]!) visible++;
    }
    expect(visible).toBeGreaterThan(1000);
    expect(colored.pixels).toEqual(Buffer.from(hueShiftPixels(original.pixels, '#00ff00')));
    for (const name of ['pwa-192.png', 'favicon-32.png', 'favicon-16.png']) {
      const { pixels } = decodePng(icons.get(name)!);
      expect(pixels.some((value, i) => i % 4 === 3 && value === 0)).toBe(true);
      expect(pixels.some((value, i) => i % 4 === 3 && value > 0)).toBe(true);
    }
  });

  it('downsamples premultiplied alpha without black fringes', () => {
    const raw = Buffer.alloc(512 * (512 * 4 + 1));
    for (let y = 101; y < 401; y++) for (let x = 101; x < 401; x++) {
      const i = y * (512 * 4 + 1) + 1 + x * 4;
      raw[i] = 200; raw[i + 3] = 255;
    }
    const small = decodePng(generatePwaIcons(fixture(512, 512, raw), null).get('favicon-16.png')!);
    let partial = false;
    for (let i = 0; i < small.pixels.length; i += 4) {
      if (small.pixels[i + 3]) expect(small.pixels[i]).toBe(200);
      if (small.pixels[i + 3]! > 0 && small.pixels[i + 3]! < 255) partial = true;
    }
    expect(partial).toBe(true);
  });

  it('keeps the same emblem in the maskable safe circle and makes padded formats opaque', () => {
    const maskable = decodePng(icons.get('pwa-maskable-512.png')!);
    let artwork = 0;
    for (const name of ['pwa-maskable-512.png', 'apple-touch-icon.png']) {
      const image = decodePng(icons.get(name)!);
      for (let i = 3; i < image.pixels.length; i += 4) expect(image.pixels[i]).toBe(255);
      expect(pixel(image.pixels, image.width, 0, 0)).toEqual([14, 17, 22, 255]);
    }
    for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) {
      const p = pixel(maskable.pixels, 512, x, y);
      if (p[0] !== 14 || p[1] !== 17 || p[2] !== 22) {
        artwork++;
        expect(Math.hypot(x + 0.5 - 256, y + 0.5 - 256)).toBeLessThan(204.8);
      }
    }
    expect(artwork).toBeGreaterThan(1000);
    // Independent source-area integration at landmarks proves this is the same emblem.
    for (const [x, y] of [[144, 38], [144, 144], [180, 210], [45, 180]] as const) {
      const scale = 512 / 288, totals = [0, 0, 0], background = [14, 17, 22];
      let alpha = 0;
      for (let sy = Math.floor(y * scale); sy < Math.ceil((y + 1) * scale); sy++) {
        for (let sx = Math.floor(x * scale); sx < Math.ceil((x + 1) * scale); sx++) {
          const weight = (Math.min(sx + 1, (x + 1) * scale) - Math.max(sx, x * scale))
            * (Math.min(sy + 1, (y + 1) * scale) - Math.max(sy, y * scale));
          const p = pixel(original.pixels, 512, sx, sy), a = p[3]! * weight;
          alpha += a;
          for (let c = 0; c < 3; c++) totals[c] = totals[c]! + p[c]! * a;
        }
      }
      const coverage = Math.round(alpha / (scale * scale)) / 255;
      const expected = totals.map((total, c) => Math.round((alpha ? Math.round(total / alpha) : 0)
        * coverage + background[c]! * (1 - coverage)));
      expect(pixel(maskable.pixels, 512, x + 112, y + 112)).toEqual([...expected, 255]);
    }
  });
});

describe('browser-safe hue rotation', () => {
  it('rotates hues without tinting neutral pixels or changing saturation, value or alpha', () => {
    const pixels = new Uint8ClampedArray([200, 50, 50, 127, 80, 80, 80, 0, 50, 200, 50, 255]);
    expect(hueShiftPixels(pixels, '#00ff00')).toEqual(new Uint8Array([50, 200, 50, 127, 80, 80, 80, 0, 50, 50, 200, 255]));
    expect(hueShiftPixels(pixels, null)).toEqual(new Uint8Array(pixels));
    expect(hueShiftPixels(pixels, '#ff0000')).toEqual(new Uint8Array(pixels));
    expect(pixels[0]).toBe(200);
    expect(hueFromHex('#0000FF')).toBe(240);
    expect(() => hueFromHex('red')).toThrow();
    expect(() => hueShiftPixels(new Uint8Array(3), null)).toThrow();
  });
});

describe('bounded PNG decoding', () => {
  it('reconstructs all supported filter types', () => {
    for (let filter = 0; filter <= 4; filter++) {
      expect(decodePng(fixture(1, 1, Buffer.from([filter, 200, 0, 0, 255]))).pixels).toEqual(Buffer.from([200, 0, 0, 255]));
    }
  });
  it('rejects signatures, CRC corruption, truncation, chunk bounds and trailing data', () => {
    expect(() => decodePng(Buffer.alloc(33))).toThrow();
    const corrupt = Buffer.from(source); corrupt[29] = corrupt[29]! ^ 1;
    expect(() => decodePng(corrupt)).toThrow(/CRC/);
    const hugeChunk = Buffer.from(source); hugeChunk.writeUInt32BE(0xffffffff, 8);
    for (const bad of [hugeChunk, source.subarray(0, -1), Buffer.concat([source, Buffer.from([0])])]) {
      expect(() => decodePng(bad)).toThrow();
    }
  });
  it('rejects oversized/zero dimensions, unsupported formats, filters and inflated bounds', () => {
    for (const bad of [fixture(513), fixture(0), fixture(1, 513), fixture(1, 0),
      fixture(1, 1, undefined, { depth: 16 }), fixture(1, 1, undefined, { type: 2 }),
      fixture(1, 1, undefined, { interlace: 1 }), fixture(1, 1, Buffer.from([5, 0, 0, 0, 0])),
      fixture(1, 1, Buffer.alloc(4)), fixture(1, 1, Buffer.alloc(1024 * 1024)), Buffer.alloc(4 * 1024 * 1024 + 1)]) {
      expect(() => decodePng(bad)).toThrow();
    }
    expect(() => generatePwaIcons(fixture(), null)).toThrow(/512x512/);
    expect(() => generatePwaIcons(source, '#fff')).toThrow(/rrggbb/);
  });
});

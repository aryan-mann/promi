// Browser-safe HSV hue rotation. The standard emblem's reference hue is red (0°).
export function hueFromHex(color) {
  if (typeof color !== 'string' || !/^#[\da-f]{6}$/i.test(color)) {
    throw new Error('Expected a #rrggbb color');
  }
  return hue(...[1, 3, 5].map((offset) => parseInt(color.slice(offset, offset + 2), 16)));
}

function hue(r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
  if (!delta) return 0;
  const sector = max === r ? (g - b) / delta : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return ((sector * 60) % 360 + 360) % 360;
}

/** Return a copy, preserving HSV saturation/value and every alpha byte. */
export function hueShiftPixels(pixels, color) {
  if (!(pixels instanceof Uint8Array) && !(pixels instanceof Uint8ClampedArray)) {
    throw new Error('Expected RGBA bytes');
  }
  if (pixels.length % 4) throw new Error('Expected complete RGBA pixels');
  const result = new Uint8Array(pixels);
  if (color === null) return result;
  const rotation = hueFromHex(color);
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
    const max = Math.max(r, g, b), min = Math.min(r, g, b), chroma = max - min;
    const h = ((hue(r, g, b) + rotation) % 360) / 60;
    const x = chroma * (1 - Math.abs(h % 2 - 1));
    const rgb = h < 1 ? [chroma, x, 0] : h < 2 ? [x, chroma, 0] : h < 3 ? [0, chroma, x]
      : h < 4 ? [0, x, chroma] : h < 5 ? [x, 0, chroma] : [chroma, 0, x];
    for (let c = 0; c < 3; c++) result[i + c] = Math.round(rgb[c] + min);
  }
  return result;
}

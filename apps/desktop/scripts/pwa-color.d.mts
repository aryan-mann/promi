/** Hue in degrees [0, 360); achromatic colors use zero. Rejects non-#rrggbb input. */
export function hueFromHex(color: string): number;
/** Returns a fresh RGBA byte array; never changes input or alpha. */
export function hueShiftPixels(pixels: Uint8Array | Uint8ClampedArray, color: string | null): Uint8Array;

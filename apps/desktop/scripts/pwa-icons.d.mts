/// <reference types="node" />
export interface DecodedPng {
  width: number;
  height: number;
  pixels: Buffer;
}
export function decodePng(input: Buffer): DecodedPng;
export function generatePwaIcons(source: Buffer, color: string | null): Map<string, Buffer>;

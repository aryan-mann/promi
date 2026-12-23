import {
  closeSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { ImageContent } from "@earendil-works/pi-ai";
import { MAX_SESSION_IMAGE_BYTES, type SessionImage } from "@promi/protocol";

export const MAX_LOCAL_IMAGE_BYTES = 25 * 1024 * 1024;

export interface LocalImageDescriptor {
  path: string;
  contentType: "image/avif" | "image/gif" | "image/jpeg" | "image/png" | "image/webp";
  size: number;
}

/** Resolve user-visible raster media independently from the model's filesystem grants. */
export function resolveLocalImage(input: string, relativeTo: string, authorize?: (requested: string, canonical: string) => void): LocalImageDescriptor {
  const requested = input.startsWith("file:") ? fileURLToPath(new URL(input)) : input;
  const absolute = isAbsolute(requested) ? resolve(requested) : resolve(relativeTo, requested);
  const path = realpathSync(absolute);
  authorize?.(absolute, path);
  const stats = statSync(path);
  if (!stats.isFile()) throw new Error("Image path is not a regular file");
  if (stats.size > MAX_LOCAL_IMAGE_BYTES) {
    throw new Error("Image is larger than 25 MB");
  }

  const header = Buffer.alloc(32);
  const descriptor = openSync(path, "r");
  let bytesRead = 0;
  try {
    bytesRead = readSync(descriptor, header, 0, header.byteLength, 0);
  } finally {
    closeSync(descriptor);
  }
  const contentType = detectImageContentType(header.subarray(0, bytesRead));
  if (!contentType) throw new Error("File is not a supported raster image");
  return { path, contentType, size: stats.size };
}

export function detectImageContentType(
  bytes: Uint8Array,
): LocalImageDescriptor["contentType"] | undefined {
  const header = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (header.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return "image/jpeg";
  }
  const signature = header.toString("ascii", 0, 12);
  if (signature.startsWith("GIF87a") || signature.startsWith("GIF89a")) return "image/gif";
  if (signature.startsWith("RIFF") && signature.slice(8, 12) === "WEBP") return "image/webp";
  if (signature.slice(4, 8) === "ftyp" && ["avif", "avis"].includes(signature.slice(8, 12))) {
    return "image/avif";
  }
  return undefined;
}

/** Decode and verify an image supplied by a renderer before it reaches Pi or session storage. */
export function validateSessionImages(images: readonly SessionImage[]): ImageContent[] {
  return images.map((image) => {
    const bytes = Buffer.from(image.data, "base64");
    if (bytes.byteLength > MAX_SESSION_IMAGE_BYTES) {
      throw new Error("Each attached image must be 5 MB or smaller");
    }
    if (bytes.toString("base64") !== image.data) {
      throw new Error("Attached image data is invalid");
    }
    const detected = detectImageContentType(bytes.subarray(0, 32));
    if (detected !== image.mimeType) {
      throw new Error("Attached image type does not match its contents");
    }
    return { type: "image", data: image.data, mimeType: image.mimeType };
  });
}

import { MAX_SESSION_IMAGE_BYTES, type SessionImage } from "@promi/protocol";

import { MAX_COMPOSER_FILE_BYTES } from "../../composer-attachments.js";
import type { ComposerDraft } from "../../composer-draft.js";

export interface ComposerImage extends SessionImage {
  readonly id: string;
  readonly name: string;
}

export function mergeUniqueComposerImages(
  current: readonly ComposerImage[],
  incoming: readonly ComposerImage[],
): ComposerImage[] {
  const merged = [...current];
  const seenData = new Set(current.map((image) => image.data));
  for (const image of incoming) {
    if (seenData.has(image.data)) continue;
    seenData.add(image.data);
    merged.push(image);
  }
  return merged;
}

export function applyComposerImageDraft(current: readonly ComposerImage[], draft: ComposerDraft): ComposerImage[] {
  // IDs and labels below belong only to this local preview. They never claim to
  // be original filenames/native attachment identities or go onto the wire.
  const restored = (draft.images ?? []).map((image, index) => ({ ...image,
    id: `retained-draft-${draft.id}-${index}`,
    name: `Retained image ${index + 1} (original name unavailable)`,
  }));
  return mergeUniqueComposerImages(current, restored);
}


export function composerImagePayload({ data, mimeType }: SessionImage): SessionImage {
  return { data, mimeType };
}

export function isSupportedImageType(type: string): type is SessionImage["mimeType"] {
  return (
    type === "image/png" ||
    type === "image/jpeg" ||
    type === "image/gif" ||
    type === "image/webp"
  );
}

export async function readImage(file: File): Promise<ComposerImage> {
  const mimeType = file.type;
  if (!isSupportedImageType(mimeType)) {
    throw new Error("Choose a PNG, JPEG, GIF, or WebP image");
  }
  if (file.size > MAX_COMPOSER_FILE_BYTES) {
    throw new Error(`${file.name || "This image"} is larger than 20 MB`);
  }
  const prepared = file.size > MAX_SESSION_IMAGE_BYTES ? await compressImage(file) : file;
  return {
    id: crypto.randomUUID(),
    name: file.name || "Pasted image",
    mimeType: prepared.type === "image/jpeg" ? "image/jpeg" : mimeType,
    data: await blobBase64(prepared),
  };
}

async function compressImage(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(
      1,
      3_000 / Math.max(bitmap.width, bitmap.height),
      Math.sqrt(4_000_000 / Math.max(1, bitmap.width * bitmap.height)),
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(bitmap.width * scale));
    canvas.height = Math.max(1, Math.floor(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not compress this image");
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.84, 0.7, 0.55]) {
      const blob = await canvasBlob(canvas, quality);
      if (blob.size <= MAX_SESSION_IMAGE_BYTES) return blob;
    }
    throw new Error("This image is too detailed to compress below 5 MB");
  } finally {
    bitmap.close();
  }
}

function canvasBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Could not compress this image"));
    }, "image/jpeg", quality);
  });
}

function blobBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read this image"));
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const separator = result.indexOf(",");
      if (separator < 0) reject(new Error("Could not read this image"));
      else resolve(result.slice(separator + 1));
    };
    reader.readAsDataURL(blob);
  });
}

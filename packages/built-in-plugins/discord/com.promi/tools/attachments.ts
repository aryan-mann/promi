import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { schema } from "@promi/runtime/native";

export const files = schema.arr(schema.obj({
  path: schema.str({ minLength: 1, maxLength: 4096, description: "Local file under Promi artifacts, absolute or relative to that root. No URLs or symlinks." }),
  name: schema.opt(schema.str({ maxLength: 100, description: "Public filename with matching extension. Defaults to attachment-1.gif etc., not the local name." })),
  description: schema.opt(schema.str({ minLength: 1, maxLength: 1024, pattern: "\\S", description: "Public alt text." })),
  spoiler: schema.opt(schema.bool()),
}), { minItems: 1, maxItems: 10, description: "GIF, PNG, JPEG, WebP, MP4, MOV, WebM, MP3, WAV, OGG, FLAC or PDF. 10 MiB total. Only share owner-approved content." });

type Input = schema.Static<typeof files>[number];
export type Attachment = { filename: string; description?: string; data: Blob };
export function summary({ filename, data }: Attachment) { return { filename, size: data.size, type: data.type }; }

// Catch mismatches, not a decoder or a substitute for reviewing the artifact.
function mime(ext: string, bytes: Buffer) {
  const starts = (value: string, offset = 0) => bytes.toString("latin1", offset, offset + value.length) === value;
  if (ext === "gif" && (starts("GIF89a") || starts("GIF87a"))) return "image/gif";
  if (ext === "png" && starts("\x89PNG\r\n\x1a\n")) return "image/png";
  if ((ext === "jpg" || ext === "jpeg") && starts("\xff\xd8\xff")) return "image/jpeg";
  if (ext === "webp" && starts("RIFF") && starts("WEBP", 8)) return "image/webp";
  if (ext === "mp4" && starts("ftyp", 4)) return "video/mp4";
  if (ext === "mov" && starts("ftyp", 4)) return "video/quicktime";
  if (ext === "webm" && starts("\x1a\x45\xdf\xa3")) return "video/webm";
  if (ext === "mp3" && (starts("ID3") || (bytes[0] === 255 && ((bytes[1] ?? 0) & 0xe0) === 0xe0))) return "audio/mpeg";
  if (ext === "wav" && starts("RIFF") && starts("WAVE", 8)) return "audio/wav";
  if (ext === "ogg" && starts("OggS")) return "audio/ogg";
  if (ext === "flac" && starts("fLaC")) return "audio/flac";
  if (ext === "pdf" && starts("%PDF-")) return "application/pdf";
  throw new Error("Unsupported attachment or file header does not match the extension.");
}

async function snapshot(root: string, path: string, remaining: number) {
  const denied = new Error("Use a regular, unlinked file inside Promi artifacts. Check the path and permissions.");
  const rel = relative(root, path);
  if (!rel || isAbsolute(rel) || rel.split(sep).some(part => part.startsWith(".")) || await realpath(path) !== path) throw denied;
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n) throw denied;
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const check = async () => {
      const now = await handle.stat({ bigint: true });
      if (!now.isFile() || now.nlink !== 1n || now.dev !== before.dev || now.ino !== before.ino ||
          now.ctimeNs !== before.ctimeNs || now.size !== before.size || await realpath(path) !== path) throw denied;
    };
    await check();
    if (before.size <= 0n || before.size > remaining) throw new Error("Files must be nonempty and total at most 10 MiB.");
    const bytes = Buffer.alloc(Number(before.size));
    for (let offset = 0; offset < bytes.length;) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw denied;
      offset += bytesRead;
    }
    await check();
    return bytes;
  } finally { await handle.close(); }
}

export async function prepare(root: string | null, inputs: readonly Input[] = [], html?: string) {
  const result: Attachment[] = [];
  if (html !== undefined) {
    if (!html.trim()) throw new Error("HTML must not be blank.");
    result.push({ filename: "demo.html", data: new Blob([html], { type: "text/html" }) });
  }
  if (!inputs.length) return result;
  if (!root || !isAbsolute(root) || await realpath(root).catch(() => null) !== root) throw new Error("Promi artifacts unavailable.");
  if (inputs.length + result.length > 10) throw new Error("At most 10 attachments including HTML.");
  let remaining = 10 * 1024 * 1024 - (result[0]?.data.size ?? 0);
  for (const [i, input] of inputs.entries()) {
    if (input.path.split(sep).includes("..") || /^[a-z]+:\/\//i.test(input.path)) throw new Error("Use an artifact path without URLs or traversal.");
    const ext = extname(input.path).slice(1).toLowerCase();
    const base = input.name ?? `attachment-${i + 1}.${ext}`;
    if (!/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/.test(base) || extname(base).slice(1).toLowerCase() !== ext) {
      throw new Error("Use letters, numbers, - or _ and the original extension for the public filename.");
    }
    const filename = input.spoiler && !base.startsWith("SPOILER_") ? `SPOILER_${base}` : base;
    if (result.some(item => item.filename.toLowerCase() === filename.toLowerCase())) throw new Error("Use distinct public filenames.");
    const bytes = await snapshot(root, resolve(root, input.path), remaining).catch(error => {
      if (error instanceof Error && !("code" in error)) throw error;
      throw new Error("Cannot open this attachment. Use a regular file in Promi artifacts.");
    });
    remaining -= bytes.length;
    result.push({ filename, description: input.description, data: new Blob([bytes], { type: mime(ext, bytes) }) });
  }
  return result;
}

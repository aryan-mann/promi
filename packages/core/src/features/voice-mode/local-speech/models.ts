import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const RELEASE = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0";

export interface ModelFile {
  readonly name: string;
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
}

/** Kokoro v1.0, int8 (about 5× faster than real time on an 8-core CPU), and its voices. */
export const MODEL_FILES: readonly ModelFile[] = [
  { name: "kokoro-v1.0.int8.onnx", url: `${RELEASE}/kokoro-v1.0.int8.onnx`, bytes: 92_361_271, sha256: "6e742170d309016e5891a994e1ce1559c702a2ccd0075e67ef7157974f6406cb" },
  { name: "voices-v1.0.bin", url: `${RELEASE}/voices-v1.0.bin`, bytes: 28_214_398, sha256: "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d" },
];

/** A file that exists with the expected size is trusted; its hash was checked when it was saved. */
function present(path: string, file: ModelFile): boolean {
  try { return statSync(path).size === file.bytes; } catch { return false; }
}

async function sha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  const handle = await open(path, "r");
  try {
    for await (const chunk of handle.createReadStream()) hash.update(chunk as Buffer);
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}

/**
 * Make sure the model files are in `directory`, downloading any that are missing. Each download
 * goes to a private partial file, is checked against its pinned SHA-256, then renamed into place,
 * so an interrupted or corrupt download is never used.
 */
export async function ensureModelFiles(
  directory: string,
  options: { readonly fetch?: typeof fetch; readonly signal?: AbortSignal; readonly files?: readonly ModelFile[] } = {},
): Promise<Record<string, string>> {
  const files = options.files ?? MODEL_FILES;
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const paths: Record<string, string> = {};
  for (const file of files) {
    const path = join(directory, file.name);
    paths[file.name] = path;
    if (present(path, file)) continue;
    const partial = `${path}.${String(process.pid)}.partial`;
    try {
      const response = await (options.fetch ?? fetch)(file.url, options.signal ? { signal: options.signal } : {});
      if (!response.ok || !response.body) throw new Error(`Downloading ${file.name} failed (${String(response.status)})`);
      await pipeline(Readable.fromWeb(response.body as import("node:stream/web").ReadableStream), createWriteStream(partial, { mode: 0o600 }), options.signal ? { signal: options.signal } : {});
      const size = statSync(partial).size;
      if (size !== file.bytes) throw new Error(`Downloaded ${file.name} is ${String(size)} bytes, expected ${String(file.bytes)}`);
      const digest = await sha256(partial);
      if (digest !== file.sha256) throw new Error(`Downloaded ${file.name} doesn't match its checksum`);
      renameSync(partial, path);
    } finally {
      if (existsSync(partial)) rmSync(partial, { force: true });
    }
  }
  return paths;
}

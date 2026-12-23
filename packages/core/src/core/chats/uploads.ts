import { constants, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { open, unlink } from "node:fs/promises";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { MAX_CHAT_UPLOAD_BYTES, type ChatUpload } from "@promi/protocol";
import { openPrivateSqliteDatabase } from "@promi/runtime/node";
import type { AppPaths } from "@promi/config";

const indexFile = "chat-uploads.sqlite";
const errCode = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;

export function safeUploadName(input: string): string {
  const name = basename(input.replace(/\\/gu, "/")).normalize("NFC")
    .replace(/[<>:"|?*\p{Cc}\p{Cf}]/gu, "_").trim().replace(/^\.+|[. ]+$/gu, "");
  const extension = extname(name);
  const suffix = Buffer.byteLength(extension) <= 24 ? extension : "";
  let prefix = "";
  for (const char of suffix ? name.slice(0, -suffix.length) : name) {
    if (Buffer.byteLength(prefix + char + suffix) > 180) break;
    prefix += char;
  }
  return `${prefix || "attachment"}${suffix}`;
}

function dateFolder(now: Date, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat("en", { calendar: "iso8601", numberingSystem: "latn", year: "numeric", month: "2-digit", day: "2-digit", timeZone }).formatToParts(now);
  return ["year", "month", "day"].map(field => parts.find(part => part.type === field)?.value).join("-");
}

// The profile and its private ancestors are the host's trust boundary. Do not follow
// directory symlinks beneath the profile, or grants would depend on mutable aliases.
function assertPrivateDirectory(path: string): void {
  const entry = lstatSync(path);
  if (!entry.isDirectory() || (entry.mode & 0o077) !== 0 || entry.uid !== process.getuid?.() || realpathSync(path) !== path) {
    throw new Error("The upload directory is not private or is a symbolic link.");
  }
}
function privateDirectory(path: string): void {
  try { mkdirSync(path, { mode: 0o700 }); }
  catch (error) { if (errCode(error) !== "EEXIST") throw error; }
  assertPrivateDirectory(path);
}

export class ChatUploads {
  private readonly db;
  private readonly root: string;
  private readonly index: string;

  constructor(paths: AppPaths, private readonly now = () => new Date()) {
    this.root = join(realpathSync(paths.root), "uploads");
    // Materialize the deny boundary before any sandbox starts (Linux may omit
    // nonexistent deny paths). Existing entries are validated before any save/read.
    try { mkdirSync(this.root, { mode: 0o700 }); }
    catch (error) { if (errCode(error) !== "EEXIST") throw error; }
    this.index = join(dirname(this.root), indexFile);
    this.db = openPrivateSqliteDatabase(this.index);
    try {
      this.db.exec(`CREATE TABLE IF NOT EXISTS chat_upload_files (
        leaf TEXT PRIMARY KEY, chat TEXT NOT NULL, device TEXT NOT NULL, inode TEXT NOT NULL, birth TEXT NOT NULL
      ) STRICT`);
    } catch (error) { this.db.close(); throw error; }
  }

  async save(chat: string, filename: string, bytes: Buffer, timezone?: string): Promise<ChatUpload> {
    if (bytes.byteLength > MAX_CHAT_UPLOAD_BYTES) throw new Error("This file is larger than 20 MB.");
    const date = dateFolder(this.now(), timezone);
    const directory = join(this.root, date);
    privateDirectory(this.root);
    privateDirectory(directory);
    const name = safeUploadName(filename);
    const extension = extname(name);
    const stem = extension ? name.slice(0, -extension.length) : name;
    const record = this.db.prepare("INSERT INTO chat_upload_files (leaf, chat, device, inode, birth) VALUES (?, ?, ?, ?, ?)");
    const reserved = this.db.prepare("SELECT 1 FROM chat_upload_files WHERE leaf = ?");
    for (let i = 1; i <= 10_000; i++) {
      const storedName = i === 1 ? name : `${stem} (${i})${extension}`;
      const leaf = `${date}/${storedName}`;
      const path = join(directory, storedName);
      if (reserved.get(leaf)) continue; // Missing files must not be replaced under existing references.
      let file;
      try { file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); }
      catch (error) { if (errCode(error) === "EEXIST") continue; throw error; }
      const stat = await file.stat({ bigint: true }).catch(async error => { await file.close(); throw error; });
      try {
        await file.writeFile(bytes);
        await file.sync();
        await file.close();
        record.run(leaf, chat, String(stat.dev), String(stat.ino), String(stat.birthtimeNs));
        return { name: storedName, path, size: bytes.byteLength };
      } catch (error) {
        await file.close().catch(() => {});
        // Never replace or unlink another writer's entry. Outside a private namespace, fail closed.
        try {
          assertPrivateDirectory(this.root); assertPrivateDirectory(directory);
          const current = lstatSync(path, { bigint: true });
          if (current.dev === stat.dev && current.ino === stat.ino) await unlink(path);
        } catch { /* no usable reference was issued */ }
        throw error;
      }
    }
    throw new Error("Too many uploads have this name. Rename the file and try again.");
  }

  readableRoot(): string | undefined {
    try { assertPrivateDirectory(this.root); return this.root; }
    catch { return undefined; }
  }

  privatePaths(): string[] { return [this.index, ...["-journal", "-wal", "-shm"].map(suffix => this.index + suffix)]; }

  protectedWritePaths(): string[] { return [this.root, ...this.privatePaths()]; }

  protects(canonical: string): boolean {
    return canonical === this.root || canonical.startsWith(this.root + sep) || this.privatePaths().includes(canonical);
  }

  /** Exact canonical leaves only; a date directory is never a file grant. */
  canRead(chat: string, canonical: string): boolean {
    const parts = relative(this.root, canonical).split(sep);
    if (parts.length !== 2 || !/^\d{4}-\d{2}-\d{2}$/u.test(parts[0]!)) return false;
    try {
      assertPrivateDirectory(this.root);
      assertPrivateDirectory(dirname(canonical));
      const stat = lstatSync(canonical, { bigint: true });
      if (!stat.isFile() || stat.nlink !== 1n || stat.uid !== BigInt(process.getuid!()) || (stat.mode & 0o077n) !== 0n) return false;
      return !!this.db.prepare("SELECT 1 FROM chat_upload_files WHERE leaf = ? AND chat = ? AND device = ? AND inode = ? AND birth = ?")
        .get(parts.join("/"), chat, String(stat.dev), String(stat.ino), String(stat.birthtimeNs));
    } catch { return false; }
  }

  close(): void { this.db.close(); }
}

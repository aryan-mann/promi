import { MAX_FOLDER_BROWSE_ENTRIES, type FolderBrowseRequest, type FolderBrowseResult } from "@promi/protocol";
import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

/**
 * Lists the folders inside one folder for the renderer's folder picker. This is a presentation
 * capability for the signed-in person, like local image previews: it returns names only, reads no
 * file contents, and grants no model access. Choosing a folder still goes through the ordinary
 * trust or open request, which the core validates as before. Hidden folders are left out of the
 * listing; typing their path still opens them.
 */
/**
 * macOS holds a filesystem call open while it asks, on the Mac itself, whether Promi may see a
 * protected folder (Documents, Desktop, Downloads, removable and network volumes). Nobody may be
 * at that Mac, so a listing gives up after a few seconds instead of hanging. The blocked call
 * itself can't be cancelled; repeated requests for the same folder share it rather than piling
 * more blocked calls onto Node's small filesystem thread pool.
 */
const LISTING_TIMEOUT_MS = 4_000;
const inFlight = new Map<string, Promise<FolderBrowseResult>>();

export async function browseFolders(input: FolderBrowseRequest, home = homedir()): Promise<FolderBrowseResult> {
  const key = `${home}\0${input.path?.trim() || "~"}`;
  let listing = inFlight.get(key);
  if (!listing) {
    listing = listFolders(input, home).finally(() => inFlight.delete(key));
    inFlight.set(key, listing);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(
      "That folder didn't open. If the Mac running Promi is asking for permission to see it, allow it there and try again.",
    )), LISTING_TIMEOUT_MS);
  });
  try {
    return await Promise.race([listing, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function listFolders(input: FolderBrowseRequest, home: string): Promise<FolderBrowseResult> {
  const requested = input.path?.trim() || home;
  const expanded = requested === "~" ? home : requested.startsWith("~/") ? join(home, requested.slice(2)) : requested;
  if (!isAbsolute(expanded)) throw new Error("Enter a full folder path, such as ~/projects.");
  let path: string;
  try {
    path = await realpath(resolve(expanded));
  } catch {
    throw new Error("That folder doesn't exist.");
  }
  if (!(await stat(path)).isDirectory()) throw new Error("That's a file, not a folder.");
  let entries;
  try {
    entries = await readdir(path, { withFileTypes: true });
  } catch {
    throw new Error("Promi isn't allowed to look inside that folder.");
  }
  // Only symlinks need a further look, and one that points somewhere slow must not hold the rest.
  const folders = (await Promise.all(entries.map(async (entry) => {
    if (entry.name.startsWith(".")) return undefined;
    const child = join(path, entry.name);
    if (entry.isDirectory()) return { name: entry.name, path: child };
    if (!entry.isSymbolicLink()) return undefined;
    const target = await Promise.race([
      stat(child).then((info) => info.isDirectory(), () => false),
      new Promise<boolean>((done) => setTimeout(() => done(false), 1_000)),
    ]);
    return target ? { name: entry.name, path: child } : undefined;
  }))).filter((folder) => folder !== undefined);
  folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
  const parent = dirname(path);
  return {
    path,
    ...(parent !== path ? { parent } : {}),
    home,
    folders: folders.slice(0, MAX_FOLDER_BROWSE_ENTRIES),
    truncated: folders.length > MAX_FOLDER_BROWSE_ENTRIES,
  };
}

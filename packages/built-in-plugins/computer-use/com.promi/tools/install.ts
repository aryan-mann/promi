import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { releases, version } from "./releases.ts";

const exec = promisify(execFile);
export const mac = process.platform === "darwin";
const windows = process.platform === "win32";
export const macLocation = "~/Applications/CuaDriver.app";
export class DriverError extends Error {}
export const environment = () => {
  const env: NodeJS.ProcessEnv = { DO_NOT_TRACK: "1", CUA_DRIVER_RS_TELEMETRY_ENABLED: "false", CUA_DRIVER_RS_UPDATE_CHECK: "false" };
  for (const key of ["HOME", "LANG", "TMPDIR", "TEMP", "TMP", "USER", "USERPROFILE", "SystemRoot", "APPDATA", "LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)", "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "XDG_SESSION_TYPE", "XDG_CURRENT_DESKTOP", "DBUS_SESSION_BUS_ADDRESS", "XAUTHORITY", "AT_SPI_BUS_ADDRESS"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  env.PATH = windows ? join(systemDir(), "System32") : "/usr/bin:/bin:/usr/sbin:/sbin";
  return env;
};
function systemDir() {
  const dir = process.env.SystemRoot;
  if (!dir || !/^[A-Za-z]:\\Windows$/i.test(dir)) throw new DriverError("Windows system directory unavailable.");
  return dir;
}
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export function build(cache: string) {
  const key = `${windows ? "windows" : process.platform}-${process.arch === "x64" ? "x86_64" : process.arch}`;
  const release = Object.entries(releases).find(([platform]) => platform === key)?.[1];
  if (!release) throw new DriverError("Computer use supports macOS, Windows and Linux on x64 or ARM64.");
  const dir = join(cache, `${version}-${key}`);
  const app = mac ? join(userInfo().homedir, "Applications", "CuaDriver.app") : dir;
  const binary = mac ? join(app, "Contents/MacOS/cua-driver") : join(dir, release.entry);
  return { release, cache, dir, binary, app };
}
export type Build = ReturnType<typeof build>;

async function checkBinary(item: Build, root: string, file: string, signal: AbortSignal) {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size > 160_000_000 || relative(await realpath(root), await realpath(file)) !== relative(root, file)
    || hash(await readFile(file, { signal })) !== item.release.binary) throw new DriverError("Cua Driver failed verification. No driver was started.");
  if (mac) await exec("/usr/bin/codesign", ["--verify", "--strict", "--deep", '-R=identifier "com.trycua.driver" and anchor apple generic', resolve(file, "../../..")], { signal, timeout: 15000, env: environment() });
  if (windows) await exec(join(systemDir(), "System32/WindowsPowerShell/v1.0/powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command",
    "if ((Get-AuthenticodeSignature -LiteralPath $env:VERIFY_FILE).Status -ne 'Valid') {exit 1}"], { env: { ...environment(), VERIFY_FILE: file }, windowsHide: true, signal, timeout: 30000 });
}
async function exists(path: string) {
  try { await lstat(path); return true; }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return false; throw e; }
}

export async function cached(item: Build, signal: AbortSignal) {
  if (!await exists(item.dir)) return false;
  try {
    if (!(await lstat(item.cache)).isDirectory() || !(await lstat(item.dir)).isDirectory()) throw new DriverError("Unsafe driver cache location.");
    await checkBinary(item, item.cache, join(item.dir, item.release.entry), signal);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof DriverError) throw error;
    throw new DriverError("The cached Cua release could not be verified. No driver was started. Check its signature and cache location.");
  }
  return true;
}

async function requireOwnedDirectory(path: string) {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0) {
    throw new DriverError(`Cannot safely use ${macLocation}. Use a local, user-owned Applications folder without links or shared write access.`);
  }
}

export async function installed(item: Build, signal: AbortSignal) {
  if (!mac) return cached(item, signal);
  const apps = dirname(item.app);
  if (!await exists(apps)) return false;
  await requireOwnedDirectory(apps);
  if (!await exists(item.app)) return false;
  try {
    await requireOwnedDirectory(item.app);
    await checkBinary(item, apps, item.binary, signal);
  } catch {
    signal.throwIfAborted();
    throw new DriverError(`${macLocation} already exists but is not the verified Cua Driver ${version} for this Mac. Nothing was replaced or launched. Resolve the conflict in Finder before setup.`);
  }
  return true;
}

// Copy rather than moving a prior profile's bundle. Stage beside the destination so
// publication is atomic even if the profile cache is on a different volume.
async function publishMac(item: Build, unpacked: string, signal: AbortSignal, current: () => void) {
  const apps = dirname(item.app);
  await mkdir(apps, { mode: 0o700, recursive: true });
  await requireOwnedDirectory(apps);
  const stage = await mkdtemp(join(apps, ".promi-install-"));
  try {
    const copy = join(stage, "CuaDriver.app");
    await cp(resolve(unpacked, item.release.entry, "../../.."), copy, {
      recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true,
    });
    await requireOwnedDirectory(copy);
    await checkBinary(item, stage, join(copy, relative(item.app, item.binary)), signal);
    current(); signal.throwIfAborted();
    // Exclusive reservation: never merge into or replace another installation.
    await mkdir(item.app, { mode: 0o700 });
    try { await rename(copy, item.app); }
    catch (error) { await rmdir(item.app).catch(() => {}); throw error; }
  } finally { await rm(stage, { recursive: true, force: true }); }
}

/** The approved source is fixed. A missing cached copy never implies download consent. */
export async function install(item: Build, source: "cache" | "download", signal: AbortSignal, current: () => void) {
  if (source === "cache") {
    if (!mac) throw new DriverError("Copying a cached Mac app is not supported here.");
    if (!await cached(item, signal)) throw new DriverError("The cached Cua Driver is no longer available. Run setup again.");
    current(); signal.throwIfAborted();
    try { await publishMac(item, item.dir, signal, current); }
    catch (error) {
      signal.throwIfAborted();
      if (error instanceof DriverError) throw error;
      throw new DriverError(`Could not install the verified copy at ${macLocation}. Check the Applications folder and run status. The cached copy was kept.`);
    }
    return;
  }
  const { cache, release } = item;
  current(); signal.throwIfAborted();
  await mkdir(cache, { recursive: true, mode: 0o700 });
  if (!(await lstat(cache)).isDirectory() || relative(await realpath(resolve(cache, "..")), await realpath(cache)) !== relative(resolve(cache, ".."), cache)) throw new DriverError("Unsafe driver cache location.");
  const stage = await mkdtemp(join(cache, ".prepare-"));
  try {
    const url = `https://github.com/trycua/cua/releases/download/cua-driver-rs-v${version}/${release.file}`;
    const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]), credentials: "omit" });
    if (!response.ok || !response.body || !/^https:\/\/(?:github\.com|release-assets\.githubusercontent\.com|objects\.githubusercontent\.com)\//.test(response.url)) throw new DriverError("The Cua release download failed. Check network access to GitHub Releases.");
    const data = Buffer.alloc(release.bytes);
    let offset = 0;
    for await (const chunk of response.body) {
      if (chunk.length > data.length - offset) throw new DriverError("Unexpected driver archive size.");
      data.set(chunk, offset); offset += chunk.length;
    }
    if (offset !== data.length || hash(data) !== release.archive) throw new DriverError("Downloaded Cua release did not match the pinned SHA-256. Nothing installed.");
    current(); signal.throwIfAborted();
    const archive = join(stage, release.file);
    const unpacked = join(stage, "local");
    await mkdir(unpacked, { mode: 0o700 });
    await writeFile(archive, data, { flag: "wx", mode: 0o600, signal });
    await exec(windows ? join(systemDir(), "System32/tar.exe") : "/usr/bin/tar", ["-xf", archive, "-C", unpacked], { signal, windowsHide: true, timeout: 45000, env: environment() });
    await checkBinary(item, unpacked, join(unpacked, release.entry), signal);
    current(); signal.throwIfAborted();
    if (mac) await publishMac(item, unpacked, signal, current);
    else await rename(unpacked, item.dir);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof DriverError) throw error;
    throw new DriverError("Cua setup stopped before installation. Check GitHub access, archive extraction and signature verification. No driver was launched.");
  } finally { await rm(stage, { recursive: true, force: true }); }
}

import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const PROMI_RUNTIME_MANIFEST_ENV = "PROMI_RUNTIME_MANIFEST";
export const PROMI_RUNTIME_REGISTRY_DIR_ENV = "PROMI_RUNTIME_REGISTRY_DIR";
const SCHEMA_VERSION = 1;
const IDENTITY_VERSION = "promi-runtime-v1";

export function runtimeInstanceId({ repositoryRoot, mode, surface }) {
  const identity = runtimeIdentity({ repositoryRoot, mode, surface });
  return createHash("sha256")
    .update([
      IDENTITY_VERSION,
      identity.repositoryRoot,
      identity.mode,
      identity.surface,
    ].join("\0"))
    .digest("hex");
}

export function runtimeRegistryDirectory(env = process.env) {
  const registryOverride = env[PROMI_RUNTIME_REGISTRY_DIR_ENV]?.trim();
  if (registryOverride) return resolve(registryOverride);
  const profileOverride = env.PROMI_PROFILE_HOME?.trim();
  const profileRoot = profileOverride
    ? resolve(profileOverride)
    : join(homedir(), env.PROMI_PROFILE_DIRNAME?.trim() || ".promi");
  return join(profileRoot, "runtime", "instances");
}

export function registerRuntimeInstance(options) {
  const env = options.env ?? process.env;
  const now = options.now ?? (() => new Date());
  const isProcessAlive = options.isProcessAlive ?? processAlive;
  const pid = options.pid ?? process.pid;
  const ownerToken = options.ownerToken ?? randomUUID();
  const identity = runtimeIdentity(options);
  const instanceId = runtimeInstanceId(identity);
  const registryDirectory = options.registryDirectory ?? runtimeRegistryDirectory(env);
  const manifestPath = join(registryDirectory, `${instanceId}.json`);
  mkdirSync(registryDirectory, { recursive: true, mode: 0o700 });

  const previous = readManifest(manifestPath);
  if (
    previous &&
    (previous.state === "starting" || previous.state === "running") &&
    isProcessAlive(previous.process.pid)
  ) {
    const location = typeof previous.origin === "string" ? ` at ${previous.origin}` : "";
    throw new Error(
      `${identity.mode} ${identity.surface} is already running${location} (PID ${String(previous.process.pid)})`,
    );
  }

  const startedAt = now().toISOString();
  const manager = processManager(env);
  let manifest = {
    schemaVersion: SCHEMA_VERSION,
    instanceId,
    identity,
    state: "starting",
    exposure: options.exposure,
    launchCommand: options.launchCommand,
    process: { pid, startedAt, ownerToken },
    ...(manager ? { processManager: manager } : {}),
    updatedAt: startedAt,
  };
  writeManifest(manifestPath, manifest);
  env[PROMI_RUNTIME_MANIFEST_ENV] = manifestPath;

  const update = (changes) => {
    const current = readManifest(manifestPath);
    if (!current || current.process.ownerToken !== ownerToken) {
      throw new Error(`Promi runtime manifest ownership changed: ${manifestPath}`);
    }
    manifest = { ...current, ...changes, updatedAt: now().toISOString() };
    writeManifest(manifestPath, manifest);
    return manifest;
  };

  return {
    instanceId,
    manifestPath,
    registryDirectory,
    manifest: () => manifest,
    markRunning({ origin, port } = {}) {
      return update({
        state: "running",
        ...(origin === undefined ? {} : { origin }),
        ...(port === undefined ? {} : { port }),
      });
    },
    markApplication({ supervisorPid, applicationPid, generation, phase }) {
      if (supervisorPid !== pid || !Number.isSafeInteger(supervisorPid) || supervisorPid < 1 ||
          (applicationPid !== null && (!Number.isSafeInteger(applicationPid) || applicationPid < 1)) ||
          (generation !== null && (typeof generation !== "string" || !generation || generation.length > 256)) ||
          typeof phase !== "string" || !phase || phase.length > 64) {
        throw new Error("Invalid application lifecycle registry state");
      }
      return update({ lifecycle: { supervisorPid, applicationPid, generation, phase } });
    },
    markStopped({ exitCode } = {}) {
      const current = readManifest(manifestPath);
      if (!current || current.process.ownerToken !== ownerToken) return current;
      return update({
        state: "stopped",
        stoppedAt: now().toISOString(),
        ...(current.lifecycle ? { lifecycle: { ...current.lifecycle, applicationPid: null, phase: "stopped" } } : {}),
        ...(exitCode === undefined ? {} : { exitCode }),
      });
    },
  };
}

function runtimeIdentity({ repositoryRoot, mode, surface }) {
  if (mode !== "development" && mode !== "production") {
    throw new Error(`Invalid Promi runtime mode: ${String(mode)}`);
  }
  if (surface !== "web" && surface !== "electron") {
    throw new Error(`Invalid Promi runtime surface: ${String(surface)}`);
  }
  return {
    repositoryRoot: realpathSync(repositoryRoot),
    mode,
    surface,
  };
}

function processManager(env) {
  if (env.HERDR_ENV !== "1") return undefined;
  const workspaceId = env.HERDR_WORKSPACE_ID?.trim();
  const tabId = env.HERDR_TAB_ID?.trim();
  const paneId = env.HERDR_PANE_ID?.trim();
  if (!workspaceId && !tabId && !paneId) return undefined;
  return {
    kind: "herdr",
    ...(workspaceId ? { workspaceId } : {}),
    ...(tabId ? { tabId } : {}),
    ...(paneId ? { paneId } : {}),
  };
}

function readManifest(path) {
  let value;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw new Error(`Could not read Promi runtime manifest ${path}`, { cause: error });
  }
  if (!validManifest(value)) {
    throw new Error(`Promi runtime manifest is invalid: ${path}`);
  }
  return value;
}

function validManifest(value) {
  return Boolean(
    value &&
    typeof value === "object" &&
    value.schemaVersion === SCHEMA_VERSION &&
    typeof value.instanceId === "string" &&
    value.identity &&
    typeof value.identity === "object" &&
    typeof value.identity.repositoryRoot === "string" &&
    (value.identity.mode === "development" || value.identity.mode === "production") &&
    (value.identity.surface === "web" || value.identity.surface === "electron") &&
    (value.state === "starting" || value.state === "running" || value.state === "stopped") &&
    value.process &&
    typeof value.process === "object" &&
    Number.isInteger(value.process.pid) &&
    typeof value.process.startedAt === "string" &&
    typeof value.process.ownerToken === "string",
  );
}

function writeManifest(path, manifest) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(manifest, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  renameSync(temporary, path);
}

function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error instanceof Error && "code" in error && error.code === "EPERM");
  }
}

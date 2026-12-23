import { TEMPORARY_TOOL_NAME_PATTERN, type TemporaryToolCallOptions } from "../host.js";
import { MAX_GRANT_CONFIG_BYTES } from "./constants.js";
import { fingerprintCommand, type ServerDefinition } from "./definition.js";

/** Host-only synchronous checks. Hash is re-read from the pinned command bytes,
 * not merely compared with a summary captured before an asynchronous wait. */
export function assertTemporaryCall(options: TemporaryToolCallOptions, definition?: ServerDefinition): void {
  options.signal?.throwIfAborted();
  options.assertCurrent?.();
  options.signal?.throwIfAborted();
  if (options.expectedHash !== undefined && definition &&
      (definition.hash !== options.expectedHash || fingerprintCommand(definition.command, definition.cwd).hash !== options.expectedHash)) {
    throw new Error("Temporary tool version changed before dispatch/launch");
  }
}

export function assertName(name: string): void {
  if (!TEMPORARY_TOOL_NAME_PATTERN.test(name)) {
    throw new Error("Temporary tool names must match ^[a-z][a-z0-9_-]{0,63}$");
  }
}

export function validateGrantConfig(config: unknown): Readonly<Record<string, unknown>> {
  if (!isJsonObject(config)) throw new Error("Temporary tool config must be a JSON object");
  assertJsonValue(config, "config", 0);
  const serialized = JSON.stringify(config);
  const bytes = Buffer.byteLength(serialized, "utf8");
  if (bytes > MAX_GRANT_CONFIG_BYTES) {
    throw new Error(
      `Temporary tool config is ${bytes} bytes; maximum is ${MAX_GRANT_CONFIG_BYTES}`,
    );
  }
  const cloned = JSON.parse(serialized) as Record<string, unknown>;
  return freezeJson(cloned) as Readonly<Record<string, unknown>>;
}

function freezeJson(value: unknown): unknown {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freezeJson(child);
    Object.freeze(value);
  }
  return value;
}

function assertJsonValue(value: unknown, path: string, depth: number): void {
  if (depth > 20) throw new Error(`Temporary tool ${path} exceeds the maximum depth of 20`);
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`Temporary tool ${path} must be a finite number`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertJsonValue(item, `${path}[${index}]`, depth + 1));
    return;
  }
  if (isJsonObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      assertJsonValue(item, `${path}.${key}`, depth + 1);
    }
    return;
  }
  throw new Error(`Temporary tool ${path} is not JSON-serializable`);
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

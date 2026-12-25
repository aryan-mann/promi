import { existsSync, lstatSync, opendirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AppPaths } from "@promi/config";
import { runtimeNameSchema } from "@promi/protocol";
import { z } from "zod";
import { readResource } from "../chats/resource-files.js";

const manifest = z.strictObject({
  description: z.string().trim().min(1).max(300),
  args: z.record(z.string(), z.unknown()),
  tools: z.array(z.enum(["this_thread", "schedule"])).max(2).default([]),
  example: z.record(z.string(), z.unknown()).optional(),
});
const count = z.number().int().min(0).max(256_000);
const common = { description: z.string().max(300).optional() };
const definition = z.discriminatedUnion("type", [
  z.strictObject({ ...common, type: z.literal("object"), properties: z.record(runtimeNameSchema, z.unknown()),
    required: z.array(runtimeNameSchema).optional(), additionalProperties: z.literal(false).optional() }),
  z.strictObject({ ...common, type: z.literal("array"), items: z.unknown(), minItems: count.optional(), maxItems: count.optional() }),
  z.strictObject({ ...common, type: z.literal("string"), minLength: count.optional(), maxLength: count.optional(), enum: z.array(z.string()).nonempty().optional() }),
  z.strictObject({ ...common, type: z.enum(["integer", "number"]), minimum: z.number().optional(), maximum: z.number().optional() }),
  z.strictObject({ ...common, type: z.literal("boolean") }),
]);

// Intentionally small JSON Schema subset. No generated JS, regex, recursion, references or coercion.
function validator(value: unknown, depth = 0): z.ZodType {
  if (depth > 8) throw new Error("Preset argument schema too deep");
  const spec = definition.parse(value);
  switch (spec.type) {
    case "object": {
      const required = new Set(spec.required);
      for (const key of required) if (!Object.hasOwn(spec.properties, key)) throw new Error(`Missing property definition: ${key}`);
      return z.strictObject(Object.fromEntries(Object.entries(spec.properties).map(([key, field]) => {
        const schema = validator(field, depth + 1);
        return [key, required.has(key) ? schema : schema.optional()];
      })));
    }
    case "array": return z.array(validator(spec.items, depth + 1)).min(spec.minItems ?? 0).max(spec.maxItems ?? 256_000);
    case "string": return z.string().min(spec.minLength ?? 0).max(spec.maxLength ?? 256_000)
      .refine(text => !spec.enum || spec.enum.includes(text), "Not an allowed value");
    case "integer": case "number": return (spec.type === "integer" ? z.number().int() : z.number())
      .min(spec.minimum ?? -Number.MAX_VALUE).max(spec.maximum ?? Number.MAX_VALUE);
    case "boolean": return z.boolean();
  }
}

function profileFolder(paths: AppPaths, kind: "presets" | "components") {
  const path = join(paths.appsDir, kind);
  if (!existsSync(path)) return;
  const expected = join(realpathSync(paths.root), "apps", kind);
  if (realpathSync(path) !== expected || !lstatSync(expected).isDirectory()) throw new Error(`Invalid apps/${kind} directory`);
  return expected;
}
function builtinFolder() {
  const paths = ["./app-presets/", "../../../app-presets/"].map(part => fileURLToPath(new URL(part, import.meta.url)));
  const path = paths.find(p => existsSync(p));
  if (!path) throw new Error("Missing bundled app presets");
  return realpathSync(path);
}
function resource(folder: string, file: string) {
  const path = join(folder, file);
  if (realpathSync(path) !== path || !lstatSync(path).isFile()) throw new Error(`Expected a regular app file: ${file}`);
  const result = readResource(path, folder);
  if (result.filePath !== path || result.boundary !== folder) throw new Error("App resource changed");
  return result.raw;
}
function names(folder: string | undefined, extension: string) {
  if (!folder) return [];
  const result: string[] = [];
  const dir = opendirSync(folder);
  try {
    for (let i = 0; i < 512; i++) {
      const item = dir.readSync();
      if (!item) return result.sort();
      if (item.isFile() && item.name.endsWith(extension)) {
        const name = item.name.slice(0, -extension.length);
        if (runtimeNameSchema.safeParse(name).success) result.push(name);
      }
    }
    throw new Error("Too many app files; keep fewer than 512 entries per directory");
  } finally { dir.closeSync(); }
}
export function component(paths: AppPaths, name: string) {
  const folder = profileFolder(paths, "components");
  if (!folder) throw new Error(`Missing app component: ${name}`);
  return resource(folder, `${runtimeNameSchema.parse(name)}.tsx`);
}
export function preset(paths: AppPaths, name: string) {
  runtimeNameSchema.parse(name);
  const local = profileFolder(paths, "presets");
  const folder = local && existsSync(join(local, `${name}.json`)) ? local : builtinFolder();
  if (!existsSync(join(folder, `${name}.json`))) throw new Error(`Unknown app preset: ${name}. Use type:list.`);
  const raw = resource(folder, `${name}.json`);
  if (raw.length > 16_384) throw new Error("Preset metadata too large");
  const metadata = manifest.parse(JSON.parse(raw));
  if (metadata.args.type !== "object") throw new Error("Preset args must be an object schema");
  const schema = validator(metadata.args);
  if (metadata.example) schema.parse(metadata.example);
  return { metadata: { name, ...metadata }, schema, source: () => resource(folder, `${name}.tsx`) };
}
export function catalog(paths: AppPaths) {
  const all = new Set([...names(builtinFolder(), ".json"), ...names(profileFolder(paths, "presets"), ".json")]);
  const presets = [...all].sort().slice(0, 128).map(name => {
    try { return { name, description: preset(paths, name).metadata.description }; }
    catch { return { name, error: "Invalid metadata; use describe for details" }; }
  });
  return { directory: paths.appsDir, presets, truncated: all.size > presets.length,
    components: names(profileFolder(paths, "components"), ".tsx") };
}

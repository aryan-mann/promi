import { isAbsolute, normalize, sep } from "node:path";

import { pluginConfigurationSchema } from "@promi/protocol";
import { z } from "zod";

/*
 * The normalized form of one plugin, as Promi manages it: identity and presentation, how it is
 * activated, an optional Pi package, prompt placement for its tools and its Settings form. Every
 * plugin, built in or discovered from an Agent Plugin's `extensions["com.promi"]`, becomes one of
 * these; nothing reads definitions from separate catalog files.
 */

const resourceFilterSchema = z.array(z.string().min(1).max(1_000)).max(1_000);
const toolNameSchema = z.string().min(1).max(1_000);
export const pluginToolsSchema = z
  .object({
    replaces: z.record(toolNameSchema, toolNameSchema).optional(),
    direct: z
      .array(toolNameSchema)
      .max(100)
      .refine((names) => new Set(names).size === names.length, {
        message: "Direct tool names must be unique",
      })
      .optional(),
    pinned: z
      .array(toolNameSchema)
      .max(100)
      .refine((names) => new Set(names).size === names.length, {
        message: "Pinned tool names must be unique",
      })
      .optional(),
  })
  .strict()
  .superRefine((tools, context) => {
    const direct = new Set(tools.direct ?? []);
    for (const [index, name] of (tools.pinned ?? []).entries()) {
      if (!direct.has(name)) continue;
      context.addIssue({
        code: "custom",
        path: ["pinned", index],
        message: `Tool ${name} cannot be both direct and pinned`,
      });
    }
  });
const packageSourceObjectSchema = z
  .object({
    source: z.string().min(1).max(2_000),
    autoload: z.boolean().optional(),
    extensions: resourceFilterSchema.optional(),
    skills: resourceFilterSchema.optional(),
    prompts: resourceFilterSchema.optional(),
    themes: resourceFilterSchema.optional(),
  })
  .strict();

export const pluginPackageSourceSchema = z.union([
  z.string().min(1).max(2_000),
  packageSourceObjectSchema,
]);
export type PluginPackageSource = z.infer<typeof pluginPackageSourceSchema>;

const configurationPathSegmentSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/)
  .refine((segment) => !["__proto__", "constructor", "prototype"].includes(segment), {
    message: "Configuration paths cannot use prototype property names",
  });

const configurationPropertyPathsSchema = z
  .record(
    z.string().min(1).max(120),
    z.array(configurationPathSegmentSchema).min(1).max(10),
  )
  .optional();

const pluginConfigurationTargetSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("pi-settings"),
      key: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/),
      propertyPaths: configurationPropertyPathsSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("custom-json"),
      path: z.string().min(1).max(1_000).refine(isSafeAgentJsonPath, {
        message: "Custom JSON targets must be relative .json paths inside the Pi agent directory",
      }),
      propertyPaths: configurationPropertyPathsSchema,
    })
    .strict(),
]);

/** A plugin's Settings form: the schema Promi draws and validates, and optionally where it writes. */
export const pluginConfigurationDefinitionSchema = z
  .object({
    schema: pluginConfigurationSchema,
    /** Where Promi also writes the values for code to read; without it they live only in Promi's settings. */
    target: pluginConfigurationTargetSchema.optional(),
  })
  .strict()
  .superRefine((configuration, context) => {
    const paths = configuration.target?.propertyPaths;
    if (!paths) return;
    const schemaKeys = new Set(Object.keys(configuration.schema.properties));
    for (const key of Object.keys(paths)) {
      if (!schemaKeys.has(key)) {
        context.addIssue({
          code: "custom",
          path: ["target", "propertyPaths", key],
          message: `Configuration path refers to unknown setting ${key}`,
        });
      }
    }
    const destinations = [...schemaKeys].map((key) => ({
      key,
      path: paths[key] ?? [key],
    }));
    for (let index = 0; index < destinations.length; index += 1) {
      const left = destinations[index];
      if (!left) continue;
      for (const right of destinations.slice(index + 1)) {
        const common = Math.min(left.path.length, right.path.length);
        if (left.path.slice(0, common).every((segment, part) => segment === right.path[part])) {
          context.addIssue({
            code: "custom",
            path: ["target", "propertyPaths"],
            message: `Configuration paths for ${left.key} and ${right.key} overlap`,
          });
        }
      }
    }
  });

export const pluginDefinitionSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/),
    name: z.string().min(1).max(120),
    description: z.string().min(1).max(500),
    category: z.string().min(1).max(80),
    /** Where it comes from, shown as a Settings filter: Core, Optional, a collection, or Built by you. */
    source: z.string().min(1).max(120),
    activation: z.enum(["core", "automatic", "disabled"]),
    visibility: z.enum(["hidden", "settings"]),
    package: pluginPackageSourceSchema.optional(),
    tools: pluginToolsSchema.optional(),
    configuration: pluginConfigurationDefinitionSchema
      .optional(),
  })
  .strict();
export type PluginDefinition = z.infer<typeof pluginDefinitionSchema>;

export function packageSourceString(source: PluginPackageSource): string {
  return typeof source === "string" ? source : source.source;
}

/** Identity of where a plugin writes its settings, so two plugins never share one target. */
export function configurationTargetId(plugin: PluginDefinition): string | undefined {
  const target = plugin.configuration?.target;
  if (!target) return undefined;
  return target.type === "pi-settings"
    ? `pi-settings:${target.key}`
    : `custom-json:${normalize(target.path).toLowerCase()}`;
}

function isSafeAgentJsonPath(path: string): boolean {
  if (
    isAbsolute(path)
    || /^[A-Za-z]:[\\/]/u.test(path)
    || /^[\\/]/u.test(path)
    || path.includes("\\")
    || !path.endsWith(".json")
    || path.includes("\0")
    || path.split(/[\\/]+/u).includes("..")
  ) {
    return false;
  }
  const normalized = normalize(path);
  return normalized !== "." && normalized !== ".." && !normalized.startsWith(`..${sep}`);
}

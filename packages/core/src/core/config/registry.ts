import type { ProductConfigUpdate } from "@promi/protocol";
import { z } from "zod";

export const configKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/);

export const configOperationNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[a-z][a-z0-9_-]*$/);

export type ConfigEffect =
  | "abort-bash"
  | "refresh-credentials"
  | "refresh-models"
  | "reload-extensions";

export interface ConfigRuntimeContext {
  environmentAvailable(name: string): boolean;
  /** Whether a chat model is known and enabled in Settings → Models; absent before models load. */
  modelEnabled?(provider: string, id: string): boolean;
  /** Abort signal of the invoking tool call, for asynchronous reads. */
  signal?: AbortSignal;
}

export interface ConfigOperationContext {
  value: unknown;
  revision: number;
  runtime: ConfigRuntimeContext;
}

export interface PreparedConfigValue {
  value: unknown;
  confirmation?: {
    title: string;
    message: string;
    severity: "normal" | "security";
  };
  effects?: readonly ConfigEffect[];
}

export interface ConfigReadOperation {
  description: string;
  inputSchema: z.ZodType;
  outputSchema: z.ZodType;
  /** Reads may be asynchronous, except `get`, which describe runs synchronously. */
  run(context: ConfigOperationContext, input: unknown): unknown;
}

interface ConfigMutationOperation<Plan> {
  description: string;
  inputSchema: z.ZodType;
  /** Manifest-backed settings describe the exact properties validated by the plugin owner. */
  inputDescription?: unknown;
  prepare(context: ConfigOperationContext, input: unknown): Plan;
}

interface ConfigResource<Plan> {
  key: string;
  enabled?: boolean;
  title: string;
  description: string;
  keywords: readonly string[];
  schemaVersion: number;
  reads: Readonly<Record<string, ConfigReadOperation>>;
  mutations: Readonly<Record<string, ConfigMutationOperation<Plan>>>;
}

/** App fields select the same named mutations as the catalogue. Only owner-managed
 * documents without generic mutations (plugin/model preferences) merge directly. */
type AppUpdate = { operation: string; input: unknown } | { value: unknown };

export interface ConfigDefinition extends ConfigResource<PreparedConfigValue> {
  toolAccess: "internal" | "read" | "update";
  appUpdate?(patch: ProductConfigUpdate, current: () => unknown): AppUpdate | undefined;
  storedSchema: z.ZodType;
  defaultValue: unknown;
  /** Check dependencies before approval and again before publishing the exact prepared value. */
  validateChange?(context: ConfigOperationContext, next: unknown): void;
  migrate?(value: unknown, schemaVersion: number): unknown;
}

export interface ConfigEntry {
  schemaVersion: number;
  revision: number;
  value: unknown;
}

export interface ConfigCatalogEntry {
  enabled?: boolean;
  key: string;
  title: string;
  description: string;
  reads: string[];
  mutations: string[];
}

export interface ConfigDescription extends ConfigCatalogEntry {
  schemaVersion: number;
  revision: number;
  value: unknown;
  operations: {
    reads: Record<string, { description: string; inputSchema: unknown; outputSchema: unknown }>;
    mutations: Record<string, { description: string; inputSchema: unknown }>;
  };
}

export interface PreparedConfigMutation {
  key: string;
  operation: string;
  expectedRevision: number;
  schemaVersion: number;
  value: unknown;
  confirmation?: PreparedConfigValue["confirmation"];
  effects: readonly ConfigEffect[];
}

export function defineConfig(definition: ConfigDefinition): ConfigDefinition {
  return definition;
}

/** Document definitions, including their public projections and app patch bindings. */
export class ConfigDocuments {
  private readonly definitions = new Map<string, ConfigDefinition>();

  constructor(definitions: readonly ConfigDefinition[]) {
    for (const raw of definitions) {
      const key = configKeySchema.parse(raw.key);
      if (this.definitions.has(key)) throw new Error(`Duplicate config definition: ${key}`);
      validateDefinition(raw);
      const definition = { ...raw, key };
      definition.storedSchema.parse(definition.defaultValue);
      this.definitions.set(key, definition);
    }
  }

  keys(): string[] {
    return [...this.definitions.keys()].sort();
  }

  definition(key: string): ConfigDefinition {
    const parsed = configKeySchema.parse(key);
    const definition = this.definitions.get(parsed);
    if (!definition) throw new Error(`Unknown config: ${parsed}`);
    return definition;
  }

  defaultEntry(key: string): ConfigEntry {
    const definition = this.definition(key);
    return {
      schemaVersion: definition.schemaVersion,
      revision: 0,
      value: definition.storedSchema.parse(structuredClone(definition.defaultValue)),
    };
  }

  parseEntry(key: string, entry: ConfigEntry): ConfigEntry {
    const definition = this.definition(key);
    let value = entry.value;
    if (entry.schemaVersion !== definition.schemaVersion) {
      if (!definition.migrate) return this.defaultEntry(key);
      value = definition.migrate(value, entry.schemaVersion);
    }
    return {
      schemaVersion: definition.schemaVersion,
      revision: Math.max(0, Math.trunc(entry.revision)),
      value: definition.storedSchema.parse(value),
    };
  }

  visible(): ConfigDefinition[] {
    return [...this.definitions.values()].filter(definition => definition.toolAccess !== "internal");
  }

  /** No storage or publication while validating a multi-field app patch. */
  prepareAppUpdate(patch: ProductConfigUpdate, entry: (key: string) => ConfigEntry, runtime: ConfigRuntimeContext) {
    const changes = new Map<string, PreparedConfigValue>();
    for (const definition of this.definitions.values()) {
      const update = definition.appUpdate?.(patch, () => entry(definition.key).value);
      if (!update) continue;
      const { key } = definition;
      if ("operation" in update) {
        changes.set(key, prepareDocumentMutation(definition, { ...entry(key), runtime }, update.operation, update.input));
      } else {
        if (Object.keys(definition.mutations).length) throw new Error(`App updates must use a registered mutation for ${key}`);
        changes.set(key, { value: definition.storedSchema.parse(update.value) });
      }
    }
    if (!changes.size) throw new Error("No registered configuration changes");
    return changes;
  }
}

export interface ConfigSnapshot {
  revision: number;
  value: unknown;
}

export interface DelegatedConfig<Plan> extends ConfigResource<Plan> {
  snapshot(): ConfigSnapshot | Promise<ConfigSnapshot>;
}

function validateDefinition(definition: ConfigResource<unknown>) {
  if (!Number.isInteger(definition.schemaVersion) || definition.schemaVersion < 1) {
    throw new Error(`Invalid schema version for config ${definition.key}`);
  }
  for (const name of [...Object.keys(definition.reads), ...Object.keys(definition.mutations)]) {
    configOperationNameSchema.parse(name);
  }
  if (!Object.hasOwn(definition.reads, "get")) throw new Error(`Config ${definition.key} must define a redacted get operation`);
}

/** One call-scoped, exact-key namespace. Internal storage entries are never fallback targets. */
export class ConfigCatalogue<Plan> {
  private readonly resources = new Map<string, ConfigDefinition | DelegatedConfig<Plan>>();

  private readonly entry: (key: string) => ConfigEntry;
  private readonly runtime: ConfigRuntimeContext;
  private readonly documentPlan: (change: PreparedConfigMutation) => Plan;

  constructor(
    documents: readonly ConfigDefinition[],
    delegated: readonly DelegatedConfig<Plan>[],
    entry: (key: string) => ConfigEntry,
    runtime: ConfigRuntimeContext,
    documentPlan: (change: PreparedConfigMutation) => Plan,
  ) {
    this.entry = entry;
    this.runtime = runtime;
    this.documentPlan = documentPlan;
    for (const resource of [...documents, ...delegated]) {
      if (this.resources.has(resource.key)) throw new Error(`Duplicate config: ${resource.key}`);
      if ("snapshot" in resource) {
        validateDefinition(resource);
        this.resources.set(resource.key, resource);
      } else if (resource.toolAccess === "update") {
        this.resources.set(resource.key, resource);
      } else if (resource.toolAccess === "read") {
        this.resources.set(resource.key, { ...resource, mutations: {} });
      }
    }
  }

  search(query = ""): ConfigCatalogEntry[] {
    return searchConfigs(this.resources.values(), query);
  }

  private resource(key: string) {
    const resource = this.resources.get(key);
    if (!resource) throw new Error(`Unknown config: ${key}`);
    return resource;
  }

  private async context(resource: ConfigDefinition | DelegatedConfig<Plan>): Promise<ConfigOperationContext> {
    const { value, revision } = "snapshot" in resource ? await resource.snapshot() : this.entry(resource.key);
    if (!Number.isSafeInteger(revision) || revision < 0) throw new Error(`Invalid revision for ${resource.key}`);
    return { value, revision, runtime: this.runtime };
  }

  async describe(key: string) {
    const resource = this.resource(key);
    return describeConfig(resource, await this.context(resource));
  }

  async read(key: string, operation: string, input: unknown) {
    const resource = this.resource(key);
    return runRead(resource, await this.context(resource), operation, input);
  }

  async prepare(key: string, operation: string, input: unknown, expectedRevision?: number) {
    const resource = this.resource(key);
    const context = await this.context(resource);
    checkRevision(key, context.revision, expectedRevision);
    if ("snapshot" in resource) return prepare(resource, context, operation, input);
    return this.documentPlan(prepareDocumentMutation(resource, context, operation, input));
  }
}

export function searchConfigs(resources: Iterable<ConfigResource<unknown>>, query: string): ConfigCatalogEntry[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  return [...resources].filter(({ key, title, description, keywords }) => {
    const haystack = [key, title, description, ...keywords].join(" ").toLowerCase();
    return terms.every(term => haystack.includes(term));
  }).sort((a, b) => a.key.localeCompare(b.key)).map(catalogEntry);
}

export function checkRevision(key: string, current: number, expected?: number) {
  if (expected !== undefined && expected !== current) {
    throw new Error(`Config ${key} changed: expected revision ${expected}, current revision ${current}`);
  }
}

export function describeConfig(definition: ConfigResource<unknown>, context: ConfigOperationContext): ConfigDescription {
  const value = runRead(definition, context, "get", {});
  if (isPromiseLike(value)) throw new Error(`Config ${definition.key} get must be synchronous`);
  return {
    ...catalogEntry(definition), schemaVersion: definition.schemaVersion, revision: context.revision, value,
    operations: {
      reads: Object.fromEntries(Object.entries(definition.reads).map(([name, operation]) => [name, {
        description: operation.description,
        inputSchema: toJsonSchema(operation.inputSchema),
        outputSchema: toJsonSchema(operation.outputSchema),
      }])),
      mutations: Object.fromEntries(Object.entries(definition.mutations).map(([name, operation]) => [name, {
        description: operation.description,
        inputSchema: operation.inputDescription ?? toJsonSchema(operation.inputSchema),
      }])),
    },
  };
}

function runRead(definition: ConfigResource<unknown>, context: ConfigOperationContext, name: string, input: unknown) {
  const operation = Object.hasOwn(definition.reads, name) && definition.reads[name];
  if (!operation) throw new Error(`Config ${definition.key} has no read operation ${name}`);
  return parseReadOutput(operation, operation.run(context, operation.inputSchema.parse(input)));
}

function prepare<Plan>(definition: ConfigResource<Plan>, context: ConfigOperationContext, name: string, input: unknown): Plan {
  const operation = Object.hasOwn(definition.mutations, name) && definition.mutations[name];
  if (!operation) throw new Error(`Config ${definition.key} has no mutation ${name}`);
  return operation.prepare(context, operation.inputSchema.parse(input));
}

/** Preparation and commit share the same transition checks, without replaying a mutation. */
export function validateDocumentChange(definition: ConfigDefinition, context: ConfigOperationContext, next: unknown) {
  if (!Number.isSafeInteger(context.revision) || context.revision < 0 || context.revision >= Number.MAX_SAFE_INTEGER) {
    throw new Error(`Config ${definition.key} revision is exhausted or invalid`);
  }
  const value = definition.storedSchema.parse(next);
  definition.validateChange?.(context, value);
  return value;
}

export function prepareDocumentMutation(
  definition: ConfigDefinition, context: ConfigOperationContext, operation: string, input: unknown,
): PreparedConfigMutation {
  const prepared = prepare(definition, context, operation, input);
  return {
    key: definition.key, operation, expectedRevision: context.revision, schemaVersion: definition.schemaVersion,
    value: validateDocumentChange(definition, context, prepared.value),
    ...(prepared.confirmation ? { confirmation: prepared.confirmation } : {}),
    effects: prepared.effects ?? [],
  };
}

function catalogEntry(definition: ConfigResource<unknown>): ConfigCatalogEntry {
  return {
    key: definition.key,
    title: definition.title,
    ...(definition.enabled !== undefined ? { enabled: definition.enabled } : {}),
    description: definition.description,
    reads: Object.keys(definition.reads).sort(),
    mutations: Object.keys(definition.mutations).sort(),
  };
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as { then?: unknown } | null)?.then === "function";
}

/** Validate a read result, awaiting it first when the operation is asynchronous. */
function parseReadOutput(operation: ConfigReadOperation, output: unknown): unknown {
  return isPromiseLike(output)
    ? Promise.resolve(output).then((value) => operation.outputSchema.parse(value))
    : operation.outputSchema.parse(output);
}

function toJsonSchema(schema: z.ZodType): unknown {
  return z.toJSONSchema(schema, { target: "draft-7", unrepresentable: "any" });
}

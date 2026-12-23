import { randomUUID } from "node:crypto";

import { z } from "zod";

import { defineConfig, type ConfigRuntimeContext } from "../registry.js";

const sourceEnvSchema = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
const exposedEnvSchema = sourceEnvSchema.refine(
  (name) => /(auth|cookie|credential|key|password|secret|session|token)/i.test(name),
  "Masked environment aliases must use a credential-like name",
);
const hostSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(253)
  .refine((host) => {
    if (host.includes("*") || host.includes(":") || host.startsWith(".") || host.endsWith(".")) {
      return false;
    }
    const labels = host.split(".");
    return labels.length >= 2 && labels.every(
      (label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
    );
  }, "Enter one exact DNS hostname without a scheme, port, or wildcard");
const pathPrefixSchema = z
  .string()
  .trim()
  .startsWith("/")
  .max(1_000)
  .refine((path) => !/[\r\n]/.test(path), "Path prefixes cannot contain line breaks");
const headerNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/)
  .refine(
    (name) => !["connection", "content-length", "host", "proxy-authorization", "transfer-encoding"].includes(name.toLowerCase()),
    "This header cannot be used for credential injection",
  );

export const credentialInjectionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("bearer") }).strict(),
  z.object({ kind: z.literal("header"), name: headerNameSchema }).strict(),
  z.object({
    kind: z.literal("basic"),
    username: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[^:\r\n]+$/, "Basic-auth usernames cannot contain colons or line breaks"),
  }).strict(),
]);

const legacyCredentialRouteSchema = z.object({
  id: z.uuid(),
  enabled: z.boolean(),
  sourceEnv: sourceEnvSchema,
  host: hostSchema,
  pathPrefix: pathPrefixSchema.optional(),
  injection: credentialInjectionSchema,
}).strict();

export const credentialRouteSchema = z.object({
  id: z.uuid(),
  enabled: z.boolean(),
  sourceEnvs: z.array(sourceEnvSchema).min(1).max(20),
  exposeAs: z.array(exposedEnvSchema).max(20).default([]),
  host: hostSchema,
  pathPrefix: pathPrefixSchema.optional(),
  injection: credentialInjectionSchema,
}).strict();
export type CredentialRoute = z.infer<typeof credentialRouteSchema>;

/** Routes are user-created grants. Never add destinations during defaulting or migration. */
export const DEFAULT_CREDENTIAL_ROUTES: readonly CredentialRoute[] = [];

const storedSchema = z.array(credentialRouteSchema).max(100);
const publicRouteSchema = credentialRouteSchema.extend({
  available: z.boolean(),
  availableSourceEnv: sourceEnvSchema.optional(),
});
const publicListSchema = z.array(publicRouteSchema).max(100);
const routeInputSchema = credentialRouteSchema.omit({ id: true }).extend({
  enabled: z.boolean().default(true),
});
const routeChangesSchema = z.object({
  enabled: z.boolean().optional(),
  sourceEnvs: z.array(sourceEnvSchema).min(1).max(20).optional(),
  exposeAs: z.array(exposedEnvSchema).max(20).optional(),
  host: hostSchema.optional(),
  pathPrefix: pathPrefixSchema.optional(),
  injection: credentialInjectionSchema.optional(),
}).strict().refine(
  (changes) => Object.keys(changes).length > 0,
  "At least one route field is required",
);
const updateInputSchema = z.object({
  id: z.uuid(),
  changes: routeChangesSchema,
}).strict();
const idInputSchema = z.object({ id: z.uuid() }).strict();

const routeEffects = Object.freeze(["abort-bash", "refresh-credentials"] as const);

function publicRoute(route: CredentialRoute, runtime: ConfigRuntimeContext) {
  const availableSourceEnv = route.sourceEnvs.find(name => runtime.environmentAvailable(name));
  return { ...route, available: availableSourceEnv !== undefined, ...(availableSourceEnv ? { availableSourceEnv } : {}) };
}

export const credentialRoutesConfig = defineConfig({
  key: "core.credential_routes",
  toolAccess: "read",
  title: "Credential routes",
  description: "Inject fallback host credentials into exact HTTPS destinations and optionally expose masked environment aliases; guide: promi://configs/credentials.md",
  keywords: ["credential", "environment", "alias", "fallback", "proxy", "authentication", "bearer", "header", "basic"],
  schemaVersion: 2,
  storedSchema,
  defaultValue: DEFAULT_CREDENTIAL_ROUTES,
  migrate: (value, schemaVersion) => {
    if (schemaVersion !== 1) {
      throw new Error(`Unsupported credential-routes schema ${schemaVersion}`);
    }
    return z.array(legacyCredentialRouteSchema).max(100).parse(value).map((route) => ({
      id: route.id,
      enabled: route.enabled,
      sourceEnvs: [route.sourceEnv],
      exposeAs: [],
      host: route.host,
      ...(route.pathPrefix ? { pathPrefix: route.pathPrefix } : {}),
      injection: route.injection,
    }));
  },
  reads: {
    get: {
      description: "List credential routes and availability without returning secret values",
      inputSchema: z.object({}).strict(),
      outputSchema: publicListSchema,
      run: ({ value, runtime }) => storedSchema.parse(value).map(route => publicRoute(route, runtime)),
    },
    find: {
      description: "Read one credential route by ID",
      inputSchema: idInputSchema,
      outputSchema: publicRouteSchema.nullable(),
      run: ({ value, runtime }, input) => {
        const { id } = idInputSchema.parse(input);
        const route = storedSchema.parse(value).find((candidate) => candidate.id === id);
        return route ? publicRoute(route, runtime) : null;
      },
    },
  },
  mutations: {
    create: {
      description: "Create an exact-host HTTPS credential route",
      inputSchema: routeInputSchema,
      prepare: ({ value }, input) => {
        const current = storedSchema.parse(value);
        const route = credentialRouteSchema.parse({
          ...routeInputSchema.parse(input),
          id: randomUUID(),
        });
        assertSafeCredentialRoute(route);
        return {
          value: [...current, route],
          confirmation: routeConfirmation("Add credential route?", route),
          effects: routeEffects,
        };
      },
    },
    update: {
      description: "Update an existing credential route",
      inputSchema: updateInputSchema,
      prepare: ({ value }, input) => {
        const current = storedSchema.parse(value);
        const update = updateInputSchema.parse(input);
        const index = current.findIndex((route) => route.id === update.id);
        if (index < 0) throw new Error(`Unknown credential route: ${update.id}`);
        const route = credentialRouteSchema.parse({ ...current[index], ...update.changes });
        assertSafeCredentialRoute(route);
        const next = [...current];
        next[index] = route;
        return {
          value: next,
          confirmation: routeConfirmation("Change credential route?", route),
          effects: routeEffects,
        };
      },
    },
    remove: {
      description: "Remove a credential route",
      inputSchema: idInputSchema,
      prepare: ({ value }, input) => {
        const current = storedSchema.parse(value);
        const { id } = idInputSchema.parse(input);
        const route = current.find((candidate) => candidate.id === id);
        if (!route) throw new Error(`Unknown credential route: ${id}`);
        return {
          value: current.filter((candidate) => candidate.id !== id),
          confirmation: {
            title: "Remove credential route?",
            message: `Stop injecting ${route.sourceEnvs.join(" or ")} into HTTPS requests to ${route.host}${route.pathPrefix ?? ""}?`,
            severity: "security",
          },
          effects: routeEffects,
        };
      },
    },
  },
});

export function assertSafeCredentialRoute(route: CredentialRoute): void {
  if (route.pathPrefix && route.exposeAs.length > 0) {
    throw new Error("Masked environment aliases cannot be combined with a path-scoped route");
  }
}

function routeConfirmation(
  title: string,
  route: CredentialRoute,
): { title: string; message: string; severity: "security" } {
  const method = route.injection.kind === "bearer"
    ? "an Authorization Bearer header"
    : route.injection.kind === "basic"
      ? `Basic authentication as ${route.injection.username}`
      : `the ${route.injection.name} header`;
  const exposure = route.exposeAs.length > 0
    ? ` Commands will see masked sentinels in ${route.exposeAs.join(", ")}.`
    : "";
  return {
    title,
    message: `Use the first available credential from ${route.sourceEnvs.join(", ")} as ${method} only for HTTPS requests to ${route.host}${route.pathPrefix ?? ""}.${exposure} Real credential values remain hidden from commands.`,
    severity: "security",
  };
}

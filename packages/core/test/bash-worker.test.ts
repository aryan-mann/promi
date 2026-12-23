import {
  SandboxRuntimeConfigSchema,
  type FilterRequestCallback,
  type RequestInfo,
  type SandboxRuntimeConfig,
} from "@anthropic-ai/sandbox-runtime";
import { describe, expect, it } from "vitest";

import { createCredentialRouteFilter, withCredentialRoutes } from "../src/core/bash/worker.js";
import { bashWorkerMessageSchema, type BashWorkerCredentials } from "../src/core/bash/protocol.js";

const route: BashWorkerCredentials["routes"][number] = {
  id: "7f58a2a9-1fd7-47f7-a50b-4f3e05c883c8",
  enabled: true,
  sourceEnvs: ["SYNTHETIC_TOKEN"],
  exposeAs: [],
  host: "api.example.com",
  pathPrefix: "/api/",
  injection: { kind: "bearer" },
  value: "synthetic-only-secret",
};
const request = new Request("https://api.example.com/api/models", {
  headers: { host: "api.example.com", authorization: "masked-sentinel" },
});
function info(path = "/api/models?limit=1"): RequestInfo {
  return {
    scheme: "https",
    target: { host: "api.example.com", port: 443 },
    requestTarget: path,
    normalizedRequestTarget: path,
    requestTargetIsAmbiguous: false,
  };
}
const sandbox: SandboxRuntimeConfig = {
  network: { allowedDomains: ["api.example.com", "github.com", "api.github.com"], deniedDomains: [], tlsTerminate: {} },
  filesystem: { denyRead: ["~"], allowRead: ["/tmp"], allowWrite: ["/tmp"], denyWrite: [] },
  credentials: {
    envVars: [{ name: "GH_TOKEN", mode: "mask", injectHosts: ["github.com", "api.github.com"] }],
    allowPlaintextInject: false,
  },
};

describe("trusted worker credential request filter", () => {
  it("uses the upstream schema and binds the callback only after wire parsing", async () => {
    const parsed = bashWorkerMessageSchema.parse({
      type: "run", invocationId: "credential-test",
      spawn: { command: "true", cwd: "/tmp", env: {} }, sandbox,
    });
    if (parsed.type !== "run" || !parsed.sandbox) throw new Error("Expected run");
    expect(parsed.sandbox.network.filterRequest).toBeUndefined();
    const bound = withCredentialRoutes(parsed.sandbox, [route]);
    const validated = SandboxRuntimeConfigSchema.parse(bound);
    expect(validated.network.filterRequest).toBeTypeOf("function");
    expect(await validated.network.filterRequest!(request, info())).toEqual({
      action: "allow", setHeaders: [["authorization", "Bearer synthetic-only-secret"]],
    });
    expect(bound.credentials).toEqual(sandbox.credentials);
    expect(bound.network.allowPlaintextHeaderSet).toBe(false);
    expect(JSON.stringify(parsed)).not.toContain(route.value);
    expect(JSON.stringify(bound)).not.toContain(route.value);
    expect(withCredentialRoutes(sandbox, [])).toBe(sandbox);
    expect(bashWorkerMessageSchema.safeParse({
      ...parsed, sandbox: { ...sandbox, network: { ...sandbox.network, allowedDomains: ["*"] } },
    }).success).toBe(false);
  });

  it("matches path boundaries and never changes the request's masked headers", async () => {
    const filter = createCredentialRouteFilter([route]);
    expect((await filter(request, info())).setHeaders).toEqual([
      ["authorization", "Bearer synthetic-only-secret"],
    ]);
    for (const path of ["/settings", "/apiv2/models", "/api-extra", "/API/models"]) {
      expect(await filter(request, info(path))).toEqual({ action: "allow" });
    }
    expect(request.headers.get("authorization")).toBe("masked-sentinel");
  });

  it("does not inject into plaintext even when the URL claims HTTPS, or without transport metadata", async () => {
    const filter = createCredentialRouteFilter([route]);
    for (const metadata of [undefined, {}, { ...info(), scheme: undefined },
      { ...info(), scheme: "http" as const }, { ...info(), target: undefined }]) {
      expect((await filter(request, metadata)).setHeaders).toBeUndefined();
    }
  });

  it("uses the actual CONNECT destination, not a spoofed Host or URL", async () => {
    const filter = createCredentialRouteFilter([route]);
    expect(await filter(request, { ...info(), target: { host: "attacker.example.com", port: 443 } }))
      .toEqual({ action: "allow" });
    const spoof = new Request("https://attacker.example.com/outside", { headers: { host: "attacker.example.com" } });
    expect((await filter(spoof, info())).setHeaders).toEqual([["authorization", "Bearer synthetic-only-secret"]]);
  });

  it("refuses missing path metadata and ambiguous paths unless the proxy forwards normalized bytes", async () => {
    const filter = createCredentialRouteFilter([route]);
    for (const metadata of [
      { ...info(), requestTarget: undefined },
      { ...info(), normalizedRequestTarget: undefined },
      { ...info(), requestTargetIsAmbiguous: undefined },
      { ...info(), requestTarget: "/api/%2e%2e/private", normalizedRequestTarget: "/private", requestTargetIsAmbiguous: true },
      { ...info(), requestTarget: "/public/../api/models", requestTargetIsAmbiguous: true },
    ]) {
      expect((await filter(request, metadata)).action).toBe("deny");
    }
    const normalized = createCredentialRouteFilter([route], undefined, "normalize");
    expect((await normalized(request, {
      ...info(), requestTarget: "/api/%2e%2e/private", normalizedRequestTarget: "/private", requestTargetIsAmbiguous: true,
    })).setHeaders).toBeUndefined();
    expect((await normalized(request, {
      ...info(), requestTarget: "/public/../api/models", requestTargetIsAmbiguous: true,
    })).setHeaders).toEqual([["authorization", "Bearer synthetic-only-secret"]]);
  });

  it("preserves longest-prefix precedence, Basic and custom headers, including folded collisions", async () => {
    const filter = createCredentialRouteFilter([
      { ...route, pathPrefix: undefined, value: "fallback" },
      { ...route, injection: { kind: "basic", username: "service" }, value: "specific" },
      { ...route, injection: { kind: "header", name: "X-API-Key" }, value: "custom" },
      { ...route, pathPrefix: undefined, injection: { kind: "header", name: "X_API_Key" }, value: "fallback-custom" },
      { ...route, pathPrefix: "/api/models", enabled: false, value: "disabled" },
    ]);
    expect((await filter(request, info())).setHeaders).toEqual([
      ["authorization", `Basic ${Buffer.from("service:specific").toString("base64")}`],
      ["x-api-key", "custom"],
    ]);
  });

  it("preserves prior denials and throws without injecting or disclosing route values", async () => {
    const denied = { action: "deny" as const, reason: "Existing policy", status: 451, mark: "policy" };
    const filter = createCredentialRouteFilter([route], async () => denied);
    expect(await filter(request, info())).toBe(denied);
    expect(JSON.stringify(await filter(request, info()))).not.toContain(route.value);
    const failing = createCredentialRouteFilter([route], async () => { throw new Error("Policy failed"); });
    await expect(failing(request, info())).rejects.toThrow("Policy failed");
  });

  it("composes prior removals, unrelated sets and response observer; route wins header collisions", async () => {
    const onResponse = () => {};
    const previous: FilterRequestCallback = async () => ({
      action: "allow", removeHeaders: ["cookie"],
      setHeaders: [["Authorization", "prior"], ["x-other", "retained"]], onResponse,
    });
    const bound = withCredentialRoutes({ ...sandbox, network: { ...sandbox.network, filterRequest: previous } }, [route]);
    expect(await bound.network.filterRequest!(request, info())).toEqual({
      action: "allow", removeHeaders: ["cookie"], onResponse,
      setHeaders: [["x-other", "retained"], ["authorization", "Bearer synthetic-only-secret"]],
    });
  });
});

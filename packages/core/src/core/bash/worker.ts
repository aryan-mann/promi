import { readFileSync } from "node:fs";
import {
  SandboxManager,
  type FilterRequestCallback,
  type RequestDecision,
  type RequestInfo,
  type SandboxRuntimeConfig,
} from "@anthropic-ai/sandbox-runtime";
import { createLocalBashOperations, MAX_BASH_CREDENTIAL_BYTES, stopBashGroup } from "./local.js";

import {
  bashWorkerCredentialsSchema,
  bashWorkerMessageSchema,
  type BashWorkerCredentials,
  type BashWorkerEvent,
  type BashWorkerRunMessage,
} from "./protocol.js";

type WorkerErrorPhase = Extract<BashWorkerEvent, { type: "error" }>["phase"];
class SandboxSetupError extends Error {}

/** Execute one request. Production calls this in a one-shot process; tests may call it directly. */
export async function runBashWorker(
  request: BashWorkerRunMessage,
  onEvent: (event: BashWorkerEvent) => void,
  signal?: AbortSignal,
  credentials: BashWorkerCredentials = {
    ...(process.env.GH_TOKEN ? { githubToken: process.env.GH_TOKEN } : {}),
    routes: [],
  },
  inWorkerGroup = false,
): Promise<void> {
  const controller = new AbortController();
  const combinedSignal = signal
    ? AbortSignal.any([signal, controller.signal])
    : controller.signal;
  const onTerminate = () => controller.abort(new Error("Bash worker stopped"));
  process.once("SIGTERM", onTerminate);
  process.once("SIGINT", onTerminate);

  let phase: WorkerErrorPhase = "validate";
  let initialized = false;
  let result: { exitCode: number | null } | undefined;
  try {
    combinedSignal.throwIfAborted();
    let command = request.spawn.command;
    if (request.sandbox) {
      phase = "initialize";
      if (!SandboxManager.isSupportedPlatform()) {
        throw new SandboxSetupError("Bash protection is not supported on this platform.");
      }
      const credentialEnvironment: Record<string, string | undefined> = {
        GH_TOKEN: credentials.githubToken,
        PROMI_GITHUB_AUTHORIZATION: credentials.githubToken
          ? `Basic ${Buffer.from(`x-access-token:${credentials.githubToken}`).toString("base64")}`
          : undefined,
        ...credentialRouteEnvironment(credentials.routes),
      };
      const previousEnvironment = replaceEnvironment(credentialEnvironment);
      try {
        if (credentials.githubToken) command = githubGitConfig(command);
        // The supervisor starts this one-shot process in the chat's cwd before
        // Sandbox Runtime scans it. In-process callers never change the host cwd.
        await withDeadline(
          SandboxManager.initialize(
            withCredentialRoutes(request.sandbox, credentials.routes),
            async () => request.restrictNetwork !== true,
          ),
          10_000,
          "Sandbox initialization timed out",
        );
        initialized = true;
        combinedSignal.throwIfAborted();
        phase = "wrap";
        command = await SandboxManager.wrapWithSandbox(
          command,
          // Scheduled observations allow only system tools, not a Bash from the host's PATH.
          request.restrictNetwork ? "/bin/bash" : undefined,
          undefined,
          combinedSignal,
          {
            commandId: request.invocationId,
            commandText: request.spawn.command,
          },
        );
      } finally {
        replaceEnvironment(previousEnvironment);
      }
    }

    phase = "execute";
    result = await createLocalBashOperations(inWorkerGroup).exec(command, request.spawn.cwd, {
      onData: (data) => {
        onEvent({
          type: "data",
          invocationId: request.invocationId,
          dataBase64: data.toString("base64"),
        });
      },
      signal: combinedSignal,
      ...(request.timeout === undefined ? {} : { timeout: request.timeout }),
      env: request.spawn.env,
    });
  } catch (error) {
    onEvent({
      type: "error",
      invocationId: request.invocationId,
      phase,
      message: request.sandbox && (phase === "initialize" || phase === "wrap")
        ? `Bash protection failed; the command was not run and no unprotected fallback was used.${error instanceof SandboxSetupError ? ` ${error.message}` : ""}`
        : errorMessage(error),
    });
    return;
  } finally {
    if (initialized) {
      try {
        phase = "reset";
        await withDeadline(SandboxManager.reset(), 2_000, "Sandbox reset timed out");
      } catch (error) {
        result = undefined;
        onEvent({
          type: "error",
          invocationId: request.invocationId,
          phase,
          message: error instanceof SandboxSetupError ? error.message : "Sandbox cleanup failed",
        });
      }
    }
    process.removeListener("SIGTERM", onTerminate);
    process.removeListener("SIGINT", onTerminate);
  }

  if (result) {
    onEvent({
      type: "exit",
      invocationId: request.invocationId,
      exitCode: result.exitCode,
    });
  }
}

type ResolvedRoute = BashWorkerCredentials["routes"][number];
export function withCredentialRoutes(
  sandbox: SandboxRuntimeConfig,
  routes: readonly ResolvedRoute[],
): SandboxRuntimeConfig {
  if (routes.length === 0) return sandbox;
  return {
    ...sandbox,
    network: {
      ...sandbox.network,
      tlsTerminate: sandbox.network.tlsTerminate ?? {},
      allowPlaintextHeaderSet: false,
      filterRequest: createCredentialRouteFilter(
        routes,
        sandbox.network.filterRequest,
        sandbox.network.ambiguousRequestTarget,
      ),
    },
  };
}

/** Bound only in the trusted worker, after the serializable config crosses IPC. */
export function createCredentialRouteFilter(
  routes: readonly ResolvedRoute[],
  previous?: FilterRequestCallback,
  targetMode: SandboxRuntimeConfig["network"]["ambiguousRequestTarget"] = "refuse",
): FilterRequestCallback {
  const sorted = [...routes].sort(
    (a, b) => (b.pathPrefix?.length ?? 0) - (a.pathPrefix?.length ?? 0),
  );
  return async (request, info) => {
    const decision: RequestDecision = previous
      ? await previous(request, info)
      : { action: "allow" };
    if (decision.action !== "allow") return decision;
    // URL and Host are client claims, not evidence of TLS or the CONNECT destination.
    if (info?.scheme !== "https" || !info.target?.host) return decision;
    const pathname = credentialPathname(info, targetMode);
    if (pathname === undefined) {
      return { action: "deny", reason: "Credential route requires an unambiguous request target" };
    }
    const destinationHost = info.target.host.toLowerCase();
    const setHeaders: NonNullable<RequestDecision["setHeaders"]> = [];
    const claimed = new Set<string>();
    for (const route of sorted) {
      if (!route.enabled || route.host !== destinationHost) continue;
      if (route.pathPrefix && !matchesPathPrefix(pathname, route.pathPrefix)) continue;
      const name = route.injection.kind === "header"
        ? route.injection.name.toLowerCase()
        : "authorization";
      const folded = foldHeaderName(name);
      if (claimed.has(folded)) continue;
      claimed.add(folded);
      const value = route.injection.kind === "bearer"
        ? `Bearer ${route.value}`
        : route.injection.kind === "basic"
          ? `Basic ${Buffer.from(`${route.injection.username}:${route.value}`).toString("base64")}`
          : route.value;
      setHeaders.push([name, value]);
    }
    if (setHeaders.length === 0) return decision;
    return {
      ...decision,
      setHeaders: [
        ...(decision.setHeaders ?? []).filter(([name]) => !claimed.has(foldHeaderName(name))),
        ...setHeaders,
      ],
    };
  };
}

function matchesPathPrefix(pathname: string, configuredPrefix: string): boolean {
  if (configuredPrefix === "/") return true;
  const prefix = configuredPrefix.replace(/\/+$/, "");
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function foldHeaderName(name: string): string {
  return name.toLowerCase().replace(/[_.]/g, "-");
}

function credentialPathname(
  info: RequestInfo,
  mode: SandboxRuntimeConfig["network"]["ambiguousRequestTarget"],
): string | undefined {
  if (info.requestTargetIsAmbiguous === undefined ||
      (info.requestTargetIsAmbiguous && mode !== "normalize")) return undefined;
  const target = info.normalizedRequestTarget;
  if (!info.requestTarget || !target || !target.startsWith("/") || target.startsWith("//")) {
    return undefined;
  }
  return target.split("?", 1)[0];
}

function githubGitConfig(command: string): string {
  return [
    "export GIT_CONFIG_COUNT=1",
    "export GIT_CONFIG_KEY_0='http.https://github.com/.extraHeader'",
    'export GIT_CONFIG_VALUE_0="Authorization: $PROMI_GITHUB_AUTHORIZATION"',
    "unset PROMI_GITHUB_AUTHORIZATION",
    command,
  ].join(";\n");
}

function credentialRouteEnvironment(
  routes: readonly ResolvedRoute[],
): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const route of routes) {
    for (const name of route.exposeAs) {
      const previous = environment[name];
      if (previous !== undefined && previous !== route.value) {
        throw new Error(`Credential environment alias ${name} maps to multiple values`);
      }
      environment[name] = route.value;
    }
  }
  return environment;
}

function replaceEnvironment(
  replacements: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const previous: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(replacements)) {
    previous[name] = process.env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  return previous;
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 4_000);
}

async function withDeadline<T>(operation: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new SandboxSetupError(message)), timeoutMs);
        timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

if (process.env.PROMI_BASH_WORKER === "1") {
  let workerCredentials: BashWorkerCredentials;
  try {
    const credentialPayload = readFileSync(4);
    if (credentialPayload.byteLength > MAX_BASH_CREDENTIAL_BYTES) throw new Error();
    workerCredentials = bashWorkerCredentialsSchema.parse(JSON.parse(credentialPayload.toString("utf8")));
  } catch {
    throw new Error("Bash worker credentials were invalid or exceeded 64 KiB");
  }
  // The worker is the process-group leader and Bash inherits that group. If
  // the core disappears, keep the leader alive long enough to finish escalation.
  const ownerGone = new AbortController();
  const onDisconnect = () => {
    ownerGone.abort(new Error("Promi core disconnected"));
    if (process.platform !== "win32") {
      process.once("SIGTERM", () => {});
      stopBashGroup(process.pid, () => { process.exitCode = 1; });
    }
  };
  process.once("disconnect", onDisconnect);
  const disconnect = () => {
    process.removeListener("disconnect", onDisconnect);
    if (process.connected) process.disconnect?.();
  };
  let received = false;
  process.on("message", (message: unknown) => {
    if (received) return;
    received = true;
    const parsed = bashWorkerMessageSchema.safeParse(message);
    if (!parsed.success || parsed.data.type !== "run") {
      const invocationId =
        typeof message === "object" && message !== null && "invocationId" in message &&
        typeof message.invocationId === "string"
          ? message.invocationId.slice(0, 256)
          : "invalid";
      sendEvent({
        type: "error",
        invocationId,
        phase: "validate",
        message: parsed.success ? "Expected one run request" : parsed.error.message.slice(0, 4_000),
      });
      process.exitCode = 1;
      disconnect();
      return;
    }
    const request = parsed.data;
    void runBashWorker(request, sendEvent, ownerGone.signal, workerCredentials, true)
      .then(disconnect, () => { process.exitCode = 1; disconnect(); });
  });
}

function sendEvent(event: BashWorkerEvent): void {
  // Backpressure also returns false; only the callback reports a send failure.
  if (process.connected) process.send?.(event, (error) => { if (error) process.exitCode = 1; });
}

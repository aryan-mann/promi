import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { SandboxRuntimeConfig } from "@anthropic-ai/sandbox-runtime";
import { ENV_RUNTIME_MANIFEST } from "@promi/config";
import type { BashSupervisor } from "./supervisor.js";
import { unattendedOutputConsumer } from "../security/unattended.js";
import type { ProductConfigStore, ResolvedCredentialRoute } from "../config/store.js";
import type { TrustedDirectoryPolicy } from "../filesystem/trusted-directories.js";

/** Engine-independent interface to the existing protected one-shot worker. */
export interface SandboxedBashOperations {
  exec(command: string, cwd: string, options: {
    onData(data: Buffer): void; signal?: AbortSignal; timeout?: number; env?: NodeJS.ProcessEnv;
  }): Promise<{ exitCode: number | null }>;
}

export function createSandboxedBashOperations(
  cwd: string,
  trustedDirectories: TrustedDirectoryPolicy,
  productConfig: ProductConfigStore,
  supervisor: BashSupervisor,
  sessionId: string,
): SandboxedBashOperations {
  return {
    async exec(command, _toolCwd, options) {
      if (options.signal?.aborted) throw bashAbortError(options.signal);
      const sandboxEnabled = productConfig.snapshot().value.sandbox.enabled;
      const readRoots = trustedDirectories.readRoots();
      const writeRoots = trustedDirectories.writeRoots();
      if (sandboxEnabled && readRoots.length === 0) {
        throw new Error("No trusted directories are currently available");
      }

      let sandboxEnvironment: Record<string, string> | undefined;
      const artifactsDirectory = trustedDirectories.describe().artifactsDirectory;
      if (sandboxEnabled) {
        const shellState = join(cwd, ".promi-shell");
        const shellHome = join(shellState, "home");
        const shellTemp = join(shellState, "tmp");
        mkdirSync(shellHome, { recursive: true });
        mkdirSync(shellTemp, { recursive: true });
        sandboxEnvironment = safeShellEnvironment(options.env, shellHome, shellTemp, artifactsDirectory);
      }

      const githubToken = sandboxEnabled ? productConfig.githubTokenForSandbox() : undefined;
      const credentialRoutes = sandboxEnabled
        ? productConfig.credentialRoutesForSandbox()
        : [];
      const policyChanged = new AbortController();
      const unsubscribeTrust = trustedDirectories.subscribe(() => policyChanged.abort());
      const unsubscribeConfig = productConfig.subscribe(() => policyChanged.abort());
      const signal = options.signal
        ? AbortSignal.any([options.signal, policyChanged.signal])
        : policyChanged.signal;
      const consumeOutput = unattendedOutputConsumer();
      try {
        return await supervisor.execute(
          sessionId,
          {
            type: "run",
            invocationId: randomUUID(),
            spawn: {
              command,
              cwd,
              env: sandboxEnvironment ?? {
                ...process.env,
                ...options.env,
                PROMI_ARTIFACTS_DIR: artifactsDirectory,
              },
            },
            ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
            ...(sandboxEnabled
              ? {
                  sandbox: sandboxConfig(
                    readRoots,
                    writeRoots,
                    Boolean(githubToken),
                    credentialRoutes,
                    trustedDirectories.privateUploadPaths?.() ?? [],
                    trustedDirectories.protectedUploadWritePaths?.() ?? [],
                  ),
                }
              : {}),
          },
          { ...options, signal, onData: (data) => {
            if (consumeOutput) {
              let newlines = 0;
              for (const byte of data) if (byte === 10) newlines += 1;
              consumeOutput(data.byteLength, newlines);
            }
            options.onData(data);
          } },
          {
            ...(githubToken ? { githubToken } : {}),
            routes: credentialRoutes,
          },
        );
      } finally {
        unsubscribeTrust();
        unsubscribeConfig();
      }
    },
  };
}

function sandboxConfig(
  readRoots: string[],
  writeRoots: string[],
  allowGithubToken: boolean,
  credentialRoutes: readonly ResolvedCredentialRoute[],
  privateUploadPaths: readonly string[],
  protectedUploadWritePaths: readonly string[],
): SandboxRuntimeConfig {
  const applySeccompPath = resolveApplySeccompPath();
  const credentialRules = credentialEnvironmentRules(credentialRoutes);
  return {
    network: {
      // Protected destinations must be statically reachable for Sandbox Runtime's credential
      // contract. Every other host falls through to the always-allow callback registered by the
      // worker, preserving Promi's unrestricted network policy without an invalid wildcard.
      allowedDomains: [...new Set([
        ...(allowGithubToken ? ["api.github.com", "github.com"] : []),
        ...credentialRoutes.map((route) => route.host),
      ])].sort(),
      deniedDomains: [],
      allowLocalBinding: true,
      allowAllUnixSockets: false,
      ...(allowGithubToken || credentialRoutes.length > 0 ? { tlsTerminate: {} } : {}),
    },
    filesystem: {
      denyRead: ["~", ...privateUploadPaths],
      allowRead: [...readRoots, ...(applySeccompPath ? [applySeccompPath] : [])],
      allowWrite: writeRoots,
      denyWrite: [...protectedUploadWritePaths],
      allowGitConfig: false,
    },
    credentials: {
      envVars: [
        ...Object.keys(process.env)
          .filter((name) => /(auth|cookie|credential|key|password|secret|session|token)/i.test(name))
          .filter((name) => name !== "GH_TOKEN")
          .filter((name) => !credentialRoutes.some((route) => route.exposeAs.includes(name)))
          .map((name) => ({ name, mode: "deny" as const })),
        ...(allowGithubToken
          ? [
              {
                name: "GH_TOKEN",
                mode: "mask" as const,
                injectHosts: ["api.github.com", "github.com"],
              },
              {
                name: "PROMI_GITHUB_AUTHORIZATION",
                mode: "mask" as const,
                injectHosts: ["github.com"],
              },
            ]
          : [
              { name: "GH_TOKEN", mode: "deny" as const },
              { name: "PROMI_GITHUB_AUTHORIZATION", mode: "deny" as const },
            ]),
        ...credentialRules,
      ],
      allowPlaintextInject: false,
    },
    // Go binaries on macOS use trustd to verify TLS. Without this targeted Mach-service
    // allowance, tools such as `gh` report proxy verification failures as invalid tokens.
    enableWeakerNetworkIsolation: process.platform === "darwin",
    allowAppleEvents: false,
    git: { safeDirectories: readRoots },
    ...(applySeccompPath ? { seccomp: { applyPath: applySeccompPath } } : {}),
  };
}

function credentialEnvironmentRules(
  routes: readonly ResolvedCredentialRoute[],
): Array<{ name: string; mode: "mask"; injectHosts: string[] }> {
  const hostsByName = new Map<string, Set<string>>();
  for (const route of routes) {
    if (route.pathPrefix && route.exposeAs.length > 0) {
      throw new Error("Masked credential environment aliases cannot use a path-scoped route");
    }
    for (const name of route.exposeAs) {
      const hosts = hostsByName.get(name) ?? new Set<string>();
      hosts.add(route.host);
      hostsByName.set(name, hosts);
    }
  }
  return [...hostsByName].map(([name, hosts]) => ({
    name,
    mode: "mask",
    injectHosts: [...hosts],
  }));
}

/** Resolve the runtime helper explicitly so Promi can make it visible inside deny-home sandboxes. */
function resolveApplySeccompPath(): string | undefined {
  if (process.platform !== "linux") return undefined;
  const architecture =
    process.arch === "x64" ? "x64" : process.arch === "arm64" ? "arm64" : undefined;
  if (!architecture) return undefined;
  try {
    const require = createRequire(import.meta.url);
    const entry = require.resolve("@anthropic-ai/sandbox-runtime");
    const candidate = join(
      dirname(entry),
      "..",
      "vendor",
      "seccomp",
      architecture,
      "apply-seccomp",
    );
    return existsSync(candidate) ? realpathSync(candidate) : undefined;
  } catch {
    return undefined;
  }
}

function safeShellEnvironment(
  source: NodeJS.ProcessEnv | undefined,
  shellHome: string,
  shellTemp: string,
  artifactsDirectory: string,
): Record<string, string> {
  const allowed = new Set([
    "COLORTERM",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "LOGNAME",
    "NO_COLOR",
    "PATH",
    ENV_RUNTIME_MANIFEST,
    "SHELL",
    "TERM",
    "USER",
  ]);
  const environment: Record<string, string> = {};
  for (const [name, value] of Object.entries(source ?? process.env)) {
    if (allowed.has(name) && value !== undefined) environment[name] = value;
  }
  environment.HOME = shellHome;
  environment.TMPDIR = shellTemp;
  environment.PROMI_ARTIFACTS_DIR = artifactsDirectory;
  return environment;
}

function bashAbortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("aborted");
}

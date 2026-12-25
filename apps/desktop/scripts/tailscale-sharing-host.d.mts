import type { Duplex } from "node:stream";
import type { LifecycleSupervisor } from "./lifecycle-supervisor.mjs";
import type { TailscaleServeController } from "./tailscale-serve.mjs";

export function createBrowserSharing(options: {
  profileRoot: string;
  binary?: string;
  supervisor?: LifecycleSupervisor;
  desktop?: { passkeys: import("./remote-passkeys.mjs").PasskeyLogin; connection(): import("@promi/protocol").CoreConnection | undefined; generation: string };
  rendererOutput: string;
  passwordGate: {
    readonly enabled: boolean;
    authenticate(password: unknown, address?: string): string | undefined;
    authorized(token: string | undefined): boolean;
    protectSocket(token: string | undefined, socket: Duplex, disconnect: () => void): void;
  };
  /** Deterministic daemon adapter for isolated tests. Production uses bounded execFile. */
  run?: (args: string[]) => Promise<string>;
}): Promise<TailscaleServeController>;

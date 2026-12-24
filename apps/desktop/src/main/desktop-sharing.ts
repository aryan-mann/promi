import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { desktopSharingCommandSchema, desktopSharingStatusSchema, type CoreConnection } from "@promi/protocol";
import { remotePasswordGate, type PasswordGate } from "../../scripts/password-auth.mjs";
import { createBrowserSharing } from "../../scripts/tailscale-sharing-host.mjs";
import type { TailscaleServeStatus } from "../../scripts/tailscale-serve.mjs";

const cli = [
  "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
  "/opt/homebrew/bin/tailscale",
  "/usr/local/bin/tailscale",
].find(existsSync) ?? "/usr/bin/tailscale";

const headers = {
  "Cache-Control": "no-store",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST",
};
const reject = (status: number) => new Response(null, { status, headers });

/** The protocol handler is local to Electron. No management server or preload
 * methods. Only the unlocked app page receives the current core credential. */
export async function desktopSharing(profileRoot: string, rendererOutput: string, connection: () => CoreConnection | undefined) {
  let gate: PasswordGate | undefined;
  let applying = false;
  let closed = false;
  let last: TailscaleServeStatus | undefined;
  const controller = await createBrowserSharing({
    profileRoot, binary: cli, rendererOutput,
    desktop: { connection, generation: randomUUID() },
    passwordGate: {
      enabled: true,
      authenticate: (password, address) => gate?.authenticate(password, address),
      authorized: token => gate?.authorized(token) ?? false,
      protectSocket(token, socket, disconnect) {
        if (gate) gate.protectSocket(token, socket, disconnect);
        else disconnect();
      },
    },
  });
  const render = (value: TailscaleServeStatus) => {
    last = value;
    return Response.json(desktopSharingStatusSchema.parse(value), { headers });
  };
  return {
    async request(request: Request): Promise<Response> {
      if (closed || request.url !== "promi-local://device/sharing") return reject(404);
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
      const current = connection();
      if (!current || request.method !== "POST" ||
          request.headers.get("Authorization") !== "Bearer " + current.token) return reject(403);
      if (Number(request.headers.get("Content-Length")) > 4096) return reject(413);
      const parsed = desktopSharingCommandSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success || closed || connection() !== current) return reject(400);
      const command = parsed.data;
      if (applying) return reject(409);
      if (command.action === "status") return render(await controller.status());
      if (!last || command.revision !== last.revision) return reject(409);
      if (command.action === "enable" && (last.enabled || last.origin)) return reject(409);
      applying = true;
      try {
        const next = command.action === "enable" ? remotePasswordGate(command.password) : undefined;
        gate = undefined;
        const result = await controller.update({
          enabled: command.action === "enable", allowedLogin: "", revision: command.revision,
          httpsPort: command.action === "enable" ? command.httpsPort : last.httpsPort ?? 1337,
        });
        if (!closed && result.state === "on") gate = next;
        return render(result);
      } catch { return reject(409); }
      finally { applying = false; }
    },
    async close() {
      closed = true;
      gate = undefined;
      await controller.close();
    },
  };
}

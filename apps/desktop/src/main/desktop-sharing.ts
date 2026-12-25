import { randomUUID, randomBytes } from "node:crypto";
import { dialog, shell } from "electron";
import { existsSync } from "node:fs";
import { desktopSharingCommandSchema, desktopSharingStatusSchema, type CoreConnection } from "@promi/protocol";
import { macVault } from "./mac-vault.js";
import { PasskeyLogin } from "../../scripts/remote-passkeys.mjs";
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
  const vault = macVault(profileRoot, connection);
  const passkeys = new PasskeyLogin(profileRoot, undefined, async origin => {
    const answer = await dialog.showMessageBox({
      message: "Save this passkey for Promi?",
      detail: "Approve only if you just created a passkey in your browser for " + origin + ". It will give access to your chats, files and tools.",
      buttons: ["Save passkey", "Cancel"], cancelId: 1, defaultId: 1,
    });
    return answer.response === 0;
  });
  let passwordEnabled = false;
  let gate: PasswordGate | undefined;
  let applying = false;
  let closed = false;
  let last: TailscaleServeStatus | undefined;
  const controller = await createBrowserSharing({
    profileRoot, binary: cli, rendererOutput,
    desktop: { connection, passkeys, generation: randomUUID() },
    passwordGate: {
      enabled: true,
      authenticate: (password, address) => passwordEnabled ? gate?.authenticate(password, address) : undefined,
      authorized: token => gate?.authorized(token) ?? false,
      protectSocket(token, socket, disconnect) {
        if (gate) gate.protectSocket(token, socket, disconnect);
        else disconnect();
      },
    },
  });
  const render = (value: TailscaleServeStatus) => {
    last = value;
    let keys: ReturnType<PasskeyLogin["list"]> = [];
    let passkeysUnreadable = false;
    let message = value.message;
    try { keys = passkeys.list(value.origin); }
    catch { passkeysUnreadable = true; message = "Passkeys can’t be read. Turn off sharing and reset passkeys on this Mac."; }
    return Response.json(desktopSharingStatusSchema.parse({ ...value, message, passkeys: keys, passkeysUnreadable, enrolling: passkeys.enrolling, passwordEnabled }), { headers });
  };
  return {
    async request(request: Request): Promise<Response> {
      const localVault = request.url === "promi-local://device/vault";
      if (closed || (!localVault && request.url !== "promi-local://device/sharing")) return reject(404);
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
      const current = connection();
      if (!current || request.method !== "POST" ||
          request.headers.get("Authorization") !== "Bearer " + current.token) return reject(403);
      if (Number(request.headers.get("Content-Length")) > 4096) return reject(413);
      const body: unknown = await request.json().catch(() => null);
      if (closed || connection() !== current) return reject(409);
      if (localVault) {
        try { return Response.json(await vault(current, body), { headers }); }
        catch { return reject(409); }
      }
      const parsed = desktopSharingCommandSchema.safeParse(body);
      if (!parsed.success) return reject(400);
      const command = parsed.data;
      if (applying) return reject(409);
      if (command.action === "status") return render(await controller.status());
      if (!last || command.revision !== last.revision) return reject(409);
      if (command.action === "passkeyStatus") return render(last);
      if (command.action === "enable" && (last.enabled || last.origin)) return reject(409);
      applying = true;
      try {
        if (command.action === "createPasskey") {
          // Only open the controller's freshly verified HTTPS route, never a caller URL.
          const ready = await controller.status();
          if (closed || !gate || ready.state !== "on" || ready.message || !ready.origin ||
              ready.origin !== last.origin || ready.revision !== command.revision) return reject(409);
          try { await shell.openExternal(passkeys.openEnrollment(ready.origin)); }
          catch { passkeys.cancelEnrollment(); return reject(503); }
          return render(ready);
        }
        if (command.action === "cancelEnrollment") {
          passkeys.cancelEnrollment();
          return render(last);
        }
        if (command.action === "removePasskey") {
          if (last.enabled || last.origin) return reject(409);
          passkeys.remove(command.tag);
          return render(last);
        }
        if (command.action === "pair") {
          if (last.state !== "on" || !gate) return reject(409);
          return Response.json(passkeys.pair(), { headers });
        }
        if (command.action === "resetPasskeys") {
          if (last.enabled || last.origin) return reject(409);
          passkeys.reset();
          return render(last);
        }
        // Keep the same session and WebSocket revocation path for passwordless shares.
        const next = command.action === "enable" ? remotePasswordGate(command.password ?? randomBytes(32).toString("hex")) : undefined;
        passkeys.stop();
        passwordEnabled = false;
        gate = undefined;
        const result = await controller.update({
          enabled: command.action === "enable", allowedLogin: "", revision: command.revision,
          httpsPort: command.action === "enable" ? command.httpsPort : last.httpsPort ?? 1337,
        });
        if (!closed && result.state === "on" && next) {
          passwordEnabled = command.action === "enable" && !!command.password;
          passkeys.activate(next, result.allowedLogin, passwordEnabled);
          gate = next;
        }
        return render(result);
      } catch { return reject(409); }
      finally { applying = false; }
    },
    async close() {
      closed = true;
      passkeys.stop();
      gate = undefined;
      await controller.close();
    },
  };
}

import { join } from "node:path";
import { PasskeyLogin, withPasskeys } from "./remote-passkeys.mjs";
import { setSessionCookie } from "./password-auth.mjs";
import { createProductionBrowser } from "./lifecycle-browser.mjs";
import { createPwaIdentity } from "./pwa-identity.mjs";
import { createBrowserPasswordMiddleware, sessionCookie } from "./password-auth.mjs";
import { createTailscaleServe } from "./tailscale-serve.mjs";
import { createSharingRequest } from "./tailscale-sharing.mjs";

/** A second FRONT DOOR to one supervised core, not a second runtime/profile writer. */
export async function createBrowserSharing({ profileRoot, binary, supervisor, rendererOutput, passwordGate, run, desktop }) {
  if (!passwordGate.enabled) throw new Error("Remote sharing requires password login");
  const controller = await createTailscaleServe({
    directory: join(profileRoot, desktop ? "desktop-serve" : "tailscale-serve"), binary, run, desktop: Boolean(desktop),
    async startIngress({ origin, authorize, port }) {
      const publicOrigin = () => origin;
      const passwordAuthorized = (request) => passwordGate.authorized(sessionCookie(request, true, origin));
      const host = createProductionBrowser({
        supervisor,
        getConnection: desktop?.connection ?? (() => supervisor.connection()),
        fixedGeneration: desktop?.generation,
        rendererOutput,
        origin: publicOrigin,
        // Only this owner-gated loopback listener accepts explicitly configured Serve TLS context.
        // Local clients use a different host and cannot opt into this context with request headers.
        trustedProxyOrigin: origin,
        authorize: async (request) => authorize(request),
        passwordAuthorized,
        passwordMiddleware: withPasskeys(
          createBrowserPasswordMiddleware(passwordGate, { secure: true, origin: publicOrigin }),
          desktop?.passkeys ?? new PasskeyLogin(profileRoot, passwordGate), publicOrigin, setSessionCookie),
        guardWebSocket(request, socket, disconnect) {
          passwordGate.protectSocket(sessionCookie(request, true, origin), socket, disconnect);
          socket.prependListener("data", () => { if (!authorize(request)) disconnect(); });
        },
        pwaIdentity: createPwaIdentity({
          directory: join(profileRoot, "pwa-identities"),
          origin: publicOrigin,
          rendererOutput: () => supervisor?.active()?.rendererOutput ?? rendererOutput,
          authorized: passwordAuthorized,
          generation: () => supervisor?.active()?.id ?? desktop?.generation,
          defaultName: "Promi",
        }),
        hostRequest: createSharingRequest({
          origin: publicOrigin, authorized: passwordAuthorized,
          reason: "Manage remote access from this server’s local Promi address. Sharing does not require restarting your work.",
        }),
        unsupportedReason: "Application maintenance is unavailable in this launch mode.",
      });
      try {
        const bound = await host.listen({ host: "127.0.0.1", port: port ?? 0 });
        return { port: bound, close: () => host.close(), closeConnections: () => host.disconnectAll() };
      } catch (error) {
        await host.close();
        throw error;
      }
    },
  });
  return controller;
}

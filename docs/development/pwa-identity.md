# Browser-host app identity

PWA identity is owned by the browser launcher, not a core plugin or build generation. The App → Name, icon & login page reads/writes `/__promi/pwa/identity` using the browser password session. Both local and Tailnet launchers support it, including development and packaged Vite preview; Electron does not expose this setting.

## Ownership and persistence

`AppPaths.pwaIdentityDir` is the profile-private `pwa-identities/` directory; the plain-Node launcher mirrors this path beside its existing password-profile resolver. Each SHA-256-of-canonical-origin filename stores the app name, saved accent, nullable custom icon color and nullable `loginBackgroundUrl`. Existing files without a background read as `null`. Names/colors are shared by users of exactly that scheme/hostname/port, not by all launchers sharing a core profile. No profile data is written into a captured source tree or generated application assets.

Protocol schemas live in `packages/protocol/src/pwa-identity.ts`; the plain-Node Zod mirror is `apps/desktop/scripts/pwa-identity-wire.mjs`, checked for parity in host tests and bundled for compiled distributions. Saves require the host password session, same-origin JSON, a matching saved revision and (for supervised production) the current page generation. Writes are serialized, atomically renamed and synced; malformed/non-regular/oversized saved state is not overwritten. Public metadata falls back to the default identity so damaged optional settings cannot prevent opening the app, while the settings API reports the error.

The default saved-accent fallback is the dark interface's existing orange. Before first save, the editor seeds the draft from the current CSS accent, including the active light theme or installed stylesheet. Saving persists that choice independently of theme changes. Accent here is an icon identity default, not a new synced interface-theme setting.

## Serving and generation

`pwa-identity.mjs` overrides page title, Apple app name and icon links, and advertises the stable `/manifest.webmanifest`. It preserves root `id`, `scope` and `start_url` regardless of display name/color. Legacy retained-generation manifest routes also return current identity, but retired generation URLs retain their existing 410 contract. Existing installed apps that only remember an already-retired manifest URL may need reinstalling.

`/__promi/pwa/icons/<fixed-name>.png?v=<settings-revision>` serves actual PNG bytes, never a CSS filter. Responses are current presentation with `no-store`; the query is a browser cache-busting hint, not an immutable asset-generation promise. The bounded in-memory icon set is regenerated from the active build's standard 512px emblem when source bytes or effective color change. No authenticated app responses or generated icons are added to service-worker caches.

`pwa-color.mjs` is browser-safe shared pixel math for host generation and canvas preview. `pwa-icons.mjs` reads only bounded known RGBA PNG input and creates transparent standard/favicons, an opaque padded Apple icon and a safe-zone maskable version of the same emblem. No new image dependency or uploaded arbitrary image is needed. Save applies immediately to future HTTP responses; existing native installation updates remain browser/OS-owned.

## Login background

The default login background is bundled at `public/assets/login-background.webp` (the user-supplied Sage background from `https://app.development.sage.fyi/sage_bg.webp`) and ships in browser builds and packages. No remote request is needed for the default. The same origin-specific identity file stores an optional HTTP(S) image URL or a reference to an uploaded PNG, JPEG or WebP (up to 5 MiB). Uploads live beside the identity in the profile’s `pwa-identities/` directory and are scoped to the same origin. Settings can save, upload, or clear through the authenticated revisioned identity API. The currently selected upload is served before password login; replacing or clearing it retires the old image. `GET /__promi/pwa/login` returns only `{ loginBackgroundUrl }` without password authentication so the login screen can load its appearance; the authenticated identity API and write rules are unchanged. The outer Tailnet account check still applies. Neither endpoint fetches arbitrary remote URLs on the server.

The browser loads the image with no referrer and covers the login viewport behind the existing opaque login card. Invalid URLs, embedded URL credentials and non-HTTP(S) schemes are rejected. Unavailable custom images/settings fall back to the bundled default. The host adds only the configured custom image origin to the page’s image policy. Clearing the URL restores the bundled default. The setting is shared across devices visiting the same origin, including before sign-in, so use a publicly viewable image URL rather than a credential-bearing link. Development stores it under `~/.promi-dev/pwa-identities/`; production uses `~/.promi/pwa-identities/`.

## Activation and verification

Changes to the launcher/host helpers require a separately authorized **manual launcher adoption**; an ordinary application Rebuild does not replace the running host. The renderer also needs a new captured application build. Explain both rather than claiming a source edit is live. Never stop the current control conversation to adopt these changes.

Focused tests exercise real scratch HTTP/password transport, per-origin persistence, concurrent revision checks, stale page refusal, safe metadata escaping, stable/legacy manifest routes, icon generation and malformed input. These are host units, not a real browser/PWA-install acceptance pass. Run full typecheck and tests; test scripts may build the scratch-tested core but do not authorize a live app launch. Compiled package assembly must include the new helpers and bundle the Zod wire entry. Device installation/update behavior still requires explicit user permission.

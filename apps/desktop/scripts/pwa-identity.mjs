import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { generatePwaIcons } from "./pwa-icons.mjs";
import { pwaIdentitySchema, pwaIdentityUpdateSchema } from "./pwa-identity-wire.mjs";

const API = "/__promi/pwa/identity";
const LOGIN = "/__promi/pwa/login";
const LOGIN_IMAGE = "/__promi/pwa/login-image/";
const MAX_LOGIN_IMAGE_BYTES = 5 * 1024 * 1024;
const imageContentType = (bytes) => {
  if (bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
  if (bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))) return "image/jpeg";
  if (bytes.length >= 16 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "image/webp";
};
const ICONS = "/__promi/pwa/icons/";
const ICON_NAMES = new Set(["pwa-192.png", "pwa-512.png", "pwa-maskable-512.png", "apple-touch-icon.png", "favicon-32.png", "favicon-16.png"]);
const hash = (value) => createHash("sha256").update(value).digest("hex");
const escapeHtml = (value) => value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const json = (response, status, value) => {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  response.end(JSON.stringify(value));
};

/** Owned by the browser host, so identity remains available before core login/connection. */
export function createPwaIdentity({ directory, origin, rendererOutput, authorized, generation = () => undefined, defaultName = "Promi" }) {
  const defaults = pwaIdentitySchema.parse({ name: defaultName, accentColor: "#f0803c", iconColor: null });
  let pendingWrite = Promise.resolve();
  let cachedIcons;
  const originKey = () => hash(new URL(origin()).origin);
  const file = () => join(directory, `${originKey()}.json`);
  const imagePath = (url) => join(directory, `${originKey()}.login-${url.slice(LOGIN_IMAGE.length)}`);

  async function writePrivate(path, bytes, beforePublish = () => {}) {
    const temporary = `${path}.${randomBytes(8).toString("hex")}.tmp`;
    try {
      const handle = await open(temporary, "wx", 0o600);
      try { await handle.writeFile(bytes); await handle.sync(); }
      finally { await handle.close(); }
      beforePublish();
      await rename(temporary, path);
      const parent = await open(directory, "r");
      try { await parent.sync(); } finally { await parent.close(); }
    } finally { await rm(temporary, { force: true }); }
  }
  const snapshot = (identity, configured) => ({ identity, configured, revision: hash(JSON.stringify(identity)) });

  async function read() {
    try {
      const path = file();
      const info = await lstat(path);
      if (!info.isFile() || info.size > 4096) throw new Error("Invalid app identity file");
      return snapshot(pwaIdentitySchema.parse(JSON.parse(await readFile(path, "utf8"))), true);
    } catch (error) {
      if (error.code === "ENOENT") return snapshot(defaults, false);
      throw error;
    }
  }
  // Bad optional identity settings must not prevent the app opening to show diagnostics.
  const presentation = () => read().catch(() => snapshot(defaults, false));

  async function save(identity, expectedRevision, admittedGeneration, image) {
    const checkGeneration = () => {
      if (generation() !== admittedGeneration) {
        const error = new Error("Page generation changed before app identity could be saved");
        error.code = "refresh_required";
        throw error;
      }
    };
    const operation = pendingWrite.then(async () => {
      checkGeneration();
      const current = await read();
      if (current.revision !== expectedRevision) return undefined;
      const previous = current.identity.loginBackgroundUrl;
      if (image) identity = { ...current.identity, loginBackgroundUrl: `${LOGIN_IMAGE}${hash(image)}` };
      const next = identity.loginBackgroundUrl;
      if (!image && next?.startsWith(LOGIN_IMAGE) && next !== previous) return undefined;
      // Validate source and generate before publishing settings. Generation never writes app assets.
      await icons(identity);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      if (image) await writePrivate(imagePath(next), image, checkGeneration);
      await writePrivate(file(), `${JSON.stringify(identity)}\n`, checkGeneration);
      if (previous?.startsWith(LOGIN_IMAGE) && previous !== next) {
        await rm(imagePath(previous), { force: true }).catch(() => {});
      }
      return snapshot(identity, true);
    });
    pendingWrite = operation.then(() => undefined, () => undefined);
    return operation;
  }

  async function icons(identity) {
    const source = await readFile(join(rendererOutput(), "assets/pwa-512.png"));
    const color = identity.iconColor ?? identity.accentColor;
    const key = `${hash(source)}:${color}`;
    if (cachedIcons?.key !== key) {
      cachedIcons = { key, values: generatePwaIcons(source, color) };
    }
    return cachedIcons.values;
  }

  async function manifest(base = {}) {
    const state = await presentation();
    const icon = (name, sizes, purpose) => ({ src: `${ICONS}${name}?v=${state.revision}`, sizes, type: "image/png", purpose });
    return { ...base, id: "/", name: state.identity.name, short_name: state.identity.name,
      description: "A personal AI workspace for conversations, files, and connected tools.",
      start_url: "/", scope: "/", display: "standalone", background_color: "#0e1116", theme_color: "#0e1116",
      categories: ["productivity", "utilities"],
      icons: [icon("pwa-192.png", "192x192", "any"), icon("pwa-512.png", "512x512", "any"), icon("pwa-maskable-512.png", "512x512", "maskable")],
    };
  }

  async function page(html) {
    const { identity, revision } = await presentation();
    const url = (name) => `${ICONS}${name}?v=${revision}`;
    // Permit only the saved image's origin, not arbitrary remote image sources.
    const imageOrigin = identity.loginBackgroundUrl && !identity.loginBackgroundUrl.startsWith(LOGIN_IMAGE) ? new URL(identity.loginBackgroundUrl).origin : null;
    return html
      .replace(/img-src [^;"]*/, (sources) => imageOrigin ? `${sources} ${escapeHtml(imageOrigin)}` : sources)
      .replace(/<title>[^<]*<\/title>/i, () => `<title>${escapeHtml(identity.name)}</title>`)
      .replace(/(<meta\s+name="apple-mobile-web-app-title"\s+content=")[^"]*("\s*\/?>)/i, (_all, before, after) => `${before}${escapeHtml(identity.name)}${after}`)
      .replace(/<link\s+rel="manifest"[^>]*>/i, '<link rel="manifest" href="/manifest.webmanifest" />')
      .replace(/<link\s+rel="icon"[^>]*>/i, `<link rel="icon" type="image/png" sizes="32x32" href="${url("favicon-32.png")}" /><link rel="icon" type="image/png" sizes="16x16" href="${url("favicon-16.png")}" />`)
      .replace(/<link\s+rel="apple-touch-icon"[^>]*>/i, `<link rel="apple-touch-icon" sizes="180x180" href="${url("apple-touch-icon.png")}" />`);
  }

  async function request(request, response) {
    const url = new URL(request.url, origin());
    const owned = url.pathname === LOGIN || url.pathname === API || url.pathname === "/manifest.webmanifest" || url.pathname.startsWith(ICONS) || url.pathname.startsWith(LOGIN_IMAGE);
    if (!owned) return false;
    const expectedHost = new URL(origin()).host;
    // Accept native HTTP/2 authority without weakening configured-host agreement.
    const host = request.headers.host ?? request.headers[":authority"];
    if (host !== expectedHost ||
        (request.headers[":authority"] !== undefined && request.headers[":authority"] !== expectedHost) ||
        url.origin !== origin() ||
        !request.url.startsWith("/") || request.url.startsWith("//") || `${url.pathname}${url.search}` !== request.url) {
      json(response, 403, { error: "invalid_host_or_path" }); return true;
    }
    if (url.pathname === LOGIN) {
      if (request.method !== "GET") { json(response, 405, { error: "method_not_allowed" }); return true; }
      const { identity } = await presentation();
      json(response, 200, { loginBackgroundUrl: identity.loginBackgroundUrl });
      return true;
    }
    if (url.pathname.startsWith(LOGIN_IMAGE)) {
      if (!["GET", "HEAD"].includes(request.method)) { json(response, 405, { error: "method_not_allowed" }); return true; }
      const selected = (await presentation()).identity.loginBackgroundUrl;
      if (selected !== url.pathname || url.search) { json(response, 404, { error: "not_found" }); return true; }
      try {
        const path = imagePath(selected);
        const info = await lstat(path);
        if (!info.isFile() || info.size > MAX_LOGIN_IMAGE_BYTES) throw new Error("Invalid login image");
        const bytes = await readFile(path);
        const type = imageContentType(bytes);
        if (!type || bytes.length > MAX_LOGIN_IMAGE_BYTES || `${LOGIN_IMAGE}${hash(bytes)}` !== selected) throw new Error("Invalid login image");
        response.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin", "Content-Security-Policy": "default-src 'none'; sandbox" });
        response.end(request.method === "HEAD" ? undefined : bytes);
      } catch { json(response, 404, { error: "not_found" }); }
      return true;
    }
    if (url.pathname === API) {
      if (!authorized(request)) { json(response, 401, { error: "password_required" }); return true; }
      if ((request.headers.origin && request.headers.origin !== origin()) || request.headers["sec-fetch-site"] === "cross-site") {
        json(response, 403, { error: "same_origin_required" }); return true;
      }
      if (request.method === "GET") {
        try { json(response, 200, await read()); }
        catch { json(response, 503, { error: "identity_unreadable", message: "App identity settings could not be read. Repair the saved app identity file before saving changes." }); }
        return true;
      }
      const upload = request.method === "POST";
      const contentType = request.headers["content-type"]?.split(";")[0]?.trim();
      if (!upload && request.method !== "PUT") { json(response, 405, { error: "method_not_allowed" }); return true; }
      if (request.headers.origin !== origin() || contentType !== (upload ? "application/octet-stream" : "application/json")) {
        json(response, 403, { error: "same_origin_json_required" }); return true;
      }
      const admittedGeneration = generation();
      if (admittedGeneration && request.headers["x-promi-generation"] !== admittedGeneration) {
        json(response, 409, { error: "refresh_required", message: "Load the current Promi update before saving app identity." }); return true;
      }
      let input, image;
      try {
        let bytes = 0;
        const chunks = [];
        for await (const chunk of request) {
          bytes += chunk.length;
          if (bytes > (upload ? MAX_LOGIN_IMAGE_BYTES : 4096)) { json(response, 413, { error: "body_too_large", message: upload ? "Choose an image of 5 MiB or less." : "App identity settings are too large." }); return true; }
          chunks.push(chunk);
        }
        const body = Buffer.concat(chunks);
        if (upload) {
          const revision = request.headers["x-promi-identity-revision"];
          if (typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision) || !imageContentType(body)) {
            json(response, 400, { error: "invalid_image", message: "Choose a PNG, JPEG or WebP image and try again." }); return true;
          }
          image = body;
          input = { expectedRevision: revision };
        } else input = pwaIdentityUpdateSchema.parse(JSON.parse(body.toString("utf8")));
      } catch { json(response, 400, { error: "invalid_identity", message: "Use an app name of 1–64 characters, six-digit hex colors and an HTTP or HTTPS image URL." }); return true; }
      try {
        const next = await save(input.identity, input.expectedRevision, admittedGeneration, image);
        if (!next) json(response, 409, { error: "identity_changed", message: "App identity changed elsewhere. Reload the saved settings before trying again." });
        else json(response, 200, next);
      } catch (error) {
        if (error.code === "refresh_required") json(response, 409, { error: "refresh_required", message: "Load the current Promi update before saving app identity." });
        else json(response, 503, { error: "identity_save_failed", message: "App identity could not be saved. Reload saved settings before retrying." });
      }
      return true;
    }
    if (url.pathname !== "/manifest.webmanifest" && !url.pathname.startsWith(ICONS)) return false;
    if (!["GET", "HEAD"].includes(request.method)) { json(response, 405, { error: "method_not_allowed" }); return true; }
    if (url.pathname === "/manifest.webmanifest") {
      response.writeHead(200, { "Content-Type": "application/manifest+json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      response.end(request.method === "HEAD" ? undefined : JSON.stringify(await manifest()));
    } else {
      const name = url.pathname.slice(ICONS.length);
      if (!ICON_NAMES.has(name)) { json(response, 404, { error: "not_found" }); return true; }
      try {
        const state = await presentation();
        const bytes = (await icons(state.identity)).get(name);
        response.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
        response.end(request.method === "HEAD" ? undefined : bytes);
      } catch { json(response, 503, { error: "icon_unavailable" }); }
    }
    return true;
  }
  return { request, page, manifest };
}

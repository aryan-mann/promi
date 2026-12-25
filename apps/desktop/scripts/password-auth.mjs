import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, closeSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

const VERIFIER_FILE = "password-verifier.json";
const COOKIE_AGE_MS = 24 * 60 * 60 * 1000;
const FAILURE_WINDOW_MS = 5 * 60 * 1000;
const MAX_FAILURES = 5;
const MIN_PASSWORD_LENGTH = 4;
const SCRYPT_OPTIONS = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export function passwordProfileRoot(env = process.env) {
  const override = env.PROMI_PROFILE_HOME?.trim();
  if (override) {
    if (!isAbsolute(override)) throw new Error("PROMI_PROFILE_HOME must be absolute");
    return resolve(override);
  }
  return join(homedir(), env.PROMI_PROFILE_DIRNAME?.trim() || ".promi");
}

function verifierPath(root) {
  return join(root, VERIFIER_FILE);
}

function passwordInput(password) {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH || Buffer.byteLength(password) > 1024) {
    throw new Error(`PROMI_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters and at most 1024 bytes`);
  }
  return password;
}

function derive(password, salt) {
  return scryptSync(password, salt, 32, SCRYPT_OPTIONS);
}

function readVerifier(path) {
  if (!existsSync(path)) return undefined;
  const stat = lstatSync(path);
  if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size > 2048) {
    throw new Error("Password verifier must be a private regular file (mode 0600)");
  }
  const value = JSON.parse(readFileSync(path, "utf8"));
  if (value?.version !== 1 || typeof value.salt !== "string" || !/^[0-9a-f]{32}$/.test(value.salt) ||
      typeof value.hash !== "string" || !/^[0-9a-f]{64}$/.test(value.hash)) {
    throw new Error("Invalid password verifier; refusing to start");
  }
  return value;
}

/** A supplied password sets or rotates the verifier; absent input preserves it for unattended restarts. */
export function preparePasswordVerifier(env = process.env) {
  const root = passwordProfileRoot(env);
  const path = verifierPath(root);
  const existing = readVerifier(path);
  const supplied = env.PROMI_PASSWORD;
  if (supplied === undefined) return existing;
  passwordInput(supplied);
  if (existing && timingSafeEqual(derive(supplied, Buffer.from(existing.salt, "hex")), Buffer.from(existing.hash, "hex"))) {
    return existing;
  }
  const salt = randomBytes(16).toString("hex");
  const value = { version: 1, salt, hash: derive(supplied, Buffer.from(salt, "hex")).toString("hex") };
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    const fd = openSync(temporary, "wx", 0o600);
    try { writeFileSync(fd, JSON.stringify(value) + "\n"); } finally { closeSync(fd); }
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
  return value;
}

/** Never send the raw password to the core, logs, a cookie, or the renderer. */
export function consumePasswordVerifier(env = process.env) {
  try { return preparePasswordVerifier(env); }
  finally { delete env.PROMI_PASSWORD; }
}

const PASSWORD_REQUIRED_MESSAGE =
  "Promi needs a password before it can be opened in a browser. Start it once from a terminal to " +
  "choose one, or provide PROMI_PASSWORD (at least 4 characters) through a private prompt or secret manager.";

/**
 * Browser surfaces hand out the core credential after login, so they never run without a verifier
 * unless the user explicitly opts out with PROMI_NO_PASS=1, which leaves any saved verifier intact.
 * A terminal can choose one interactively; unattended launches must already have one.
 */
export async function requirePasswordVerifier(env = process.env, { input = process.stdin, output = process.stderr } = {}) {
  if (env.PROMI_NO_PASS === "1") {
    delete env.PROMI_PASSWORD;
    output.write(
      "PROMI_NO_PASS=1: Promi opens without a password. Anything that can reach it, including " +
      "commands Promi runs for you, can take full control of Promi.\n",
    );
    return undefined;
  }
  const existing = consumePasswordVerifier(env);
  if (existing) return existing;
  if (!input.isTTY || typeof input.setRawMode !== "function") throw new Error(PASSWORD_REQUIRED_MESSAGE);
  return choosePassword(env, { input, output, replacing: false });
}

/** Whether this profile already has a saved password verifier. */
export function hasPasswordVerifier(env = process.env) {
  return readVerifier(verifierPath(passwordProfileRoot(env))) !== undefined;
}

/**
 * Ask for a new password in a terminal and replace the saved verifier. Browser logins made with the
 * old password stop working once Promi restarts.
 */
export async function replacePasswordVerifier(env = process.env, { input = process.stdin, output = process.stderr } = {}) {
  if (!input.isTTY || typeof input.setRawMode !== "function") {
    throw new Error("Setting a new password needs a terminal. Run promi start --new-password from one.");
  }
  delete env.PROMI_PASSWORD;
  return choosePassword(env, { input, output, replacing: true });
}

async function choosePassword(env, { input, output, replacing }) {
  output.write(
    (replacing
      ? "\nChoose a new password for Promi. Browsers signed in with the old one will need the new one.\n"
      : "\nChoose a password for Promi. You will enter it when you open Promi in a browser.\n") +
    `It must be at least ${MIN_PASSWORD_LENGTH} characters. Only a salted hash is stored on this computer.\n\n`,
  );
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const password = await readHiddenLine("Password: ", input, output);
    try {
      passwordInput(password);
    } catch (error) {
      output.write(`${error instanceof Error ? error.message.replace("PROMI_PASSWORD", "The password") : String(error)}\n`);
      continue;
    }
    if (await readHiddenLine("Confirm password: ", input, output) !== password) {
      output.write("The passwords did not match.\n");
      continue;
    }
    const verifier = preparePasswordVerifier({ ...env, PROMI_PASSWORD: password });
    output.write(replacing ? "New password saved.\n\n" : "Password saved.\n\n");
    return verifier;
  }
  throw new Error(replacing ? "The password was not changed." : "No password was set.");
}

function readHiddenLine(question, input, output) {
  return new Promise((resolveLine, reject) => {
    output.write(question);
    const wasRaw = input.isRaw;
    input.setRawMode(true);
    input.setEncoding("utf8");
    input.resume();
    let characters = [];
    const finish = (error) => {
      input.removeListener("data", onData);
      input.setRawMode(wasRaw);
      input.pause();
      output.write("\n");
      if (error) reject(error);
      else resolveLine(characters.join(""));
    };
    const onData = (chunk) => {
      for (const character of chunk) {
        if (character === "\r" || character === "\n") return finish();
        if (character === "\u0003" || (character === "\u0004" && characters.length === 0)) {
          return finish(new Error("Cancelled."));
        }
        if (character === "\u007f" || character === "\b") characters = characters.slice(0, -1);
        else if (character >= " ") characters.push(character);
      }
    };
    input.on("data", onData);
  });
}

/** A separate remote login for this desktop session. No verifier file. */
export function remotePasswordGate(password) {
  if (passwordInput(password).trim().length < 12) throw new Error("Use at least 12 characters.");
  const salt = randomBytes(16);
  return new PasswordGate({ version: 1, salt: salt.toString("hex"), hash: derive(password, salt).toString("hex") });
}

export class PasswordGate {
  #verifier;
  #sessions = new Map();
  #failures = new Map();

  constructor(verifier) {
    this.#verifier = verifier;
  }

  get enabled() { return Boolean(this.#verifier); }

  get verifierId() { return this.#verifier?.salt; }

  authenticate(password, address = "local") {
    return this.verify(password, address) ? this.issueSession() : undefined;
  }

  verify(password, address = "local") {
    if (!this.#verifier) return undefined;
    const now = Date.now();
    const attempts = (this.#failures.get(address) ?? []).filter((at) => now - at < FAILURE_WINDOW_MS);
    if (attempts.length >= MAX_FAILURES) {
      this.#failures.set(address, attempts);
      return undefined;
    }
    const valid = typeof password === "string" && Buffer.byteLength(password) <= 1024 &&
      timingSafeEqual(derive(password, Buffer.from(this.#verifier.salt, "hex")), Buffer.from(this.#verifier.hash, "hex"));
    if (!valid) {
      attempts.push(now);
      this.#failures.set(address, attempts);
      return undefined;
    }
    this.#failures.delete(address);
    return true;
  }

  issueSession() {
    if (!this.#verifier) throw new Error("Authentication unavailable");
    const now = Date.now();
    // Avoid retaining unbounded expired sessions in a long-running service.
    for (const [key, expiresAt] of this.#sessions) if (expiresAt <= now) this.#sessions.delete(key);
    if (this.#sessions.size >= 100) this.#sessions.delete(this.#sessions.keys().next().value);
    const token = randomBytes(32).toString("base64url");
    this.#sessions.set(token, now + COOKIE_AGE_MS);
    return token;
  }

  authorized(token) {
    if (!this.#verifier) return true;
    if (!token || typeof token !== "string") return false;
    const expiry = this.#sessions.get(token);
    if (!expiry) return false;
    if (expiry > Date.now()) return true;
    this.#sessions.delete(token);
    return false;
  }

  /** Keep an upgraded connection within the lifetime of its original login. */
  protectSocket(token, socket, disconnect) {
    if (!this.enabled) return;
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      socket.off("data", check);
      socket.off("close", cleanup);
    };
    const check = () => {
      if (!this.authorized(token)) {
        cleanup();
        disconnect(); // Destroy both peers before any pipe listener can forward this chunk.
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(check, Math.max(1, this.#sessions.get(token) - Date.now()));
      timer.unref();
    };
    socket.prependListener("data", check);
    socket.once("close", cleanup);
    check();
  }
}

export function sessionCookieName(secure, origin) {
  // Cookies are host-scoped but not port-scoped: local dev/prod and Tailnet dev/prod must not collide.
  const port = new URL(origin).port || (secure ? "443" : "80");
  return `${secure ? "__Host-" : ""}promi-session-${port}`;
}

export function sessionCookie(request, secure, origin) {
  const cookie = request.headers.cookie;
  const prefix = `${sessionCookieName(secure, origin)}=`;
  const value = cookie?.split(";").map((part) => part.trim()).find((part) => part.startsWith(prefix));
  return value?.slice(prefix.length);
}

export function setSessionCookie(token, secure, origin) {
  // Lax retains the login on top-level OAuth provider redirects; cross-site POSTs still omit it.
  return `${sessionCookieName(secure, origin)}=${token}; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}

/** Run before the connection endpoint, debugger and core proxy. App source alone is not a credential. */
export function createBrowserPasswordMiddleware(gate, { secure, origin }) {
  return (request, response, next) => {
    if (!gate.enabled) return next();
    const path = request.url?.split("?")[0];
    if (path === "/__promi/login") {
      if (request.method !== "POST" || request.headers.origin !== origin() ||
          !request.headers["content-type"]?.startsWith("application/json")) {
        response.writeHead(403, { "Cache-Control": "no-store" });
        response.end();
        return;
      }
      let body = "";
      let tooLarge = false;
      request.on("data", (chunk) => {
        if (tooLarge) return;
        body += chunk.toString();
        if (Buffer.byteLength(body) > 2048) {
          tooLarge = true;
          response.writeHead(413, { "Cache-Control": "no-store" });
          response.end();
        }
      });
      request.on("end", () => {
        if (tooLarge) return;
        let password;
        try { password = JSON.parse(body)?.password; } catch { /* Invalid input is rejected. */ }
        const token = gate.authenticate(password, request.socket.remoteAddress);
        if (!token) {
          response.writeHead(401, { "Cache-Control": "no-store", "Content-Type": "application/json" });
          response.end(JSON.stringify({ error: "invalid_password" }));
          return;
        }
        response.writeHead(204, {
          "Cache-Control": "no-store",
          "Set-Cookie": setSessionCookie(token, secure, origin()),
        });
        response.end();
      });
      return;
    }
    if (/^\/(?:app|pi|health|callback|debug)(?:\/|$)/.test(path ?? "") || path === "/__promi/connection") {
      if (!gate.authorized(sessionCookie(request, secure, origin()))) {
        response.writeHead(401, { "Cache-Control": "no-store", "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: "password_required" }));
        return;
      }
    }
    next();
  };
}

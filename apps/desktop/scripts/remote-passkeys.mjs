import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";
import { z } from "zod";

const path = "/__promi/passkeys";
const MAX_KEYS = 16;
const bytes = z.string().regex(/^[A-Za-z0-9_-]+$/).max(4096);
const record = z.object({
  version: z.literal(1), user: bytes,
  keys: z.array(z.object({ id: bytes, publicKey: bytes, counter: z.number().int().nonnegative(),
    created: z.number().int().positive().optional(), scope: z.string().length(64), rpID: z.string().min(1).max(253) }).strict()).max(MAX_KEYS),
}).strict();
const digest = value => createHash("sha256").update(value).digest("hex");
const deny = () => { throw new Error("Passkey request denied"); };

/** One profile writer. The file contains only public credential material.
 * Revoking the desktop share discards sessions and unfinished ceremonies.
 * CLI password rotation invalidates credentials enrolled under the old verifier. */
export class PasskeyLogin {
  #file;
  #active;
  #pair;
  #pairVersion = 0;
  #browser;
  #confirm;
  #pending = new Map();

  constructor(root, cliGate, confirm) {
    this.#confirm = confirm;
    this.#file = join(root, cliGate ? "browser-passkeys.json" : "desktop-passkeys.json");
    if (cliGate?.enabled) this.#active = {
      gate: cliGate, scope: digest("cli:" + cliGate.verifierId), password: true, desktop: false,
    };
  }

  activate(gate, owner, password) {
    this.stop();
    if (!owner || !gate.enabled) deny();
    this.#active = { gate, scope: digest("mac:" + owner), desktop: true, password };
  }

  stop() {
    this.cancelEnrollment();
    this.#active = undefined;
    this.#pair = undefined;
    this.#pending.clear();
  }

  #read() {
    let info;
    try { info = lstatSync(this.#file); }
    catch (error) {
      if (error.code === "ENOENT") return { version: 1, user: randomBytes(32).toString("base64url"), keys: [] };
      throw error;
    }
    if (!info.isFile() || info.nlink !== 1 || info.size > 256 * 1024 ||
        (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077)))) deny();
    return record.parse(JSON.parse(readFileSync(this.#file, "utf8")));
  }

  #write(value) {
    const temp = this.#file + "." + randomUUID();
    try {
      writeFileSync(temp, JSON.stringify(record.parse(value)), { flag: "wx", mode: 0o600 });
      renameSync(temp, this.#file);
    } finally { rmSync(temp, { force: true }); }
  }

  reset() {
    if (this.#active) deny();
    rmSync(this.#file, { force: true });
  }

  count() { return this.#read().keys.length; }

  list(origin) {
    const hostname = origin && new URL(origin).hostname;
    return this.#read().keys.map(key => ({
      site: key.rpID, created: key.created ?? null, tag: digest(key.id).slice(0, 16),
      current: !!this.#active && key.scope === this.#active.scope && key.rpID === hostname,
    }));
  }

  remove(tag) {
    if (this.#active) deny();
    const data = this.#read();
    const keys = data.keys.filter(key => digest(key.id).slice(0, 16) !== tag);
    if (keys.length !== data.keys.length - 1) deny();
    this.#write({ ...data, keys });
  }

  get enrolling() {
    const now = Date.now();
    return !!(this.#browser && this.#browser.expires > now) ||
      [...this.#pending.values()].some(entry => entry.browser && entry.until > now);
  }

  cancelEnrollment() {
    this.#pairVersion++;
    this.#browser = undefined;
    this.#pair = undefined;
    for (const [id, entry] of this.#pending) if (entry.register) this.#pending.delete(id);
  }

  // A launch reference never authorizes a credential. The Mac must also approve
  // the completed, origin-verified browser registration before it is saved.
  openEnrollment(origin) {
    const url = new URL(origin);
    if (!this.#active?.desktop || this.count() >= MAX_KEYS ||
        url.origin !== origin || url.protocol !== "https:") deny();
    this.cancelEnrollment();
    const id = randomUUID();
    this.#browser = { id, origin, expires: Date.now() + 120_000 };
    url.hash = "promi-create-passkey=" + id;
    return url.href;
  }

  pair() {
    if (!this.#active?.desktop || this.count() >= MAX_KEYS) deny();
    this.cancelEnrollment();
    const code = randomBytes(10).toString("hex").toUpperCase();
    const expires = Date.now() + 300_000;
    this.#pair = { code, expires, attempts: 0 };
    return { code: code.match(/.{4}/g).join("-"), expires };
  }

  #approve(secret, address) {
    if (typeof secret !== "string" || secret.length > 1024) deny();
    if (!this.#active.desktop) {
      if (!this.#active.gate.verify(secret, address)) deny();
      return;
    }
    const pair = this.#pair;
    if (!pair || Date.now() >= pair.expires || ++pair.attempts > 5) deny();
    const supplied = secret.replace(/[\s-]/g, "").toUpperCase();
    if (!/^[0-9A-F]{20}$/.test(supplied) || !timingSafeEqual(Buffer.from(pair.code), Buffer.from(supplied))) deny();
    this.#pair = undefined;
  }

  async exchange(origin, body, address) {
    const active = this.#active;
    const url = new URL(origin);
    if (!active || url.origin !== origin || url.protocol !== "https:" || !body) deny();
    const rpID = url.hostname;
    const data = this.#read();
    const keys = data.keys.filter(key => key.scope === active.scope && key.rpID === rpID);
    if (body.action === "status") return { registered: keys.length > 0, password: active.password, pairing: active.desktop };
    const now = Date.now();
    for (const [id, pending] of this.#pending) if (pending.until <= now) this.#pending.delete(id);
    if (body.action === "register" || body.action === "login") {
      const version = this.#pairVersion;
      const register = body.action === "register";
      if (this.#pending.size >= 32 || (!register && !keys.length)) deny();
      const browser = register && body.launch !== undefined;
      if (register) {
        if (keys.length >= MAX_KEYS) deny();
        if (browser) {
          if (!active.desktop || !this.#browser || this.#browser.origin !== origin ||
              this.#browser.id !== body.launch || now >= this.#browser.expires) deny();
          this.#browser = undefined;
        } else this.#approve(body.secret, address);
      }
      const ids = keys.map(({ id }) => ({ id }));
      const options = register ? await generateRegistrationOptions({
        rpID, rpName: "Promi", userDisplayName: "Promi", userName: "Promi on " + rpID, userID: Buffer.from(data.user, "base64url"),
        excludeCredentials: ids, attestationType: "none", timeout: 120_000,
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
      }) : await generateAuthenticationOptions({
        rpID, allowCredentials: ids, userVerification: "required", timeout: 120_000,
      });
      if (active !== this.#active || (register && version !== this.#pairVersion)) deny();
      const id = randomUUID();
      this.#pending.set(id, { origin, register, version, browser, user: data.user, challenge: options.challenge, until: now + 120_000 });
      return { id, options };
    }
    const pending = this.#pending.get(body.id);
    this.#pending.delete(body.id);
    if (body.action !== "finish" || !pending || pending.origin !== origin || !body.credential) deny();
    const response = body.credential;
    const client = JSON.parse(Buffer.from(response.response.clientDataJSON, "base64url").toString("utf8"));
    if (client.crossOrigin || client.topOrigin) deny();
    const expected = { response, expectedOrigin: origin, expectedRPID: rpID,
      expectedChallenge: pending.challenge, requireUserVerification: true };
    if (pending.register) {
      const result = await verifyRegistrationResponse(expected);
      if (!result.verified || active !== this.#active || pending.version !== this.#pairVersion) deny();
      if (pending.browser && (!this.#confirm || !await this.#confirm(origin))) deny();
      if (active !== this.#active || pending.version !== this.#pairVersion || pending.until <= Date.now()) deny();
      const { credential } = result.registrationInfo;
      const latest = this.#read();
      if (latest.keys.length && latest.user !== pending.user) deny();
      latest.user = pending.user;
      if (!active.desktop) latest.keys = latest.keys.filter(k => k.scope === active.scope);
      if (latest.keys.some(k => k.id === credential.id)) deny();
      latest.keys.push({ created: Date.now(), scope: active.scope, rpID, id: credential.id, counter: credential.counter,
        publicKey: Buffer.from(credential.publicKey).toString("base64url") });
      this.#write(latest);
      // Registration alone is not proof of possession. Require a signed assertion.
      return { registered: true };
    }
    const key = keys.find(k => k.id === response.id);
    if (!key || (response.response?.userHandle && response.response.userHandle !== data.user)) deny();
    const result = await verifyAuthenticationResponse({ ...expected, credential: {
      id: key.id, publicKey: Buffer.from(key.publicKey, "base64url"), counter: key.counter,
    } });
    if (!result.verified || active !== this.#active) deny();
    const latest = this.#read();
    const current = latest.keys.find(k => k.id === key.id && k.scope === active.scope && k.rpID === rpID);
    if (!current || current.publicKey !== key.publicKey || current.counter !== key.counter) deny();
    if (result.authenticationInfo.newCounter !== current.counter) {
      current.counter = result.authenticationInfo.newCounter;
      this.#write(latest);
    }
    return { session: active.gate.issueSession() };
  }
}

/** Called inside the owner's trusted HTTPS ingress, before the core proxy. */
export function withPasskeys(middleware, passkeys, origin, setCookie) {
  return (req, res, next) => {
    if (!passkeys || req.url !== path) return middleware(req, res, next);
    const expected = origin();
    const send = (status, body, session) => {
      res.writeHead(status, { "Cache-Control": "no-store", "Content-Type": "application/json",
        ...(session ? { "Set-Cookie": setCookie(session, true, expected) } : {}) });
      res.end(JSON.stringify(body));
    };
    if (req.method !== "POST" || req.headers.origin !== expected || req.headers.host !== new URL(expected).host ||
        (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin") ||
        req.headers["content-type"]?.split(";")[0] !== "application/json") return send(403, {});
    let content = "";
    req.setEncoding("utf8");
    req.on("data", chunk => {
      if (res.writableEnded) return;
      content += chunk;
      if (Buffer.byteLength(content) > 32768) send(413, {});
    });
    req.on("end", async () => {
      if (res.writableEnded || res.destroyed) return;
      try {
        const result = await passkeys.exchange(expected, JSON.parse(content), req.socket.remoteAddress);
        if (result.session) send(200, { ok: true }, result.session);
        else send(200, result);
      } catch { if (!res.writableEnded) send(401, {}); }
    });
  };
}
